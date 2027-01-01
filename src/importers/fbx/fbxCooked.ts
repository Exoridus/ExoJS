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
import { COOKED_SPATIAL_MODEL_MAGIC, isCookedSpatialModel, parseFbxDocument, toUint8Array } from './fbxParser';

const COOKED_SPATIAL_MODEL_VERSION = 2;
const COOKED_SPATIAL_MODEL_HEADER_BYTES = 16; // 8 magic + 4 version + 4 jsonByteLength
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

interface CookedSpatialModelHeader {
  readonly format: 'exojs-spatial-model';
  readonly version: 2;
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
 * Internal format-neutral cooked spatial model serializer (`EXOSPM\0\0`, version 2).
 * Kept internal to ExoJS rather than exposed as an FBX-specific public container format.
 * @internal
 */
export const encodeCookedSpatialModel = (model: FbxNormalizedModel): Uint8Array => {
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

  const header: CookedSpatialModelHeader = {
    format: 'exojs-spatial-model',
    version: COOKED_SPATIAL_MODEL_VERSION,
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
  const payloadStart = align8(COOKED_SPATIAL_MODEL_HEADER_BYTES + jsonBytes.byteLength);
  const totalBytes = payloadStart + cursor;
  const output = new Uint8Array(totalBytes);
  output.set(COOKED_SPATIAL_MODEL_MAGIC, 0);
  const view = new DataView(output.buffer);
  view.setUint32(8, COOKED_SPATIAL_MODEL_VERSION, true);
  view.setUint32(12, jsonBytes.byteLength, true);
  output.set(jsonBytes, COOKED_SPATIAL_MODEL_HEADER_BYTES);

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

const validateCookedNodeGraph = (nodes: readonly FbxNormalizedNode[], rootNodes: readonly number[]): void => {
  const count = nodes.length;

  if (count > FBX_LIMITS.maxSceneNodes) {
    failFbx('$cooked.nodes', `cooked node count (${count}) exceeds limit.`, 'limit');
  }

  for (let i = 0; i < rootNodes.length; i++) {
    const root = rootNodes[i];

    if (typeof root !== 'number' || !Number.isInteger(root) || root < 0 || root >= count) {
      failFbx(`$cooked.rootNodes[${i}]`, 'cooked rootNode index is out of range.');
    }
  }

  const state = new Uint8Array(count); // 0=unvisited, 1=visiting, 2=done

  const walk = (idx: number, depth: number): void => {
    if (depth > FBX_LIMITS.maxHierarchyDepth) {
      failFbx('$cooked.nodes', `cooked node hierarchy depth exceeds limit (${FBX_LIMITS.maxHierarchyDepth}).`, 'limit');
    }

    if (state[idx] === 1) {
      failFbx('$cooked.nodes', 'cooked node graph contains a cycle.');
    }

    if (state[idx] === 2) {
      return;
    }

    state[idx] = 1;
    const node = nodes[idx];
    const rawChildren: unknown = node?.children;

    if (node === undefined || !Array.isArray(rawChildren)) {
      return failFbx(`$cooked.nodes[${idx}]`, 'malformed cooked node entry.');
    }

    for (const child of rawChildren as readonly unknown[]) {
      if (typeof child !== 'number' || !Number.isInteger(child) || child < 0 || child >= count) {
        return failFbx(`$cooked.nodes[${idx}].children`, 'cooked child node index is out of range.');
      }

      walk(child, depth + 1);
    }

    state[idx] = 2;
  };

  for (let i = 0; i < count; i++) {
    if (state[i] === 0) {
      walk(i, 0);
    }
  }
};

const validatePrimitiveIndices = (indices: Uint16Array | Uint32Array, vertexCount: number, path: string): void => {
  for (let i = 0; i < indices.length; i++) {
    const idx = indices[i] ?? 0;

    if (idx >= vertexCount) {
      failFbx(path, `cooked triangle index ${idx} exceeds vertex count ${vertexCount}.`);
    }
  }
};

const requireHeaderArray = <T>(value: unknown, path: string): readonly T[] => {
  if (!Array.isArray(value)) {
    return failFbx(path, `missing or invalid cooked section "${path}".`);
  }

  return value as readonly T[];
};

const strOrEmpty = (value: unknown): string => (typeof value === 'string' ? value : '');

interface RawCookedHeader {
  readonly format?: unknown;
  readonly version?: unknown;
  readonly metadata?: unknown;
  readonly rootNodes?: unknown;
  readonly nodes?: unknown;
  readonly meshes?: unknown;
  readonly materials?: unknown;
  readonly textures?: unknown;
  readonly skins?: unknown;
  readonly animations?: unknown;
  readonly diagnostics?: unknown;
}

interface RawCookedMesh {
  readonly name?: unknown;
  readonly primitives?: unknown;
}

interface RawCookedSkin {
  readonly name?: unknown;
  readonly joints?: unknown;
  readonly inverseBindMatrices?: unknown;
}

interface RawCookedAnimation {
  readonly name?: unknown;
  readonly duration?: unknown;
  readonly sampleRate?: unknown;
  readonly channels?: unknown;
}

/**
 * Decode and bounds-check an internal cooked spatial model payload back into `FbxNormalizedModel`.
 * All structural, range, and cycle violations fail with `FbxError`.
 * @internal
 */
export const decodeCookedSpatialModel = (
  input: ArrayBuffer | Uint8Array,
  options: { readonly maxDecodedBytes?: number; readonly signal?: AbortSignal } = {},
): FbxNormalizedModel => {
  checkAbort(options.signal);
  const bytes = toUint8Array(input);

  if (bytes.byteLength < COOKED_SPATIAL_MODEL_HEADER_BYTES || !isCookedSpatialModel(bytes)) {
    return failFbx('$cooked', 'invalid cooked spatial model magic header.');
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = view.getUint32(8, true);

  if (version !== COOKED_SPATIAL_MODEL_VERSION) {
    return failFbx('$cooked.version', `unsupported cooked spatial model version ${version}.`, 'unsupported');
  }

  const jsonLen = view.getUint32(12, true);
  const payloadStart = align8(COOKED_SPATIAL_MODEL_HEADER_BYTES + jsonLen);

  if (jsonLen === 0 || jsonLen > 32 * 1024 * 1024 || payloadStart > bytes.byteLength) {
    return failFbx('$cooked.header', 'invalid or truncated cooked spatial model JSON header.');
  }

  let parsedRaw: unknown;

  try {
    parsedRaw = JSON.parse(
      textDecoder.decode(bytes.subarray(COOKED_SPATIAL_MODEL_HEADER_BYTES, COOKED_SPATIAL_MODEL_HEADER_BYTES + jsonLen)),
    );
  } catch (error) {
    return failFbx('$cooked.header', 'malformed JSON in cooked spatial model header.', 'invalid', error);
  }

  if (parsedRaw === null || typeof parsedRaw !== 'object') {
    return failFbx('$cooked.header', 'cooked spatial model header must be a JSON object.');
  }

  const parsedHeader = parsedRaw as RawCookedHeader;

  if (
    parsedHeader.format !== 'exojs-spatial-model' ||
    parsedHeader.version !== COOKED_SPATIAL_MODEL_VERSION ||
    parsedHeader.metadata === null ||
    typeof parsedHeader.metadata !== 'object'
  ) {
    return failFbx('$cooked.header', 'cooked spatial model header format/version mismatch.');
  }

  const rawRootNodes = requireHeaderArray<number>(parsedHeader.rootNodes, '$cooked.rootNodes');
  const rawNodes = requireHeaderArray<FbxNormalizedNode>(parsedHeader.nodes, '$cooked.nodes');
  const rawMeshes = requireHeaderArray<RawCookedMesh>(parsedHeader.meshes, '$cooked.meshes');
  const rawMaterials = requireHeaderArray<FbxNormalizedMaterial>(parsedHeader.materials, '$cooked.materials');
  const rawTextures = requireHeaderArray<CookedTextureHeader>(parsedHeader.textures, '$cooked.textures');
  const rawSkins = requireHeaderArray<RawCookedSkin>(parsedHeader.skins, '$cooked.skins');
  const rawAnimations = requireHeaderArray<RawCookedAnimation>(parsedHeader.animations, '$cooked.animations');
  const rawDiagnostics = requireHeaderArray<FbxDiagnostic>(parsedHeader.diagnostics, '$cooked.diagnostics');

  validateCookedNodeGraph(rawNodes, rawRootNodes);

  const payload = bytes.subarray(payloadStart);
  const budget = new FbxDecodeBudget(options.maxDecodedBytes ?? FBX_LIMITS.decodedBytes);

  const meshes: FbxNormalizedMesh[] = rawMeshes.map((mesh, meshIdx) => {
    const prims = requireHeaderArray<CookedPrimitiveHeader>(mesh.primitives, `$cooked.meshes[${meshIdx}].primitives`);

    return {
      name: strOrEmpty(mesh.name),
      primitives: prims.map((prim, primIdx): FbxNormalizedPrimitive => {
        const path = `meshes[${meshIdx}].primitives[${primIdx}]`;
        const width: unknown = prim.indexWidth;

        if (width !== 2 && width !== 4) {
          return failFbx(path, `invalid cooked indexWidth ${String(width)}.`);
        }

        const vertexBytes = readSpan(payload, prim.vertices, prim.vertexCount * 72, budget, `${path}.vertices`);
        const indexBytes = readSpan(payload, prim.indices, prim.indexCount * width, budget, `${path}.indices`);
        const indices = width === 4 ? decodeUint32(indexBytes) : decodeUint16(indexBytes);
        validatePrimitiveIndices(indices, prim.vertexCount, `${path}.indices`);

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
          indices,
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
    };
  });

  const textures: FbxNormalizedTexture[] = rawTextures.map((tex, texIdx) => ({
    name: tex.name,
    relativePath: tex.relativePath ?? undefined,
    mimeType: tex.mimeType ?? undefined,
    wrapU: tex.wrapU,
    wrapV: tex.wrapV,
    embeddedBytes:
      tex.embedded === null ? undefined : Uint8Array.from(readSpan(payload, tex.embedded, undefined, budget, `textures[${texIdx}]`)),
  }));

  const skins: FbxNormalizedSkin[] = rawSkins.map((skin, skinIdx) => {
    const joints = requireHeaderArray<number>(skin.joints, `skins[${skinIdx}].joints`);

    for (const j of joints) {
      if (typeof j !== 'number' || !Number.isInteger(j) || j < 0 || j >= rawNodes.length) {
        failFbx(`skins[${skinIdx}].joints`, `cooked skin joint index ${String(j)} is out of range.`);
      }
    }

    const ibmSpan = skin.inverseBindMatrices as BufferSpan;

    return {
      name: strOrEmpty(skin.name),
      joints,
      inverseBindMatrices: decodeFloat64(readSpan(payload, ibmSpan, joints.length * 16 * 8, budget, `skins[${skinIdx}]`)),
    };
  });

  const animations: FbxNormalizedAnimation[] = rawAnimations.map((anim, animIdx) => ({
    name: strOrEmpty(anim.name),
    duration: Number(anim.duration ?? 0),
    sampleRate: Number(anim.sampleRate ?? 30),
    channels: requireHeaderArray<CookedAnimChannelHeader>(anim.channels, `animations[${animIdx}].channels`).map(
      (ch, chIdx): FbxNormalizedAnimationChannel => {
        const path = `animations[${animIdx}].channels[${chIdx}]`;

        if (typeof ch.nodeIndex !== 'number' || !Number.isInteger(ch.nodeIndex) || ch.nodeIndex < 0 || ch.nodeIndex >= rawNodes.length) {
          return failFbx(path, `cooked animation channel nodeIndex ${String(ch.nodeIndex)} is out of range.`);
        }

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
      },
    ),
  }));

  return {
    metadata: parsedHeader.metadata as FbxModelMetadata,
    rootNodes: rawRootNodes,
    nodes: rawNodes,
    meshes,
    materials: rawMaterials,
    textures,
    skins,
    animations,
    diagnostics: rawDiagnostics,
  };
};

/** @internal */
export interface FbxCookStatistics {
  readonly estimatedGpuBytes: number;
  readonly meshes: number;
  readonly vertices: number;
  readonly triangles: number;
  readonly materials: number;
  readonly textures: number;
}

/** @internal */
export interface FbxCookResult {
  readonly bytes: Uint8Array;
  readonly format: 'spatial-model';
  readonly type: 'spatial-fbx';
  readonly normalized: FbxNormalizedModel;
  readonly analysis: {
    readonly source: FbxCookStatistics;
    readonly cooked: FbxCookStatistics;
    readonly diagnostics: readonly string[];
  };
}

/**
 * Shared internal offline cooking entry point: parses FBX 7.4 (binary or ASCII),
 * runs the exact same normalized conversion as direct runtime import, and emits an
 * internal format-neutral `spatial-model` payload with GPU/geometry statistics.
 * @internal
 */
export const cookSpatialFbx = async (input: ArrayBuffer | Uint8Array, options: FbxConvertOptions = {}): Promise<FbxCookResult> => {
  const document = await parseFbxDocument(input, options);
  const normalized = convertFbxDocument(document, options);
  const bytes = encodeCookedSpatialModel(normalized);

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
    format: 'spatial-model',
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
    readonly format: 'spatial-model';
    readonly type: 'spatial-fbx';
    readonly analysis: {
      readonly source: {
        readonly estimatedGpuBytes: number;
        readonly meshes: number;
        readonly vertices: number;
        readonly triangles: number;
        readonly materials: number;
        readonly textures: number;
      };
      readonly cooked: {
        readonly estimatedGpuBytes: number;
        readonly meshes: number;
        readonly vertices: number;
        readonly triangles: number;
        readonly materials: number;
        readonly textures: number;
      };
      readonly diagnostics: readonly string[];
    };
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
  version: '2',
  identity(options: Readonly<Record<string, unknown>> = {}) {
    const validated = validateProcessorOptions(options);

    return `exojs-fbx@7400;spatial-model@2;rate=${validated.animationSampleRate ?? 'auto'}`;
  },
  async process(context) {
    const validated = validateProcessorOptions(context.options);
    const source = await context.read();
    const cooked = await cookSpatialFbx(source, { ...validated, ...(context.signal === undefined ? {} : { signal: context.signal }) });

    return {
      bytes: cooked.bytes,
      format: cooked.format,
      type: cooked.type,
      analysis: cooked.analysis,
    };
  },
});
