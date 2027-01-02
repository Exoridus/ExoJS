import type { AssetFactory, AssetFactoryContext } from '#assets/AssetFactory';
import { type AssetSourceCodec, binarySourceCodec } from '#assets/AssetSourceCodec';
import { AssetType } from '#assets/AssetType';
import { binaryType } from '#assets/types/data';
import { TextureAssetType } from '#assets/types/image';
import { resolveSpatialAssetSource } from '#rendering/3d/assets/spatialAssetData';
import type { Texture } from '#rendering/texture/Texture';

import { convertFbxDocument } from './fbxConverter';
import { decodeCookedSpatialModel } from './fbxCooked';
import { fbxFormat } from './fbxFormat';
import { checkAbort, failFbx, FBX_LIMITS, type FbxDiagnostic } from './fbxLimits';
import { FbxModel } from './FbxModel';
import type { FbxConvertOptions, FbxNormalizedModel } from './fbxNormalized';
import { isCookedSpatialModel, parseFbxDocument, toUint8Array } from './fbxParser';

/** Network, ExoPack, and direct memory inputs are raw FBX 7.4 bytes or ExoPack-cooked spatial model bytes. */
export type FbxSource = ArrayBuffer | Uint8Array;

const arrayBufferDescriptor = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, 'byteLength');

const isArrayBuffer = (value: unknown): value is ArrayBuffer => {
  try {
    if (arrayBufferDescriptor?.get === undefined) {
      return false;
    }

    arrayBufferDescriptor.get.call(value);

    return true;
  } catch {
    return false;
  }
};

const toBytes = (source: FbxSource): Uint8Array => {
  if (source instanceof Uint8Array) {
    return source;
  }

  if (isArrayBuffer(source)) {
    return new Uint8Array(source);
  }

  return failFbx('$source', 'expected ArrayBuffer or Uint8Array for FBX source.');
};

const detectMimeFromBytes = (bytes: Uint8Array, hint: string | undefined): string | undefined => {
  if (bytes.byteLength >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return 'image/png';
  }

  if (bytes.byteLength >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }

  if (
    bytes.byteLength >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp';
  }

  return hint;
};

const loadFbxTextures = async (
  normalized: FbxNormalizedModel,
  context: AssetFactoryContext,
  extraDiagnostics: FbxDiagnostic[],
): Promise<ReadonlyMap<string, Texture>> => {
  // Collect distinct (textureIndex, srgb/linear) requests actually referenced by materials.
  const requests = new Map<string, { readonly index: number; readonly color: boolean }>();

  for (const material of normalized.materials) {
    if (material.baseColorTexture !== undefined) {
      const idx = material.baseColorTexture.textureIndex;
      requests.set(`${idx}:srgb`, { index: idx, color: true });
    }

    if (material.emissiveTexture !== undefined) {
      const idx = material.emissiveTexture.textureIndex;
      requests.set(`${idx}:srgb`, { index: idx, color: true });
    }

    if (material.normalTexture !== undefined) {
      const idx = material.normalTexture.textureIndex;
      requests.set(`${idx}:linear`, { index: idx, color: false });
    }

    if (material.metallicRoughnessTexture !== undefined) {
      const idx = material.metallicRoughnessTexture.textureIndex;
      requests.set(`${idx}:linear`, { index: idx, color: false });
    }
  }

  if (requests.size === 0) {
    return new Map();
  }

  // Acquire raw bytes once per referenced texture index.
  const payloadByIndex = new Map<number, { readonly bytes: ArrayBuffer; readonly mimeType: string }>();
  const neededIndices = [...new Set([...requests.values()].map(r => r.index))];

  for (const index of neededIndices) {
    checkAbort(context.signal);
    const tex = normalized.textures[index];

    if (tex === undefined) {
      continue;
    }

    let buffer: ArrayBuffer;
    let mimeType: string | undefined = tex.mimeType;

    if (tex.embeddedBytes !== undefined) {
      const copy = new Uint8Array(tex.embeddedBytes.byteLength);
      copy.set(tex.embeddedBytes);
      buffer = copy.buffer;
      mimeType = detectMimeFromBytes(copy, mimeType);
    } else if (tex.relativePath !== undefined) {
      const resolved = typeof context.source === 'string' ? resolveSpatialAssetSource(tex.relativePath, context.source) : tex.relativePath;
      buffer = await context.dependencies.load({
        type: binaryType,
        source: resolved,
        maxBytes: FBX_LIMITS.maxImageBytes,
      });
      mimeType = detectMimeFromBytes(new Uint8Array(buffer), mimeType);
    } else {
      continue;
    }

    if (mimeType === undefined || !['image/png', 'image/jpeg', 'image/webp'].includes(mimeType)) {
      extraDiagnostics.push(
        Object.freeze({
          code: 'unsupported-image-format',
          path: `textures[${index}]`,
          message: `Unsupported image format "${mimeType ?? 'unknown'}" for FBX texture "${tex.name}"; texture skipped.`,
        }),
      );
      continue;
    }

    payloadByIndex.set(index, { bytes: buffer, mimeType });
  }

  checkAbort(context.signal);
  const loaded = new Map<string, Texture>();

  await Promise.all(
    [...requests.entries()].map(async ([key, req]) => {
      const payload = payloadByIndex.get(req.index);

      if (payload === undefined) {
        return;
      }

      const texture = await context.dependencies.load({
        type: TextureAssetType,
        source: payload.bytes,
        mimeType: payload.mimeType,
        colorSpaceConversion: 'none' as const,
        textureOptions: {
          colorSpace: req.color ? ('srgb' as const) : ('none' as const),
          alphaMode: 'straight' as const,
          premultiplyAlpha: false,
          flipY: false,
          generateMipMap: true,
        },
      });
      loaded.set(key, texture);
    }),
  );

  checkAbort(context.signal);

  return loaded;
};

export interface FbxAssetTypeOptions {
  /** Override animation sampling rate in Hz when loading raw FBX files directly. */
  readonly animationSampleRate?: number;
}

/**
 * Opt-in native FBX 7.4 AssetType. Accepts both raw FBX 7.4 binary/ASCII files
 * and internal ExoPack-cooked spatial model payloads produced by `FbxAssetProcessor`,
 * sharing one parser and normalized conversion contract with zero third-party
 * runtime dependencies.
 */
export class FbxAssetType extends AssetType<FbxSource, FbxModel, undefined, ArrayBuffer> {
  public readonly id = fbxFormat.id;
  public override readonly extensions = fbxFormat.extensions;
  public override readonly _token = FbxModel;
  public override readonly codec: AssetSourceCodec<FbxSource, ArrayBuffer> = {
    // Allow cooked spatial payloads up to decodedBytes (256 MiB); raw FBX inputs still enforce sourceBytes (128 MiB) in parseFbxDocument.
    fromResponse: (response, context) => binarySourceCodec.fromResponse(response, { ...context, maxBytes: FBX_LIMITS.decodedBytes }),
    fromBytes: (bytes, context) => binarySourceCodec.decode(bytes, { ...context, maxBytes: FBX_LIMITS.decodedBytes }),
    decode: (stored, context) => binarySourceCodec.decode(stored, { ...context, maxBytes: FBX_LIMITS.decodedBytes }),
  };

  public constructor(private readonly _options: FbxAssetTypeOptions = {}) {
    super();
  }

  public createFactory(): AssetFactory<FbxSource, FbxModel> {
    return {
      create: async (source, context) => {
        checkAbort(context.signal);
        const bytes = toUint8Array(toBytes(source));
        let normalized: FbxNormalizedModel;

        const signalOpt = context.signal === undefined ? {} : { signal: context.signal };

        if (isCookedSpatialModel(bytes)) {
          normalized = decodeCookedSpatialModel(bytes, signalOpt);
        } else {
          const document = await parseFbxDocument(bytes, signalOpt);
          const convertOptions: FbxConvertOptions = {
            ...(this._options.animationSampleRate === undefined ? {} : { animationSampleRate: this._options.animationSampleRate }),
            ...signalOpt,
          };
          normalized = convertFbxDocument(document, convertOptions);
        }

        const extraDiagnostics: FbxDiagnostic[] = [];
        const textures = await loadFbxTextures(normalized, context, extraDiagnostics);
        checkAbort(context.signal);

        const finalNormalized =
          extraDiagnostics.length === 0 ? normalized : { ...normalized, diagnostics: [...normalized.diagnostics, ...extraDiagnostics] };

        return new FbxModel({
          normalized: finalNormalized,
          textures,
          retain: context.retain,
        });
      },
      dispose: model => model.destroy(),
    };
  }
}
