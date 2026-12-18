import {
  type AssetFactory,
  type AssetFactoryContext,
  type AssetSourceCodec,
  AssetType,
  binarySourceCodec,
  binaryType,
} from '@codexo/exojs';

import { resolveSpatialAssetSource } from '#assets/spatialAssetData';

import { GltfAccessor, readGltfBufferViews } from './GltfAccessor';
import { readGltfAnimations, readGltfSkins } from './gltfAnimationData';
import { type GltfContainer, readBufferLength, readGltfContainer, readGltfDataUri, readUri } from './gltfContainer';
import { checkAbort, DecodeBudget, fail, GLTF_LIMITS, type GltfSource, isGltfArrayBuffer, name, requireGltfValue } from './gltfData';
import { type GltfTables, readGltfCameras, readGltfHierarchy, readGltfTables } from './gltfDocument';
import { gltfFormat } from './gltfFormat';
import { loadGltfTextures, readGltfMaterials } from './gltfMaterials';
import { readGltfMeshes } from './gltfMeshes';
import { GltfModel } from './GltfModel';

const loadBuffers = async (
  container: GltfContainer,
  tables: GltfTables,
  context: AssetFactoryContext,
  budget: DecodeBudget,
): Promise<readonly ArrayBuffer[]> => {
  let total = 0;
  const descriptions = tables.buffers.map((source, index) => {
    const path = `buffers[${index}]`;
    const length = readBufferLength(source, path);
    total += length;

    if (total > GLTF_LIMITS.bufferBytes) {
      fail(path, 'aggregate buffer bytes exceed the model byte budget.', 'limit');
    }

    budget.add(length, path);
    const uri = source.uri === undefined ? undefined : readUri(source.uri, `${path}.uri`);
    const supplied = container.suppliedBuffers[index];

    if (supplied === undefined && uri === undefined && (index !== 0 || container.binary === undefined)) {
      fail(path, 'buffer has neither supplied data, URI nor the first GLB BIN chunk.');
    }

    return { path, length, uri, supplied };
  });

  if (container.suppliedBuffers.length > tables.buffers.length) {
    fail('$source.buffers', 'supplied buffer count exceeds the glTF buffer definitions.');
  }

  if (container.binary !== undefined && (descriptions.length === 0 || requireGltfValue(descriptions[0]).uri !== undefined)) {
    fail('$glb.BIN', 'the BIN chunk must be referenced by the first buffer without a URI.');
  }

  return Promise.all(
    descriptions.map(async ({ path, length, uri, supplied }, index) => {
      checkAbort(context.signal);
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
          source: resolveSpatialAssetSource(requireGltfValue(uri), context.source),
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

  public createFactory(): AssetFactory<GltfSource, GltfModel> {
    return {
      create: async (source, context) => {
        checkAbort(context.signal);
        const container = readGltfContainer(source);
        const tables = readGltfTables(container.json);
        const cameras = readGltfCameras(tables);
        const asset = container.json.asset as Readonly<Record<string, unknown>>;
        const copyright = name(asset.copyright, 'asset.copyright');
        const generator = name(asset.generator, 'asset.generator');
        const budget = new DecodeBudget();
        const buffers = await loadBuffers(container, tables, context, budget);
        const views = readGltfBufferViews(tables.bufferViews, buffers);
        const accessors = tables.accessors.map((accessor, index) => new GltfAccessor(accessor, views, `accessors[${index}]`, budget));
        const meshes = readGltfMeshes(tables, accessors);
        const hierarchy = readGltfHierarchy(tables, meshes);
        const skins = readGltfSkins(tables, hierarchy, meshes, accessors, budget);
        const animations = readGltfAnimations(tables, hierarchy, meshes, accessors, budget);
        const materials = readGltfMaterials(tables, views, meshes);
        const textures = await loadGltfTextures(materials, views, context, budget);
        checkAbort(context.signal);

        return new GltfModel({
          cameras,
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
