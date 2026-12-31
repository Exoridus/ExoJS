import type { AssetFactory, AssetFactoryContext } from '#assets/AssetFactory';
import { type AssetSourceCodec, binarySourceCodec } from '#assets/AssetSourceCodec';
import { AssetType } from '#assets/AssetType';
import { binaryType } from '#assets/types/data';

import { GltfAccessor, type GltfBufferView, readGltfBufferView } from './GltfAccessor';
import { readGltfAnimations, readGltfSkins } from './gltfAnimationData';
import { type GltfContainer, readBufferLength, readGltfContainer, readGltfDataUri, readUri } from './gltfContainer';
import {
  checkAbort,
  DecodeBudget,
  fail,
  GLTF_LIMITS,
  type GltfSource,
  integer,
  isGltfArrayBuffer,
  name,
  record,
  requireGltfValue,
} from './gltfData';
import { type GltfTables, readGltfCameras, readGltfHierarchy, readGltfTables } from './gltfDocument';
import { gltfFormat } from './gltfFormat';
import { supportsGltfRaster } from './gltfImages';
import { readGltfLights } from './gltfLights';
import {
  avifExtension,
  basisExtension,
  type GltfMaterialData,
  loadGltfTextures,
  readGltfMaterials,
  usesBasisTexture,
  webpExtension,
} from './gltfMaterials';
import { readGltfMeshes } from './gltfMeshes';
import { decodeMeshoptViews, type GltfMeshoptDecoder, meshoptExtensions, permitsFallbackBounds, planMeshoptViews } from './gltfMeshopt';
import { GltfModel } from './GltfModel';
import { readVariantNames } from './gltfSceneExtensions';
import { resolveGltfResource } from './gltfUri';

const loadBuffers = async (
  container: GltfContainer,
  tables: GltfTables,
  context: AssetFactoryContext,
  budget: DecodeBudget,
  lengths: readonly number[],
  needed: ReadonlySet<number> | undefined,
): Promise<readonly ArrayBuffer[]> => {
  let total = 0;
  const descriptions = tables.buffers.map((source, index) => {
    const path = `buffers[${index}]`;
    const length = requireGltfValue(lengths[index]);
    const skip = needed?.has(index) === false && (index !== 0 || container.binary === undefined);
    total += length;

    if (total > GLTF_LIMITS.bufferBytes) {
      fail(path, 'aggregate buffer bytes exceed the model byte budget.', 'limit');
    }

    if (!skip) {
      budget.add(length, path);
    }

    const uri = source.uri === undefined ? undefined : readUri(source.uri, `${path}.uri`);
    const supplied = container.suppliedBuffers[index];

    if (!skip && supplied === undefined && uri === undefined && (index !== 0 || container.binary === undefined)) {
      fail(path, 'buffer has neither supplied data, URI nor the first GLB BIN chunk.');
    }

    return { path, length, uri, supplied, skip };
  });

  if (container.suppliedBuffers.length > tables.buffers.length) {
    fail('$source.buffers', 'supplied buffer count exceeds the glTF buffer definitions.');
  }

  if (container.binary !== undefined && (descriptions.length === 0 || requireGltfValue(descriptions[0]).uri !== undefined)) {
    fail('$glb.BIN', 'the BIN chunk must be referenced by the first buffer without a URI.');
  }

  return Promise.all(
    descriptions.map(async ({ path, length, uri, supplied, skip }, index) => {
      checkAbort(context.signal);

      if (skip && supplied === undefined) {
        return new ArrayBuffer(0);
      }

      let bytes: ArrayBuffer;
      let owned = false;
      const glb = supplied === undefined && uri === undefined && index === 0;

      if (supplied !== undefined) {
        bytes = supplied;
      } else if (glb) {
        bytes = requireGltfValue(container.binary);
      } else if (requireGltfValue(uri).startsWith('data:')) {
        const decoded = readGltfDataUri(requireGltfValue(uri), `${path}.uri`, length);

        if (decoded.mimeType !== 'application/octet-stream' && decoded.mimeType !== 'application/gltf-buffer') {
          fail(`${path}.uri`, 'buffer data URI MIME type must be application/octet-stream or application/gltf-buffer.');
        }

        bytes = decoded.bytes;
        owned = true;
      } else {
        bytes = await context.dependencies.load({
          type: binaryType,
          source: resolveGltfResource(requireGltfValue(uri), context.source),
          maxBytes: length,
        });
      }

      checkAbort(context.signal);

      if (
        !isGltfArrayBuffer(bytes) ||
        bytes.byteLength < length ||
        bytes.byteLength > GLTF_LIMITS.bufferBytes ||
        (glb && bytes.byteLength > length + 3)
      ) {
        fail(path, 'acquired buffer length does not match the declared range or exceeds the byte budget.');
      }

      if (skip) {
        return new ArrayBuffer(0);
      }

      if (glb) {
        const padding = new Uint8Array(bytes, length);

        if (padding.some(value => value !== 0)) {
          fail(path, 'GLB binary padding must contain zero bytes.');
        }
      }

      // Source views belong to the model, independent of mutable direct input and other BinaryAsset consumers.
      return owned && bytes.byteLength === length ? bytes : bytes.slice(0, length);
    }),
  );
};

const hasFallbackData = (container: GltfContainer, tables: GltfTables, parent: number): boolean =>
  tables.buffers[parent]?.uri !== undefined ||
  container.suppliedBuffers[parent] !== undefined ||
  (parent === 0 && container.binary !== undefined);

const availableImages = async (tables: GltfTables, context: AssetFactoryContext): Promise<Set<string>> => {
  const supported = new Set<string>();

  if (tables.requiredExtensions.has(basisExtension) && (await context.supportsBasisKtx2?.()) !== true) {
    fail(
      'extensionsRequired',
      `required extension ${basisExtension} has no decoder in this environment. Enable module workers and allow the ExoJS worker script in the page policy.`,
      'unsupported',
    );
  }

  if (tables.extensions.has(basisExtension)) {
    supported.add(basisExtension);
  }

  for (const [extension, mime] of [
    [webpExtension, 'image/webp'],
    [avifExtension, 'image/avif'],
  ] as const) {
    if (!tables.extensions.has(extension)) {
      continue;
    }

    if (await supportsGltfRaster(mime)) {
      supported.add(extension);
    } else if (tables.requiredExtensions.has(extension)) {
      fail('extensionsRequired', `required extension ${extension} has no decoder in this environment.`, 'unsupported');
    }
  }

  return supported;
};

const reportImageFallbacks = (tables: GltfTables, materials: GltfMaterialData): void => {
  for (const [index, texture] of materials.textures.entries()) {
    const extensions = tables.textures[index]?.extensions;

    if (texture.sourceMimeType !== undefined || extensions === undefined) {
      continue;
    }

    const path = `textures[${index}].extensions`;
    const entries = record(extensions, path);

    for (const extension of [basisExtension, webpExtension, avifExtension]) {
      if (entries[extension] !== undefined) {
        tables.diagnostics.push(
          Object.freeze({
            code: 'decoder-fallback',
            path: `${path}.${extension}`,
            message: `No ${extension} decoder available. Selected core images[${texture.source}].`,
          }),
        );
      }
    }
  }
};

/**
 * Opt-in native glTF 2.0/GLB AssetType. Install on an extension or name it directly
 * in a Loader descriptor. All external buffers/images are Loader dependencies;
 * the factory never creates an independent cache, registry or fetch path.
 */
export class GltfAssetType extends AssetType<GltfSource, GltfModel, undefined, ArrayBuffer> {
  public readonly id = gltfFormat.id;
  public override readonly extensions = gltfFormat.extensions;
  public override readonly _token = GltfModel;
  public override readonly codec: AssetSourceCodec<GltfSource, ArrayBuffer> = {
    fromResponse: (response, context) =>
      binarySourceCodec.fromResponse(response, { ...context, maxBytes: GLTF_LIMITS.bufferBytes + GLTF_LIMITS.sourceBytes }),
    fromBytes: (bytes, context) =>
      binarySourceCodec.decode(bytes, { ...context, maxBytes: GLTF_LIMITS.bufferBytes + GLTF_LIMITS.sourceBytes }),
    decode: (stored, context) =>
      binarySourceCodec.decode(stored, { ...context, maxBytes: GLTF_LIMITS.bufferBytes + GLTF_LIMITS.sourceBytes }),
  };

  /** Supply a decoder for EXT_meshopt_compression and experimental KHR_meshopt_compression buffer views. */
  public constructor(private readonly _meshopt: GltfMeshoptDecoder | null = null) {
    super();
  }

  public createFactory(): AssetFactory<GltfSource, GltfModel> {
    return {
      create: async (source, context) => {
        checkAbort(context.signal);
        const container = readGltfContainer(source);
        const tables = readGltfTables(container.json);
        const usesMeshopt = meshoptExtensions.some(extension => tables.extensions.has(extension));
        const meshopt = usesMeshopt && this._meshopt?.supported === true ? this._meshopt : undefined;
        const requiredMeshopt = meshoptExtensions.find(extension => tables.requiredExtensions.has(extension));

        if (requiredMeshopt !== undefined && meshopt === undefined) {
          fail('extensionsRequired', `required extension ${requiredMeshopt} needs an installed meshopt decoder.`, 'unsupported');
        }

        const supportedImages = await availableImages(tables, context);

        const lights = readGltfLights(tables);
        const variants = readVariantNames(tables);
        const cameras = readGltfCameras(tables);
        const asset = container.json.asset as Readonly<Record<string, unknown>>;
        const copyright = name(asset.copyright, 'asset.copyright');
        const generator = name(asset.generator, 'asset.generator');
        const budget = new DecodeBudget();
        const lengths = tables.buffers.map((buffer, index) => readBufferLength(buffer, `buffers[${index}]`));
        const compressed = usesMeshopt
          ? planMeshoptViews(
              tables,
              lengths,
              parent => hasFallbackData(container, tables, parent),
              meshopt === undefined ? undefined : budget,
            )
          : [];
        const needed = usesMeshopt
          ? new Set(
              tables.bufferViews.map(
                (view, index) => compressed[index]?.buffer ?? integer(view.buffer, `bufferViews[${index}].buffer`, 0, lengths.length - 1),
              ),
            )
          : undefined;

        const buffers = await loadBuffers(container, tables, context, budget, lengths, needed);
        const decoded = meshopt === undefined ? [] : await decodeMeshoptViews(compressed, buffers, meshopt, context.signal);
        const views: GltfBufferView[] = [];

        for (const [index, view] of tables.bufferViews.entries()) {
          const plan = compressed[index];
          const parent = view.buffer as number;
          // Filtered KHR views may declare the bounds of their uncompressed fallback.
          const approximate = permitsFallbackBounds(plan) && hasFallbackData(container, tables, parent);
          views.push(readGltfBufferView(view, index, buffers, decoded[index], approximate));
        }

        const accessors = tables.accessors.map((accessor, index) => new GltfAccessor(accessor, views, `accessors[${index}]`, budget));
        const meshes = readGltfMeshes(tables, accessors, variants.length);
        const hierarchy = readGltfHierarchy(tables, meshes, accessors, budget, lights.length);
        const skins = readGltfSkins(tables, hierarchy, meshes, accessors, budget);
        const animations = readGltfAnimations(tables, hierarchy, meshes, accessors, budget);
        let materials = readGltfMaterials(tables, views, meshes, supportedImages);

        if (
          !tables.requiredExtensions.has(basisExtension) &&
          usesBasisTexture(materials) &&
          (await context.supportsBasisKtx2?.()) !== true
        ) {
          supportedImages.delete(basisExtension);
          materials = readGltfMaterials(tables, views, meshes, supportedImages);
        }

        // A lazy Basis capability check may have changed the selected images.
        reportImageFallbacks(tables, materials);
        const textures = await loadGltfTextures(materials, views, context, budget);
        checkAbort(context.signal);

        return new GltfModel({
          cameras,
          lights,
          variants,
          hierarchy,
          meshes,
          materials,
          textures,
          accessors,
          skins,
          animations,
          diagnostics: tables.diagnostics,
          budget,
          copyright,
          generator,
          retain: context.retain,
        });
      },
      dispose: model => model.destroy(),
    };
  }
}
