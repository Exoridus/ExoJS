import { readFile, rm, writeFile } from 'node:fs/promises';

import {
  type AssetProcessor,
  type AssetProcessorContext,
  Ktx2AssetProcessor,
  ktxMagic,
  type ProcessedAsset,
  textureStats,
} from './assetProcessors.js';
import {
  basis,
  type BasisRole,
  external,
  inspectModel,
  type Model,
  packModel,
  readModel,
  requireExtension,
  textureRoles,
  validate,
} from './gltfCooking.js';
import { checkSceneDefinitions } from './gltfSceneValidation.js';

/** Repack validated glTF 2.0 as a GLB. External image URIs remain shared Loader dependencies. */
export class GltfAssetProcessor implements AssetProcessor {
  public readonly id = 'gltf';
  public readonly version = '6';

  public constructor(private readonly ktx = new Ktx2AssetProcessor()) {}

  public async identity(options: Readonly<Record<string, unknown>> = {}): Promise<string> {
    for (const key of Object.keys(options)) {
      if (key === 'scale' && typeof options.scale === 'number' && options.scale > 0 && options.scale <= 1) {
        continue;
      }

      if (
        key === 'preset' &&
        typeof options.preset === 'string' &&
        ['compatibility', 'balanced', 'high-quality'].includes(options.preset)
      ) {
        continue;
      }

      if (['experimental', 'meshopt'].includes(key) && typeof options[key] === 'boolean') {
        continue;
      }

      throw new TypeError(`Invalid gltf option: ${key}`);
    }

    return `ktx2@${this.ktx.version};meshoptimizer@1.1.1;validator@2.0.0-dev.3.10;${
      options.preset === undefined || options.preset === 'compatibility' ? '' : await this.ktx.identity({}, 'jpeg')
    }`;
  }

  public async process(context: AssetProcessorContext): Promise<ProcessedAsset> {
    await this.identity(context.options);
    const bytes = Buffer.from(await context.read());
    const diagnostics: string[] = [];
    const info = await validate(bytes, context, 'source', diagnostics);
    const { model, binary } = readModel(bytes);
    checkSceneSites(model, context.key);
    const stats = inspectModel(model, context, info, diagnostics);
    const instances = checkSceneDefinitions(model, context.key);
    const { roles, basisRoles } = textureRoles(model, diagnostics);
    const converted = new Map<number, Uint8Array>();
    const buffers = await modelBuffers(model, binary, context);
    const encodedBytes = await checkEncodedImages(context, model, buffers, basisRoles);
    const source = { ...stats, estimatedGpuBytes: stats.estimatedGpuBytes + encodedBytes };
    const preset = context.options.preset ?? 'compatibility';
    let estimatedGpuBytes = source.estimatedGpuBytes;

    for (const [index, image] of (model.images ?? []).entries()) {
      context.signal?.throwIfAborted();
      const role = roles.get(index);
      const dimensions = info.resources?.find(r => r.pointer === `/images/${index}`)?.image;

      if (!dimensions || role === undefined || role === 'keep' || preset === 'compatibility' || !canConvert(model, index, dimensions)) {
        diagnostics.push(`images[${index}] retained (${role ?? 'no convertible slot'}).`);
        continue;
      }

      const data = await imageBytes(context, image, model, buffers);
      const { cooked, gpuBytes } = await this._encode(context, data, image.mimeType === 'image/jpeg' ? 'jpeg' : 'png', role);
      const { width, height } = dimensions;
      estimatedGpuBytes +=
        gpuBytes - textureStats(width, height, 1 + Math.floor(Math.log2(Math.max(width, height))), false).estimatedGpuBytes;
      setBasisImage(model, index, cooked, converted);
      diagnostics.push(`images[${index}] ${role} -> KHR_texture_basisu`);
    }

    const compress = context.options.meshopt ?? preset !== 'compatibility';
    const output = await packModel(model, buffers, converted, compress === true, instances);
    await validate(output, context, 'output', diagnostics);

    return {
      bytes: output,
      format: 'glb',
      type: 'spatial-gltf',
      analysis: { source, cooked: { ...source, estimatedGpuBytes, extensions: model.extensionsUsed ?? [] }, diagnostics },
    };
  }

  private async _encode(
    context: AssetProcessorContext,
    data: Uint8Array,
    format: string,
    role: string,
  ): Promise<{ cooked: Buffer; gpuBytes: number }> {
    const preset = context.options.preset;
    const etc1s = preset === 'balanced' && role === 'color';
    const quality = preset === 'balanced' ? 2 : 4;
    const file = `${context.output}.${format}`;
    const output = `${context.output}.ktx2`;

    try {
      await writeFile(file, data, { flag: 'wx' });
      const result = await this.ktx.process({
        ...context,
        file,
        format,
        output,
        read: () => Promise.resolve(Uint8Array.from(data)),
        options: {
          ...(context.options.scale === undefined ? {} : { scale: context.options.scale }),
          usage: role === 'color' ? 'base-color' : role,
          codec: etc1s ? 'etc1s' : 'uastc',
          quality: etc1s ? 192 : quality,
          ...(etc1s ? {} : { zstd: 3 }),
          mipmaps: true,
        },
      });
      const cooked = await readFile(output);

      if (!result.analysis || cooked.readUInt32LE(20) % 4 || cooked.readUInt32LE(24) % 4 || cooked.length > 32 * 1024 * 1024) {
        throw new Error('Invalid or oversized glTF Basis image.');
      }

      return { cooked, gpuBytes: result.analysis.cooked.estimatedGpuBytes };
    } finally {
      await Promise.all([rm(file, { force: true }), rm(output, { force: true })]);
    }
  }
}

const modelBuffers = async (model: Model, binary: Buffer, context: AssetProcessorContext): Promise<Uint8Array[]> => {
  const buffers: Uint8Array[] = [];
  let total = 0;

  const source = model.buffers ?? [];
  const canKeepName = source.every(
    (buffer, i) =>
      i === 0 ||
      buffer.extensions?.EXT_meshopt_compression?.fallback === true ||
      buffer.extensions?.KHR_meshopt_compression?.fallback === true,
  );

  for (const [index, buffer] of source.entries()) {
    if (
      (buffer.name !== undefined && (index !== 0 || !canKeepName)) ||
      Object.keys(buffer).some(k => !['byteLength', 'uri', 'extensions', 'name'].includes(k))
    ) {
      throw new Error(`${context.key}: cannot merge named buffers or buffer extras losslessly.`);
    }

    total += buffer.byteLength;

    if (total > 256 * 1024 * 1024) {
      throw new Error(`${context.key}: glTF buffers exceed 256 MiB.`);
    }

    buffers.push(buffer.uri === undefined ? binary : await external(context, buffer.uri));
  }

  return buffers;
};

const canConvert = (model: Model, index: number, dimensions: { width: number; height: number }): boolean => {
  const image = model.images?.[index];

  if (
    !image ||
    (image.uri !== undefined && !image.uri.startsWith('data:')) ||
    dimensions.width % 4 !== 0 ||
    dimensions.height % 4 !== 0 ||
    !['image/png', 'image/jpeg'].includes(image.mimeType ?? '') ||
    model.textures?.some(t => t.source === index && t.extensions !== undefined) === true
  ) {
    return false;
  }

  const view = image.bufferView;

  return (
    view === undefined ||
    (model.images?.some(other => other !== image && other.bufferView === view) !== true &&
      model.accessors?.some(a => a.bufferView === view) !== true)
  );
};

const imageBytes = async (
  context: AssetProcessorContext,
  image: NonNullable<Model['images']>[number],
  model: Model,
  buffers: Uint8Array[],
): Promise<Uint8Array> => {
  const view = image.bufferView === undefined ? undefined : model.bufferViews?.[image.bufferView];
  const start = view?.byteOffset ?? 0;
  const data =
    image.uri !== undefined ? await external(context, image.uri) : view && buffers[view.buffer]?.subarray(start, start + view.byteLength);

  if (!data) {
    throw new Error('Missing image payload.');
  }

  return data;
};

const setBasisImage = (model: Model, index: number, cooked: Buffer, converted: Map<number, Uint8Array>): void => {
  const views = (model.bufferViews ??= []);
  const image = model.images?.[index];

  if (!image) {
    throw new Error('Missing glTF image.');
  }

  image.bufferView ??= views.push({ buffer: 0, byteLength: cooked.length }) - 1;
  converted.set(image.bufferView, cooked);
  delete image.uri;
  image.mimeType = 'image/ktx2';

  for (const texture of model.textures ?? []) {
    if (texture.source === index) {
      texture.extensions = { [basis]: { source: index } };
      delete texture.source;
    }
  }

  requireExtension(model, basis);
};

// The Khronos validator treats KTX2 as an unknown image type.
const checkEncodedImages = async (
  ctx: AssetProcessorContext,
  model: Model,
  buffers: Uint8Array[],
  roles: ReadonlyMap<number, BasisRole>,
): Promise<number> => {
  const seen = new Set<number>();
  let total = 0;

  for (const texture of model.textures ?? []) {
    const index = texture.extensions?.[basis]?.source;

    if (index === undefined || seen.has(index)) {
      continue;
    }

    const image = model.images?.[index];

    if (!image) {
      throw new Error('Invalid KHR_texture_basisu image index.');
    }

    seen.add(index);
    const bytes = await imageBytes(ctx, image, model, buffers);
    const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    total += basisBytes(index, data, roles.get(index));
  }

  return total;
};

const basisBytes = (index: number, data: Buffer, role: BasisRole | undefined): number => {
  const dfd = data.length >= 80 ? data.readUInt32LE(48) : 0;

  if (
    !data.subarray(0, 12).equals(ktxMagic) ||
    dfd < 80 ||
    dfd + 32 > data.length ||
    data.readUInt32LE(12) !== 0 ||
    ![163, 166].includes(data[dfd + 12] ?? 0) ||
    data[dfd + 15] !== 0 ||
    data.readUInt32LE(20) % 4 !== 0 ||
    data.readUInt32LE(24) % 4 !== 0
  ) {
    throw new Error(`Expected straight-alpha ETC1S or LDR UASTC in images[${index}].`);
  }

  if (
    role &&
    (data[dfd + 13] !== (role.color ? 1 : 0) || data[dfd + 14] !== (role.color ? 2 : 1) || role.channels > basisChannels(data, dfd))
  ) {
    throw new Error(`Basis images[${index}] does not match the material role.`);
  }

  return textureStats(data.readUInt32LE(20), data.readUInt32LE(24), data.readUInt32LE(40), true).estimatedGpuBytes;
};

const basisChannels = (data: Buffer, dfd: number): number => {
  const first = data.readUInt8(dfd + 31) & 15;

  const uastc = data[dfd + 12] === 166;

  if (first === 0 || (uastc && first === 3)) {
    return 3;
  }

  const green = uastc ? first === 6 : data.readUInt16LE(dfd + 10) >= 56 && (data.readUInt8(dfd + 47) & 15) === 4;

  return green ? 2 : 1;
};

// Khronos validator may report misplaced extensions as informational. Only visit
// core glTF ownership sites, never an application's extras or a vendor payload.
const checkSceneSites = (model: Model, key: string): void => {
  const visit = (value: unknown, path: string, site: string): void => {
    if (value === null || typeof value !== 'object') {
      return;
    }

    const owner = value as Record<string, unknown>;

    if (owner.extensions !== null && typeof owner.extensions === 'object') {
      for (const name of Object.keys(owner.extensions)) {
        if (
          (name === 'EXT_mesh_gpu_instancing' && site !== 'nodes') ||
          (name === 'KHR_lights_punctual' && site !== 'root' && site !== 'nodes') ||
          (name === 'KHR_materials_variants' && site !== 'root' && site !== 'primitives')
        ) {
          throw new Error(`${key} ${path}.extensions.${name}: invalid extension attachment site.`);
        }
      }
    }

    for (const child of children[site] ?? []) {
      const item = owner[child];

      if (item === undefined) {
        continue;
      }

      const label = path ? `${path}.${child}` : child;

      if (Array.isArray(item)) {
        for (const [i, entry] of item.entries()) {
          visit(entry, `${label}[${i}]`, child);
        }
      } else {
        visit(item, label, child);
      }
    }
  };

  visit(model, '', 'root');
};

const children: Record<string, readonly string[]> = {
  root: [
    'asset',
    'buffers',
    'bufferViews',
    'accessors',
    'nodes',
    'meshes',
    'textures',
    'images',
    'materials',
    'samplers',
    'skins',
    'animations',
    'scenes',
    'cameras',
  ],
  meshes: ['primitives'],
  accessors: ['sparse'],
  sparse: ['indices', 'values'],
  cameras: ['perspective', 'orthographic'],
  animations: ['channels', 'samplers'],
  channels: ['target'],
  materials: ['normalTexture', 'occlusionTexture', 'emissiveTexture', 'pbrMetallicRoughness'],
  pbrMetallicRoughness: ['baseColorTexture', 'metallicRoughnessTexture'],
};
