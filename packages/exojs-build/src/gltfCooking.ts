import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { posix } from 'node:path';

import { localGltfPath } from './assetDiscovery.js';
import type { AssetProcessorContext, AssetStatistics } from './assetProcessors.js';
import { textureStats } from './assetProcessors.js';

export const meshopt = 'EXT_meshopt_compression';
export const basis = 'KHR_texture_basisu';
const specularExtension = 'KHR_materials_specular';
const coatExtension = 'KHR_materials_clearcoat';
const instancing = 'EXT_mesh_gpu_instancing';
const supported = [
  meshopt,
  basis,
  'KHR_texture_transform',
  'KHR_mesh_quantization',
  instancing,
  'KHR_lights_punctual',
  'KHR_materials_variants',
  'KHR_materials_unlit',
  'KHR_materials_emissive_strength',
  'KHR_materials_ior',
  coatExtension,
  specularExtension,
  'EXT_texture_webp',
];
interface Image {
  uri?: string;
  bufferView?: number;
  mimeType?: string;
}
interface Slot {
  index: number;
}
interface View {
  buffer: number;
  byteOffset?: number;
  byteLength: number;
  byteStride?: number;
  extensions?: Record<string, MeshoptView>;
}
interface MeshoptView {
  buffer: number;
  byteOffset?: number;
  byteLength: number;
  byteStride: number;
  mode: string;
  filter?: string;
  count: number;
}
interface ExtensionOwner {
  name?: string;
  extensions?: Record<string, unknown>;
}
export interface Model {
  extensionsUsed?: string[];
  extensionsRequired?: string[];
  meshes?: Array<{ primitives: Array<{ mode?: number; attributes: { POSITION?: number } }> }>;
  nodes?: Array<ExtensionOwner & { mesh?: number; skin?: number }>;
  materials?: Array<
    ExtensionOwner & {
      extensions?: {
        [specularExtension]?: { specularTexture?: Slot; specularColorTexture?: Slot };
        [coatExtension]?: { clearcoatTexture?: Slot; clearcoatRoughnessTexture?: Slot; clearcoatNormalTexture?: Slot };
      };
      alphaMode?: string;
      normalTexture?: Slot;
      occlusionTexture?: Slot;
      emissiveTexture?: Slot;
      pbrMetallicRoughness?: { baseColorTexture?: Slot; metallicRoughnessTexture?: Slot };
    }
  >;
  textures?: Array<{ source?: number; extensions?: Record<string, { source: number }> }>;
  images?: Image[];
  buffers?: Array<{ byteLength: number; name?: string; uri?: string; extensions?: Record<string, { fallback: boolean }> }>;
  bufferViews?: View[];
  accessors?: Array<{
    min?: number[];
    max?: number[];
    byteOffset?: number;
    sparse?: unknown;
    bufferView?: number;
    count: number;
    componentType: number;
    normalized?: boolean;
    type: string;
  }>;
}
interface Validation {
  issues: { numErrors: number; truncated: boolean; messages: Array<{ severity: number; message: string; pointer?: string; code: string }> };
  info: {
    totalTriangleCount?: number;
    totalVertexCount?: number;
    resources?: Array<{ pointer: string; mimeType?: string; image?: { width: number; height: number } }>;
  };
}
const require = createRequire(import.meta.url);

export const validate = async (
  bytes: Uint8Array,
  ctx: AssetProcessorContext,
  stage: string,
  diagnostics: string[],
): Promise<Validation['info']> => {
  const validator = require('gltf-validator') as { validateBytes(data: Uint8Array, options: object): Promise<Validation> };

  const { issues, info } = await validator.validateBytes(bytes, {
    maxIssues: 512,
    externalResourceFunction: (uri: string) => external(ctx, uri),
  });
  const messages = issues.messages
    .filter(i => i.severity < 2 || i.code === 'UNSUPPORTED_EXTENSION')
    .map(i => `${stage} validator ${i.pointer ?? '/'} ${i.code} ${i.message}`);

  if (issues.numErrors > 0 || issues.truncated) {
    throw new Error(`${ctx.key} ${stage} validation failed: ${messages.slice(0, 10).join(' | ')}`);
  }

  diagnostics.push(...messages);

  return info;
};

export const external = async (ctx: AssetProcessorContext, uri: string): Promise<Uint8Array<ArrayBuffer>> => {
  if (uri.startsWith('data:')) {
    return Buffer.from(uri.slice(uri.indexOf(',') + 1), 'base64');
  }

  return ctx.readDependency(posix.join(posix.dirname(ctx.key), localGltfPath(uri, ctx.key)));
};

export const inspectModel = (
  model: Model,
  context: AssetProcessorContext,
  info: Validation['info'],
  diagnostics: string[],
): AssetStatistics => {
  const extensions = model.extensionsUsed ?? [];

  checkExtensions(model, extensions, context, diagnostics);
  checkTextureSources(model, context.key, info);
  checkInstancing(model, context.key);

  for (const [index, mesh] of (model.meshes ?? []).entries()) {
    if (mesh.primitives.some(p => p.attributes.POSITION === undefined || (p.mode ?? 4) < 4)) {
      throw new Error(`${context.key} meshes[${index}] requires triangle primitives with POSITION.`);
    }
  }

  const images = new Set(model.images?.map(image => image.bufferView));
  let estimatedGpuBytes = model.bufferViews?.reduce((sum, view, i) => sum + (images.has(i) ? 0 : view.byteLength), 0) ?? 0;

  for (const { image } of info.resources ?? []) {
    if (image) {
      estimatedGpuBytes += textureStats(
        image.width,
        image.height,
        1 + Math.floor(Math.log2(Math.max(image.width, image.height))),
        false,
      ).estimatedGpuBytes;
    }
  }

  return {
    extensions: [...extensions],
    meshes: model.meshes?.length ?? 0,
    vertices: info.totalVertexCount ?? 0,
    triangles: info.totalTriangleCount ?? 0,
    materials: model.materials?.length ?? 0,
    textures: model.textures?.length ?? 0,
    estimatedGpuBytes,
  };
};

export interface BasisRole {
  color: boolean;
  channels: number;
}

export const textureRoles = (model: Model, diagnostics: string[]): { roles: Map<number, string>; basisRoles: Map<number, BasisRole> } => {
  const roles = new Map<number, string>();
  const basisRoles = new Map<number, BasisRole>();

  const add = (slot: Slot | undefined, usage: string, preserve = false, channels = 3): void => {
    if (!slot) {
      return;
    }

    const texture = model.textures?.[slot.index];
    const encoded = texture?.extensions?.[basis]?.source;

    if (encoded !== undefined && channels > 0) {
      const prior = basisRoles.get(encoded);
      const color = ['color', 'keep'].includes(usage);

      if (prior && color !== prior.color) {
        throw new Error(`Basis images[${encoded}] has conflicting color and data roles.`);
      }

      basisRoles.set(encoded, { color, channels: Math.max(channels, prior?.channels ?? 0) });
    }

    const image = texture?.source;

    if (image === undefined) {
      return;
    }

    if (preserve) {
      usage = 'keep';
    }

    const previous = roles.get(image);

    if (previous !== undefined && previous !== usage) {
      diagnostics.push(`images[${image}] has conflicting roles ${previous} and ${usage}. Keeping original.`);
      roles.set(image, 'keep');
    } else {
      roles.set(image, usage);
    }
  };

  for (const material of model.materials ?? []) {
    const pbr = material.pbrMetallicRoughness;
    add(pbr?.baseColorTexture, (material.alphaMode ?? 'OPAQUE') === 'OPAQUE' ? 'color' : 'keep');
    add(material.emissiveTexture, 'color');
    add(material.normalTexture, 'normal');
    add(material.occlusionTexture, 'orm', false, 1);
    add(pbr?.metallicRoughnessTexture, 'orm');
    // Preserve packed alpha. Only RGB roles constrain the transfer function.
    const spec = material.extensions?.KHR_materials_specular;
    const coat = material.extensions?.KHR_materials_clearcoat;
    add(spec?.specularColorTexture, 'color', true);
    add(spec?.specularTexture, 'keep', true, 0);
    add(coat?.clearcoatTexture, 'orm', true, 1);
    add(coat?.clearcoatRoughnessTexture, 'orm', true, 2);
    add(coat?.clearcoatNormalTexture, 'normal', true);
  }

  return { roles, basisRoles };
};

export const requireExtension = (model: Model, extension: string): void => {
  for (const list of [(model.extensionsUsed ??= []), (model.extensionsRequired ??= [])]) {
    if (!list.includes(extension)) {
      list.push(extension);
    }
  }
};

export const readModel = (bytes: Buffer): { model: Model; binary: Buffer } => {
  if (bytes.readUInt32LE(0) !== 0x46546c67) {
    return { model: JSON.parse(bytes.toString()) as Model, binary: Buffer.alloc(0) };
  }

  const end = 20 + bytes.readUInt32LE(12);

  if (bytes.length !== end && (bytes.readUInt32LE(end + 4) !== 0x004e4942 || end + 8 + bytes.readUInt32LE(end) !== bytes.length)) {
    throw new Error('Unexpected GLB chunks. Cannot safely repack.');
  }

  return { model: JSON.parse(bytes.toString('utf8', 20, end)) as Model, binary: bytes.subarray(end + 8) };
};

// The validator cannot inspect EXT_meshopt_compression payloads. ExoJS verifies float bounds after decoding.
const checkBounds = (model: Model, index: number, decoded: Uint8Array): void => {
  const data = new DataView(decoded.buffer, decoded.byteOffset, decoded.length);

  for (const [id, a] of (model.accessors ?? []).entries()) {
    if (a.bufferView !== index || a.componentType !== 5126 || a.sparse !== undefined) {
      continue;
    }

    for (const [values, reduce] of [
      [a.min, Math.min],
      [a.max, Math.max],
    ] as const) {
      if (!values) {
        continue;
      }

      const stride = model.bufferViews?.[index]?.byteStride ?? values.length * 4;

      for (const [component, value] of values.entries()) {
        let observed = data.getFloat32((a.byteOffset ?? 0) + component * 4, true);

        for (let i = 1; i < a.count; i++) {
          observed = reduce(observed, data.getFloat32((a.byteOffset ?? 0) + component * 4 + i * stride, true));
        }

        if (observed !== Math.fround(value)) {
          throw new Error(`accessors[${id}] bounds disagree with decoded meshopt data. Re-export without lossy position filtering.`);
        }
      }
    }
  }
};

const align = (n: number): number => Math.ceil(n / 4) * 4;

export const packModel = async (
  model: Model,
  buffers: Uint8Array[],
  converted: Map<number, Uint8Array>,
  compress: boolean,
): Promise<Buffer> => {
  const { MeshoptDecoder } = await import('meshoptimizer/decoder');
  const { MeshoptEncoder } = await import('meshoptimizer/encoder');

  await MeshoptDecoder.ready;

  if (compress) {
    await MeshoptEncoder.ready;
  }

  const chunks: Uint8Array[] = [];
  const offsets = new Map<string, number>();
  let length = 0;

  const append = (data: Uint8Array): number => {
    const hash = createHash('sha256').update(data).digest('hex');
    const old = offsets.get(hash);

    if (old !== undefined) {
      return old;
    }

    const offset = length;
    offsets.set(hash, offset);
    chunks.push(data, Buffer.alloc(align(data.length) - data.length));
    length += align(data.length);

    return offset;
  };

  const slice = (range: { buffer: number; byteOffset?: number; byteLength: number }): Uint8Array => {
    const start = range.byteOffset ?? 0;
    const data = buffers[range.buffer]?.subarray(start, start + range.byteLength);

    if (data?.length !== range.byteLength) {
      throw new Error('Invalid glTF buffer range.');
    }

    return data;
  };

  const encode = (view: View, index: number, data: Uint8Array): MeshoptView | undefined => {
    const accessor = model.accessors?.find(a => a.bufferView === index);

    if (compress && accessor && !converted.has(index)) {
      const stride = view.byteStride ?? data.length / accessor.count;
      const indices =
        accessor.type === 'SCALAR' &&
        (stride === 2 || stride === 4) &&
        (accessor.componentType === 5123 || accessor.componentType === 5125);

      if ((indices || (stride % 4 === 0 && stride >= 4 && stride <= 252)) && data.length % stride === 0) {
        const mode = indices ? 'INDICES' : 'ATTRIBUTES';
        const count = data.length / stride;
        const packed = MeshoptEncoder.encodeGltfBuffer(data, count, stride, mode);

        if (packed.length < data.length) {
          const encoded = { buffer: 0, byteOffset: append(packed), byteLength: packed.length, byteStride: stride, count, mode };
          view.extensions = { ...view.extensions, [ext]: encoded };
          requireExtension(model, ext);

          return encoded;
        }
      }
    }

    return undefined;
  };

  let fallback = 0;
  const ext = model.extensionsUsed?.includes('KHR_meshopt_compression') === true ? 'KHR_meshopt_compression' : meshopt;

  const verifyStream = (view: View, index: number, encoded: MeshoptView, stream: Uint8Array): void => {
    if (model.extensionsRequired?.includes(ext) !== true) {
      throw new Error(
        `bufferViews[${index}].extensions.${ext}: optional meshopt fallback data cannot safely be discarded. Use copy or export uncompressed views.`,
      );
    }

    if (
      encoded.count * encoded.byteStride !== view.byteLength ||
      view.byteLength > 256 * 1024 * 1024 ||
      !Number.isSafeInteger(encoded.count) ||
      !Number.isSafeInteger(encoded.byteStride) ||
      encoded.count < 1 ||
      encoded.byteStride < 1 ||
      encoded.byteStride > 256
    ) {
      throw new Error('Invalid meshopt decoded range.');
    }

    checkCodec(encoded, view, stream, ext);
    const decoded = new Uint8Array(view.byteLength);
    MeshoptDecoder.decodeGltfBuffer(decoded, encoded.count, encoded.byteStride, stream, encoded.mode, encoded.filter);
    checkBounds(model, index, decoded);
  };

  for (const [index, view] of (model.bufferViews ?? []).entries()) {
    let encoded = view.extensions?.[ext];

    if (encoded) {
      const stream = slice(encoded);
      verifyStream(view, index, encoded, stream);
      encoded.byteOffset = append(stream);
      encoded.buffer = 0;
    } else {
      const data = converted.get(index) ?? slice(view);
      encoded = encode(view, index, data);

      if (!encoded) {
        view.buffer = 0;
        view.byteOffset = append(data);
        view.byteLength = data.length;
        continue;
      }
    }

    view.buffer = 1;
    view.byteOffset = fallback;
    fallback += align(view.byteLength);
  }

  if (length > 0) {
    const name = model.buffers?.[0]?.name;
    model.buffers = [{ byteLength: length, ...(name === undefined ? {} : { name }) }];

    if (fallback) {
      model.buffers.push({ byteLength: fallback, extensions: { [ext]: { fallback: true } } });
    }
  } else if (model.buffers !== undefined) {
    throw new Error('No binary payload to cook.');
  }

  const json = Buffer.from(JSON.stringify(model));
  const end = 20 + align(json.length);
  // Light-only scenes have no buffer and need only the JSON chunk.
  const out = Buffer.alloc(length === 0 ? end : end + 8 + length, 32);
  out.writeUInt32LE(0x46546c67);
  out.writeUInt32LE(2, 4);
  out.writeUInt32LE(out.length, 8);
  out.writeUInt32LE(end - 20, 12);
  out.writeUInt32LE(0x4e4f534a, 16);
  json.copy(out, 20);

  if (length === 0) {
    return out;
  }

  out.writeUInt32LE(length, end);
  out.writeUInt32LE(0x004e4942, end + 4);
  let cursor = end + 8;

  for (const chunk of chunks) {
    out.set(chunk, cursor);
    cursor += chunk.length;
  }

  return out;
};

// The validator does not understand all alternate-image extensions (notably Basis).
const checkTextureSources = (model: Model, key: string, info: Validation['info']): void => {
  const core = new Set(info.resources?.filter(r => r.mimeType === 'image/png' || r.mimeType === 'image/jpeg').map(r => r.pointer));

  for (const [index, texture] of (model.textures ?? []).entries()) {
    const path = `${key} textures[${index}]`;
    let required = false;

    for (const extension of [basis, 'EXT_texture_webp', 'EXT_texture_avif']) {
      const entry = texture.extensions?.[extension];

      if (entry === undefined) {
        continue;
      }

      if (
        model.extensionsUsed?.includes(extension) !== true ||
        !Number.isInteger(entry.source) ||
        model.images?.[entry.source] === undefined
      ) {
        throw new Error(`${path}.extensions.${extension}: declare in extensionsUsed and reference a valid image.`);
      }

      required ||= model.extensionsRequired?.includes(extension) === true;
    }

    if (!required && (texture.source === undefined || !core.has(`/images/${texture.source}`))) {
      throw new Error(`${path}.source: provide a PNG/JPEG fallback or mark the alternate image extension in extensionsRequired.`);
    }
  }
};

// The pinned Khronos validator checks lights and variant mappings, but not EXT_mesh_gpu_instancing.
const checkInstancing = (model: Model, key: string): void => {
  for (const [index, node] of (model.nodes ?? []).entries()) {
    const extension = node.extensions?.[instancing];

    if (extension === undefined) {
      continue;
    }

    const path = `${key} nodes[${index}].extensions.${instancing}`;

    if (node.mesh === undefined || node.skin !== undefined) {
      throw new Error(`${path}: provide a mesh without skinning.`);
    }

    let count: number | undefined;

    for (const [semantic, id] of instanceAttributes(extension, path)) {
      const field = `${path}.attributes.${semantic}`;
      const accessor = typeof id === 'number' && Number.isInteger(id) ? model.accessors?.[id] : undefined;

      if (!accessor || (count !== undefined && count !== accessor.count)) {
        throw new Error(`${field}: reference a valid accessor with the same count as the other instance attributes.`);
      }

      checkInstanceAttribute(semantic, accessor, field);
      count = accessor.count;
    }
  }
};

const instanceAttributes = (extension: unknown, path: string): Array<[string, unknown]> => {
  const attributes = typeof extension === 'object' && extension !== null && 'attributes' in extension ? extension.attributes : undefined;

  if (typeof attributes !== 'object' || attributes === null || Array.isArray(attributes)) {
    throw new Error(`${path}.attributes: expected a dictionary of accessor indices.`);
  }

  const entries = Object.entries(attributes);

  if (entries.length === 0 || entries.length > 32) {
    throw new Error(`${path}.attributes: expected 1 to 32 instance attributes.`);
  }

  return entries;
};

const checkInstanceAttribute = (semantic: string, accessor: NonNullable<Model['accessors']>[number], field: string): void => {
  const { type, componentType, normalized } = accessor;

  if (semantic === 'ROTATION') {
    const signed = componentType === 5120 || componentType === 5122;

    if (type !== 'VEC4' || !(componentType === 5126 || (normalized === true && signed))) {
      throw new Error(`${field}: expected a float or normalized signed byte or short VEC4.`);
    }
  } else if (semantic === 'TRANSLATION' || semantic === 'SCALE') {
    if (type !== 'VEC3' || componentType !== 5126) {
      throw new Error(`${field}: expected a float VEC3.`);
    }
  } else if (!semantic.startsWith('_')) {
    throw new Error(`${field}: custom attribute names must start with an underscore.`);
  }
};

const exportAdvice = new Map([
  ['KHR_draco_mesh_compression', 'Disable Draco or export meshopt.'],
  ['KHR_animation_pointer', 'Bake node transforms or morph weights.'],
]);

const unsupportedExtension = (model: Model, key: string, name: string): Error => {
  const required = model.extensionsRequired?.includes(name) === true;
  let site = `extensionsUsed[${(model.extensionsUsed ?? []).indexOf(name)}]`;

  for (const collection of ['materials', 'nodes'] as const) {
    const index = model[collection]?.findIndex(entry => Object.hasOwn(entry.extensions ?? {}, name)) ?? -1;

    if (index >= 0) {
      const label = model[collection]?.[index]?.name;
      site = `${collection}[${index}].extensions.${name}${label !== undefined && label !== '' ? ` ("${label}")` : ''}`;
      break;
    }
  }

  const reason = required ? 'required extension is unsupported at runtime' : 'optional extension cannot be safely repacked';
  const advice =
    exportAdvice.get(name) ??
    (name.startsWith('KHR_materials_') ? 'Bake core metallic-roughness textures.' : 'Export a core representation.');

  return new Error(`${key} ${site}: ${name} ${reason}. ${advice} Use copy to preserve the original bytes.`);
};

const checkExtensions = (model: Model, extensions: string[], context: AssetProcessorContext, diagnostics: string[]): void => {
  if (extensions.includes(meshopt) && extensions.includes('KHR_meshopt_compression')) {
    throw new Error('Cannot combine KHR and EXT meshopt.');
  }

  if (model.images?.some(image => image.mimeType === 'image/jxl') === true) {
    throw new Error('Convert JPEG XL before glTF export.');
  }

  for (const name of extensions) {
    if (supported.includes(name)) {
      continue;
    }

    if (['KHR_meshopt_compression', 'EXT_texture_avif'].includes(name)) {
      if (context.options.experimental !== true) {
        throw new Error(`${context.key}: ${name} requires experimental: true for the glTF processor.`);
      }

      diagnostics.push(`Experimental extension: ${name}`);
      continue;
    }

    throw unsupportedExtension(model, context.key, name);
  }
};

const checkCodec = ({ mode, filter = 'NONE', byteStride, count }: MeshoptView, view: View, stream: Uint8Array, ext: string): void => {
  const khr = ext === 'KHR_meshopt_compression';

  if (!khr && view.byteStride !== undefined && view.byteStride !== byteStride) {
    throw new Error('Meshopt stride mismatch.');
  }

  if (mode === 'ATTRIBUTES') {
    if (stream[0] !== 0xa0 && !(khr && stream[0] === 0xa1)) {
      throw new Error(`Unsupported meshopt attribute bitstream for ${ext}`);
    }

    if (validAttributeFilter(filter, byteStride, khr)) {
      return;
    }
  } else if (filter === 'NONE' && [2, 4].includes(byteStride) && (mode === 'INDICES' || (mode === 'TRIANGLES' && count % 3 === 0))) {
    return;
  }

  throw new Error(`Unsupported meshopt mode, filter or stride for ${ext}`);
};

const validAttributeFilter = (filter: string, stride: number, khr: boolean): boolean => {
  if (stride % 4 !== 0) {
    return false;
  }

  if (filter === 'OCTAHEDRAL' || (khr && filter === 'COLOR')) {
    return stride === 4 || stride === 8;
  }

  if (filter === 'QUATERNION') {
    return stride === 8;
  }

  return filter === 'NONE' || filter === 'EXPONENTIAL';
};
