import { convertFbxDocument } from './fbxConverter';
import { checkAbort, failFbx, FBX_LIMITS, FbxDecodeBudget, type FbxDiagnostic } from './fbxLimits';
import type {
  FbxConvertOptions,
  FbxModelMetadata,
  FbxNormalizedAnimation,
  FbxNormalizedAnimationChannel,
  FbxNormalizedMaterial,
  FbxNormalizedMesh,
  FbxNormalizedModel,
  FbxNormalizedNode,
  FbxNormalizedPrimitive,
  FbxNormalizedSkin,
  FbxNormalizedSkinWeights,
  FbxNormalizedTexture,
} from './fbxNormalized';
import { COOKED_FBX_MAGIC, isCookedFbx, parseFbxDocument, toUint8Array } from './fbxParser';

const COOKED_FBX_VERSION = 1;
const COOKED_FBX_HEADER_BYTES = 16; // 8 magic + 4 version + 4 jsonByteLength
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8', { fatal: true });

interface BufferSpan {
  readonly offset: number;
  readonly byteLength: number;
}

interface CookedPrimitiveHeader {
  readonly materialIndex: number | null;
  readonly vertexCount: number;
  readonly indexCount: number;
  readonly indexWidth: 2 | 4;
  readonly vertices: BufferSpan;
  readonly indices: BufferSpan;
  readonly hasNormals: boolean;
  readonly hasTangents: boolean;
  readonly hasUv0: boolean;
  readonly hasUv1: boolean;
  readonly hasColors: boolean;
  readonly skinWeights: {
    readonly influences: 4 | 8;
    readonly jointCount: number;
    readonly joints: BufferSpan;
    readonly weights: BufferSpan;
  } | null;
}

interface CookedTextureHeader {
  readonly name: string;
  readonly relativePath: string | null;
  readonly mimeType: string | null;
  readonly wrapU: 'repeat' | 'clamp';
  readonly wrapV: 'repeat' | 'clamp';
  readonly embedded: BufferSpan | null;
}

interface CookedSkinHeader {
  readonly name: string;
  readonly joints: readonly number[];
  readonly inverseBindMatrices: BufferSpan;
}

interface CookedAnimChannelHeader {
  readonly nodeIndex: number;
  readonly path: 'translation' | 'rotation' | 'scale';
  readonly interpolation: 'STEP' | 'LINEAR';
  readonly itemSize: 3 | 4;
  readonly times: BufferSpan;
  readonly values: BufferSpan;
}

interface CookedAnimationHeader {
  readonly name: string;
  readonly duration: number;
  readonly sampleRate: number;
  readonly channels: readonly CookedAnimChannelHeader[];
}

interface CookedFbxHeader {
  readonly format: 'exojs-fbx-cooked';
  readonly version: 1;
  readonly metadata: FbxModelMetadata;
  readonly rootNodes: readonly number[];
  readonly nodes: readonly FbxNormalizedNode[];
  readonly meshes: ReadonlyArray<{ readonly name: string; readonly primitives: readonly CookedPrimitiveHeader[] }>;
  readonly materials: readonly FbxNormalizedMaterial[];
  readonly textures: readonly CookedTextureHeader[];
  readonly skins: readonly CookedSkinHeader[];
  readonly animations: readonly CookedAnimationHeader[];
  readonly diagnostics: readonly FbxDiagnostic[];
}

const align8 = (value: number): number => Math.ceil(value / 8) * 8;

const toLittleEndianBytes = (array: Float32Array | Float64Array | Uint16Array | Uint32Array | Uint8Array): Uint8Array => {
  if (array instanceof Uint8Array) {
    return array;
  }

  const out = new Uint8Array(array.byteLength);
  const view = new DataView(out.buffer);

  if (array instanceof Float32Array) {
    for (let i = 0; i < array.length; i++) {
      view.setFloat32(i * 4, array[i] ?? 0, true);
    }
  } else if (array instanceof Float64Array) {
    for (let i = 0; i < array.length; i++) {
      view.setFloat64(i * 8, array[i] ?? 0, true);
    }
  } else if (array instanceof Uint16Array) {
    for (let i = 0; i < array.length; i++) {
      view.setUint16(i * 2, array[i] ?? 0, true);
    }
  } else {
    for (let i = 0; i < array.length; i++) {
      view.setUint32(i * 4, array[i] ?? 0, true);
    }
  }

  return out;
};

/**
 * Serialize a normalized FBX model into a deterministic, 8-byte aligned
 * native ExoJS cooked binary payload (`EXOFBX\0\0`, version 1).
 * No glTF/GLB intermediate is used; runtime `FbxAssetType` decodes this directly.
 */
export const encodeCookedFbx = (model: FbxNormalizedModel): Uint8Array => {
  const chunks: Uint8Array[] = [];
  let cursor = 0;

  const append = (bytes: Uint8Array): BufferSpan => {
    const aligned = align8(cursor);

    if (aligned > cursor) {
      chunks.push(new Uint8Array(aligned - cursor));
      cursor = aligned;
    }

    const offset = cursor;
    chunks.push(bytes);
    cursor += bytes.byteLength;

    return { offset, byteLength: bytes.byteLength };
  };

  const meshes = model.meshes.map(mesh => ({
    name: mesh.name,
    primitives: mesh.primitives.map((prim): CookedPrimitiveHeader => {
      const indexWidth: 2 | 4 = prim.indices instanceof Uint32Array ? 4 : 2;

      return {
        materialIndex: prim.materialIndex ?? null,
        vertexCount: prim.vertexCount,
        indexCount: prim.indexCount,
        indexWidth,
        vertices: append(toLittleEndianBytes(prim.vertices)),
        indices: append(toLittleEndianBytes(prim.indices)),
        hasNormals: prim.hasNormals,
        hasTangents: prim.hasTangents,
        hasUv0: prim.hasUv0,
        hasUv1: prim.hasUv1,
        hasColors: prim.hasColors,
        skinWeights:
          prim.skinWeights === undefined
            ? null
            : {
                influences: prim.skinWeights.influences,
                jointCount: prim.skinWeights.jointCount,
                joints: append(toLittleEndianBytes(prim.skinWeights.joints)),
                weights: append(toLittleEndianBytes(prim.skinWeights.weights)),
              },
      };
    }),
  }));

  const textures = model.textures.map((tex): CookedTextureHeader => ({
    name: tex.name,
    relativePath: tex.relativePath ?? null,
    mimeType: tex.mimeType ?? null,
    wrapU: tex.wrapU,
    wrapV: tex.wrapV,
    embedded: tex.embeddedBytes === undefined ? null : append(tex.embeddedBytes),
  }));

  const skins = model.skins.map((skin): CookedSkinHeader => ({
    name: skin.name,
    joints: skin.joints,
    inverseBindMatrices: append(toLittleEndianBytes(skin.inverseBindMatrices)),
  }));

  const animations = model.animations.map((anim): CookedAnimationHeader => ({
    name: anim.name,
    duration: anim.duration,
    sampleRate: anim.sampleRate,
    channels: anim.channels.map((ch): CookedAnimChannelHeader => ({
      nodeIndex: ch.nodeIndex,
      path: ch.path,
      interpolation: ch.interpolation,
      itemSize: ch.itemSize,
      times: append(toLittleEndianBytes(ch.times)),
      values: append(toLittleEndianBytes(ch.values)),
    })),
  }));

  const header: CookedFbxHeader = {
    format: 'exojs-fbx-cooked',
    version: COOKED_FBX_VERSION,
    metadata: model.metadata,
    rootNodes: model.rootNodes,
    nodes: model.nodes,
    meshes,
    materials: model.materials,
    textures,
    skins,
    animations,
    diagnostics: model.diagnostics,
  };

  const jsonBytes = textEncoder.encode(JSON.stringify(header));
  const payloadStart = align8(COOKED_FBX_HEADER_BYTES + jsonBytes.byteLength);
  const totalBytes = payloadStart + cursor;
  const output = new Uint8Array(totalBytes);
  output.set(COOKED_FBX_MAGIC, 0);
  const view = new DataView(output.buffer);
  view.setUint32(8, COOKED_FBX_VERSION, true);
  view.setUint32(12, jsonBytes.byteLength, true);
  output.set(jsonBytes, COOKED_FBX_HEADER_BYTES);

  let writeOffset = payloadStart;

  for (const chunk of chunks) {
    output.set(chunk, writeOffset);
    writeOffset += chunk.byteLength;
  }

  return output;
};

const readSpan = (
  payload: Uint8Array,
  span: BufferSpan,
  expectedByteLength: number | undefined,
  budget: FbxDecodeBudget,
  path: string,
): Uint8Array => {
  if (
    !Number.isSafeInteger(span.offset) ||
    !Number.isSafeInteger(span.byteLength) ||
    span.offset < 0 ||
    span.byteLength < 0 ||
    span.offset + span.byteLength > payload.byteLength
  ) {
    return failFbx(path, 'cooked FBX buffer span is out of bounds.');
  }

  if (expectedByteLength !== undefined && span.byteLength !== expectedByteLength) {
    return failFbx(path, `cooked FBX buffer span byteLength (${span.byteLength}) does not match expected ${expectedByteLength}.`);
  }

  budget.add(span.byteLength, path);

  return payload.subarray(span.offset, span.offset + span.byteLength);
};

const decodeFloat32 = (bytes: Uint8Array): Float32Array => {
  const count = bytes.byteLength / 4;
  const out = new Float32Array(count);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  for (let i = 0; i < count; i++) {
    out[i] = view.getFloat32(i * 4, true);
  }

  return out;
};

const decodeFloat64 = (bytes: Uint8Array): Float64Array => {
  const count = bytes.byteLength / 8;
  const out = new Float64Array(count);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  for (let i = 0; i < count; i++) {
    out[i] = view.getFloat64(i * 8, true);
  }

  return out;
};

const decodeUint16 = (bytes: Uint8Array): Uint16Array => {
  const count = bytes.byteLength / 2;
  const out = new Uint16Array(count);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  for (let i = 0; i < count; i++) {
    out[i] = view.getUint16(i * 2, true);
  }

  return out;
};

const decodeUint32 = (bytes: Uint8Array): Uint32Array => {
  const count = bytes.byteLength / 4;
  const out = new Uint32Array(count);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  for (let i = 0; i < count; i++) {
    out[i] = view.getUint32(i * 4, true);
  }

  return out;
};

/** Decode and bounds-check a cooked `EXOFBX` binary payload back into `FbxNormalizedModel`. */
export const decodeCookedFbx = (
  input: ArrayBuffer | Uint8Array,
  options: { readonly maxDecodedBytes?: number; readonly signal?: AbortSignal } = {},
): FbxNormalizedModel => {
  checkAbort(options.signal);
  const bytes = toUint8Array(input);

  if (bytes.byteLength < COOKED_FBX_HEADER_BYTES || !isCookedFbx(bytes)) {
    return failFbx('$cooked', 'invalid cooked FBX magic header.');
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = view.getUint32(8, true);

  if (version !== COOKED_FBX_VERSION) {
    return failFbx('$cooked.version', `unsupported cooked FBX format version ${version}.`, 'unsupported');
  }

  const jsonLen = view.getUint32(12, true);
  const payloadStart = align8(COOKED_FBX_HEADER_BYTES + jsonLen);

  if (jsonLen === 0 || jsonLen > 32 * 1024 * 1024 || payloadStart > bytes.byteLength) {
    return failFbx('$cooked.header', 'invalid or truncated cooked FBX JSON header.');
  }

  let parsedHeader: Partial<CookedFbxHeader>;

  try {
    parsedHeader = JSON.parse(
      textDecoder.decode(bytes.subarray(COOKED_FBX_HEADER_BYTES, COOKED_FBX_HEADER_BYTES + jsonLen)),
    ) as Partial<CookedFbxHeader>;
  } catch (error) {
    return failFbx('$cooked.header', 'malformed JSON in cooked FBX header.', 'invalid', error);
  }

  if (parsedHeader.format !== 'exojs-fbx-cooked' || parsedHeader.version !== COOKED_FBX_VERSION) {
    return failFbx('$cooked.header', 'cooked FBX header format/version mismatch.');
  }

  const header = parsedHeader as CookedFbxHeader;

  const payload = bytes.subarray(payloadStart);
  const budget = new FbxDecodeBudget(options.maxDecodedBytes ?? FBX_LIMITS.decodedBytes);

  const meshes: FbxNormalizedMesh[] = header.meshes.map((mesh, meshIdx) => ({
    name: mesh.name,
    primitives: mesh.primitives.map((prim, primIdx): FbxNormalizedPrimitive => {
      const path = `meshes[${meshIdx}].primitives[${primIdx}]`;
      const vertexBytes = readSpan(payload, prim.vertices, prim.vertexCount * 72, budget, `${path}.vertices`);
      const indexBytes = readSpan(payload, prim.indices, prim.indexCount * prim.indexWidth, budget, `${path}.indices`);
      let skinWeights: FbxNormalizedSkinWeights | undefined;

      if (prim.skinWeights !== null) {
        const sw = prim.skinWeights;
        const jBytes = readSpan(payload, sw.joints, prim.vertexCount * sw.influences * 2, budget, `${path}.skin.joints`);
        const wBytes = readSpan(payload, sw.weights, prim.vertexCount * sw.influences * 4, budget, `${path}.skin.weights`);
        skinWeights = {
          influences: sw.influences,
          jointCount: sw.jointCount,
          joints: decodeUint16(jBytes),
          weights: decodeFloat32(wBytes),
        };
      }

      return {
        materialIndex: prim.materialIndex ?? undefined,
        vertices: decodeFloat32(vertexBytes),
        indices: prim.indexWidth === 4 ? decodeUint32(indexBytes) : decodeUint16(indexBytes),
        vertexCount: prim.vertexCount,
        indexCount: prim.indexCount,
        hasNormals: prim.hasNormals,
        hasTangents: prim.hasTangents,
        hasUv0: prim.hasUv0,
        hasUv1: prim.hasUv1,
        hasColors: prim.hasColors,
        skinWeights,
      };
    }),
  }));

  const textures: FbxNormalizedTexture[] = header.textures.map((tex, texIdx) => ({
    name: tex.name,
    relativePath: tex.relativePath ?? undefined,
    mimeType: tex.mimeType ?? undefined,
    wrapU: tex.wrapU,
    wrapV: tex.wrapV,
    embeddedBytes:
      tex.embedded === null ? undefined : Uint8Array.from(readSpan(payload, tex.embedded, undefined, budget, `textures[${texIdx}]`)),
  }));

  const skins: FbxNormalizedSkin[] = header.skins.map((skin, skinIdx) => ({
    name: skin.name,
    joints: skin.joints,
    inverseBindMatrices: decodeFloat64(
      readSpan(payload, skin.inverseBindMatrices, skin.joints.length * 16 * 8, budget, `skins[${skinIdx}]`),
    ),
  }));

  const animations: FbxNormalizedAnimation[] = header.animations.map((anim, animIdx) => ({
    name: anim.name,
    duration: anim.duration,
    sampleRate: anim.sampleRate,
    channels: anim.channels.map((ch, chIdx): FbxNormalizedAnimationChannel => {
      const path = `animations[${animIdx}].channels[${chIdx}]`;
      const times = decodeFloat64(readSpan(payload, ch.times, undefined, budget, `${path}.times`));
      const values = decodeFloat64(readSpan(payload, ch.values, times.length * ch.itemSize * 8, budget, `${path}.values`));

      return {
        nodeIndex: ch.nodeIndex,
        path: ch.path,
        interpolation: ch.interpolation,
        itemSize: ch.itemSize,
        times,
        values,
      };
    }),
  }));

  return {
    metadata: header.metadata,
    rootNodes: header.rootNodes,
    nodes: header.nodes,
    meshes,
    materials: header.materials,
    textures,
    skins,
    animations,
    diagnostics: header.diagnostics,
  };
};

export interface FbxCookStatistics {
  readonly estimatedGpuBytes: number;
  readonly meshes: number;
  readonly vertices: number;
  readonly triangles: number;
  readonly materials: number;
  readonly textures: number;
}

export interface FbxCookResult {
  readonly bytes: Uint8Array;
  readonly format: 'exofbx';
  readonly type: 'spatial-fbx';
  readonly normalized: FbxNormalizedModel;
  readonly analysis: {
    readonly source: FbxCookStatistics;
    readonly cooked: FbxCookStatistics;
    readonly diagnostics: readonly string[];
  };
}

/**
 * Shared offline cooking entry point: parses FBX 7.4 (binary or ASCII), runs the
 * exact same normalized conversion as direct runtime import, and emits a compact
 * deterministic `exofbx` payload with GPU/geometry statistics.
 */
export const cookFbx = async (input: ArrayBuffer | Uint8Array, options: FbxConvertOptions = {}): Promise<FbxCookResult> => {
  const document = await parseFbxDocument(input, options);
  const normalized = convertFbxDocument(document, options);
  const bytes = encodeCookedFbx(normalized);

  let estimatedGpuBytes = 0;

  for (const mesh of normalized.meshes) {
    for (const prim of mesh.primitives) {
      estimatedGpuBytes += prim.vertices.byteLength + prim.indices.byteLength;

      if (prim.skinWeights !== undefined) {
        estimatedGpuBytes += prim.skinWeights.joints.byteLength + prim.skinWeights.weights.byteLength;
      }
    }
  }

  for (const tex of normalized.textures) {
    if (tex.embeddedBytes !== undefined) {
      estimatedGpuBytes += tex.embeddedBytes.byteLength;
    }
  }

  const stats: FbxCookStatistics = {
    estimatedGpuBytes,
    meshes: normalized.metadata.meshCount,
    vertices: normalized.metadata.vertexCount,
    triangles: normalized.metadata.triangleCount,
    materials: normalized.metadata.materialCount,
    textures: normalized.metadata.textureCount,
  };

  return {
    bytes,
    format: 'exofbx',
    type: 'spatial-fbx',
    normalized,
    analysis: {
      source: stats,
      cooked: stats,
      diagnostics: normalized.diagnostics.map(d => `${d.code} ${d.path}: ${d.message}`),
    },
  };
};

/** Structural AssetProcessor compatible with `@codexo/exojs-build` `AssetPipeline`. */
export interface FbxAssetProcessorContract {
  readonly id: 'fbx';
  readonly version: string;
  identity(options?: Readonly<Record<string, unknown>>): string;
  process(context: {
    readonly key: string;
    readonly options: Readonly<Record<string, unknown>>;
    readonly signal?: AbortSignal;
    read(): Promise<Uint8Array<ArrayBuffer>>;
  }): Promise<{
    readonly bytes: Uint8Array;
    readonly format: 'exofbx';
    readonly type: 'spatial-fbx';
    readonly analysis: FbxCookResult['analysis'];
  }>;
}

const validateProcessorOptions = (options: Readonly<Record<string, unknown>>): FbxConvertOptions => {
  let animationSampleRate: number | undefined;

  for (const key of Object.keys(options)) {
    if (key === 'animationSampleRate') {
      const rate = options[key];

      if (typeof rate !== 'number' || !Number.isFinite(rate) || rate < 1 || rate > 120) {
        throw new TypeError('Invalid fbx option animationSampleRate: expected finite number in [1, 120].');
      }

      animationSampleRate = rate;
      continue;
    }

    throw new TypeError(`Invalid fbx processor option: ${key}`);
  }

  return animationSampleRate === undefined ? {} : { animationSampleRate };
};

/** Create a standalone AssetProcessor backed directly by ExoJS's native FBX 7.4 parser and converter. */
export const createFbxAssetProcessor = (): FbxAssetProcessorContract => ({
  id: 'fbx',
  version: '1',
  identity(options: Readonly<Record<string, unknown>> = {}) {
    const validated = validateProcessorOptions(options);

    return `exojs-fbx@7400;cooked@1;rate=${validated.animationSampleRate ?? 'auto'}`;
  },
  async process(context) {
    const validated = validateProcessorOptions(context.options);
    const source = await context.read();
    const cooked = await cookFbx(source, { ...validated, ...(context.signal === undefined ? {} : { signal: context.signal }) });

    return {
      bytes: cooked.bytes,
      format: cooked.format,
      type: cooked.type,
      analysis: cooked.analysis,
    };
  },
});
