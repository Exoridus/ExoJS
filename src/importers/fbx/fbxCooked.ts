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

const requireRecord = (value: unknown, path: string): Readonly<Record<string, unknown>> => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return failFbx(path, `expected object at "${path}".`);
  }

  return value as Readonly<Record<string, unknown>>;
};

const requireNonNegInt = (value: unknown, path: string): number => {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    return failFbx(path, `expected non-negative integer at "${path}".`);
  }

  return value;
};

const requireFiniteVec = (value: unknown, length: number, path: string): readonly number[] => {
  if (!Array.isArray(value) || value.length !== length) {
    return failFbx(path, `expected ${length}-element numeric vector at "${path}".`);
  }

  for (let i = 0; i < length; i++) {
    const item: unknown = value[i];

    if (typeof item !== 'number' || !Number.isFinite(item)) {
      return failFbx(path, `expected finite number at "${path}[${i}]".`);
    }
  }

  return value as readonly number[];
};

const readSpan = (
  payload: Uint8Array,
  rawSpan: unknown,
  expectedByteLength: number | undefined,
  budget: FbxDecodeBudget,
  path: string,
): Uint8Array => {
  const span = requireRecord(rawSpan, path);
  const offset = span.offset;
  const byteLength = span.byteLength;

  if (
    typeof offset !== 'number' ||
    typeof byteLength !== 'number' ||
    !Number.isSafeInteger(offset) ||
    !Number.isSafeInteger(byteLength) ||
    offset < 0 ||
    byteLength < 0 ||
    offset + byteLength > payload.byteLength
  ) {
    return failFbx(path, 'cooked FBX buffer span is out of bounds.');
  }

  if (expectedByteLength !== undefined && byteLength !== expectedByteLength) {
    return failFbx(path, `cooked FBX buffer span byteLength (${byteLength}) does not match expected ${expectedByteLength}.`);
  }

  budget.add(byteLength, path);

  return payload.subarray(offset, offset + byteLength);
};

const decodeFloat32 = (bytes: Uint8Array, path: string): Float32Array => {
  if (bytes.byteLength % 4 !== 0) {
    return failFbx(path, `cooked float32 buffer byteLength (${bytes.byteLength}) is not a multiple of 4.`);
  }

  const count = bytes.byteLength / 4;
  const out = new Float32Array(count);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  for (let i = 0; i < count; i++) {
    out[i] = view.getFloat32(i * 4, true);
  }

  return out;
};

const decodeFloat64 = (bytes: Uint8Array, path: string): Float64Array => {
  if (bytes.byteLength % 8 !== 0) {
    return failFbx(path, `cooked float64 buffer byteLength (${bytes.byteLength}) is not a multiple of 8.`);
  }

  const count = bytes.byteLength / 8;
  const out = new Float64Array(count);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  for (let i = 0; i < count; i++) {
    out[i] = view.getFloat64(i * 8, true);
  }

  return out;
};

const decodeUint16 = (bytes: Uint8Array, path: string): Uint16Array => {
  if (bytes.byteLength % 2 !== 0) {
    return failFbx(path, `cooked uint16 buffer byteLength (${bytes.byteLength}) is not a multiple of 2.`);
  }

  const count = bytes.byteLength / 2;
  const out = new Uint16Array(count);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  for (let i = 0; i < count; i++) {
    out[i] = view.getUint16(i * 2, true);
  }

  return out;
};

const decodeUint32 = (bytes: Uint8Array, path: string): Uint32Array => {
  if (bytes.byteLength % 4 !== 0) {
    return failFbx(path, `cooked uint32 buffer byteLength (${bytes.byteLength}) is not a multiple of 4.`);
  }

  const count = bytes.byteLength / 4;
  const out = new Uint32Array(count);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  for (let i = 0; i < count; i++) {
    out[i] = view.getUint32(i * 4, true);
  }

  return out;
};

const readOptionalIndex = (raw: unknown, maxExclusive: number, path: string): number | undefined => {
  if (raw === undefined || raw === null) {
    return undefined;
  }

  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 0 || raw >= maxExclusive) {
    return failFbx(path, `cooked index at "${path}" is out of range.`);
  }

  return raw;
};

const validateCookedNodeEntry = (raw: unknown, idx: number, nodeCount: number, meshCount: number, skinCount: number): FbxNormalizedNode => {
  const path = `$cooked.nodes[${idx}]`;
  const rec = requireRecord(raw, path);
  const rawChildren = requireHeaderArray<unknown>(rec.children, `${path}.children`);
  const children: number[] = [];

  for (let c = 0; c < rawChildren.length; c++) {
    const child = rawChildren[c];

    if (typeof child !== 'number' || !Number.isInteger(child) || child < 0 || child >= nodeCount) {
      return failFbx(`${path}.children[${c}]`, 'cooked child node index is out of range.');
    }

    children.push(child);
  }

  const translation = requireFiniteVec(rec.translation, 3, `${path}.translation`) as readonly [number, number, number];
  const rotation = requireFiniteVec(rec.rotation, 4, `${path}.rotation`) as readonly [number, number, number, number];
  const scale = requireFiniteVec(rec.scale, 3, `${path}.scale`) as readonly [number, number, number];
  const rawParent = rec.parentIndex;
  const parentIndex = rawParent === undefined || rawParent === null ? -1 : Number(rawParent);

  if (!Number.isInteger(parentIndex) || parentIndex < -1 || parentIndex >= nodeCount) {
    failFbx(`${path}.parentIndex`, 'cooked parentIndex is out of range.');
  }

  return {
    name: strOrEmpty(rec.name),
    parentIndex,
    children,
    translation,
    rotation,
    scale,
    meshIndex: readOptionalIndex(rec.meshIndex, meshCount, `${path}.meshIndex`),
    skinIndex: readOptionalIndex(rec.skinIndex, skinCount, `${path}.skinIndex`),
    synthetic: Boolean(rec.synthetic),
  };
};

const validateRootNodeIndices = (rootNodes: readonly unknown[], count: number): void => {
  for (let i = 0; i < rootNodes.length; i++) {
    const root = rootNodes[i];

    if (typeof root !== 'number' || !Number.isInteger(root) || root < 0 || root >= count) {
      failFbx(`$cooked.rootNodes[${i}]`, 'cooked rootNode index is out of range.');
    }
  }
};

const validateCookedNodeGraph = (
  rawNodes: readonly unknown[],
  rootNodes: readonly unknown[],
  meshCount: number,
  skinCount: number,
): FbxNormalizedNode[] => {
  const count = rawNodes.length;

  if (count > FBX_LIMITS.maxSceneNodes) {
    failFbx('$cooked.nodes', `cooked node count (${count}) exceeds limit.`, 'limit');
  }

  validateRootNodeIndices(rootNodes, count);

  const nodes = rawNodes.map((raw, idx) => validateCookedNodeEntry(raw, idx, count, meshCount, skinCount));
  // Iterative post-order DFS validates acyclicity and order-independent longest path depth.
  const state = new Uint8Array(count);
  const maxSubtreeDepth = new Int32Array(count);

  for (let start = 0; start < count; start++) {
    if (state[start] !== 0) {
      continue;
    }

    const stack: Array<{ readonly idx: number; childPos: number }> = [{ idx: start, childPos: 0 }];
    state[start] = 1;

    while (stack.length > 0) {
      const top = stack[stack.length - 1];
      const topNode = top === undefined ? undefined : nodes[top.idx];

      if (top === undefined || topNode === undefined) {
        break;
      }

      const children = topNode.children;

      if (top.childPos < children.length) {
        const child = children[top.childPos] ?? 0;
        top.childPos++;

        if (state[child] === 1) {
          failFbx('$cooked.nodes', 'cooked node graph contains a cycle.');
        }

        if (state[child] === 0) {
          state[child] = 1;
          stack.push({ idx: child, childPos: 0 });

          if (stack.length - 1 > FBX_LIMITS.maxHierarchyDepth) {
            failFbx('$cooked.nodes', `cooked node hierarchy depth exceeds limit (${FBX_LIMITS.maxHierarchyDepth}).`, 'limit');
          }
        }
      } else {
        let best = 0;

        for (const child of children) {
          best = Math.max(best, (maxSubtreeDepth[child] ?? 0) + 1);
        }

        if (best > FBX_LIMITS.maxHierarchyDepth) {
          failFbx('$cooked.nodes', `cooked node hierarchy depth exceeds limit (${FBX_LIMITS.maxHierarchyDepth}).`, 'limit');
        }

        maxSubtreeDepth[top.idx] = best;
        state[top.idx] = 2;
        stack.pop();
      }
    }
  }

  return nodes;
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

const decodeCookedPrimitive = (
  rawPrim: unknown,
  path: string,
  materialCount: number,
  payload: Uint8Array,
  budget: FbxDecodeBudget,
): FbxNormalizedPrimitive => {
  const prim = requireRecord(rawPrim, path);
  const width = prim.indexWidth;

  if (width !== 2 && width !== 4) {
    return failFbx(path, `invalid cooked indexWidth ${String(width)}.`);
  }

  const vertexCount = requireNonNegInt(prim.vertexCount, `${path}.vertexCount`);
  const indexCount = requireNonNegInt(prim.indexCount, `${path}.indexCount`);
  const materialIndex = readOptionalIndex(prim.materialIndex, materialCount, `${path}.materialIndex`);

  const vertexBytes = readSpan(payload, prim.vertices, vertexCount * 72, budget, `${path}.vertices`);
  const indexBytes = readSpan(payload, prim.indices, indexCount * width, budget, `${path}.indices`);
  const indices = width === 4 ? decodeUint32(indexBytes, `${path}.indices`) : decodeUint16(indexBytes, `${path}.indices`);
  validatePrimitiveIndices(indices, vertexCount, `${path}.indices`);

  let skinWeights: FbxNormalizedSkinWeights | undefined;
  const rawSw = prim.skinWeights;

  if (rawSw !== undefined && rawSw !== null) {
    const sw = requireRecord(rawSw, `${path}.skinWeights`);
    const influences = sw.influences;

    if (influences !== 4 && influences !== 8) {
      return failFbx(`${path}.skinWeights.influences`, `invalid cooked skinWeights influences ${String(influences)}.`);
    }

    const jointCount = requireNonNegInt(sw.jointCount, `${path}.skinWeights.jointCount`);

    if (jointCount < 1 || jointCount > FBX_LIMITS.maxSkinJoints) {
      return failFbx(`${path}.skinWeights.jointCount`, `cooked skinWeights jointCount must be in [1, ${FBX_LIMITS.maxSkinJoints}].`);
    }

    const jBytes = readSpan(payload, sw.joints, vertexCount * influences * 2, budget, `${path}.skin.joints`);
    const wBytes = readSpan(payload, sw.weights, vertexCount * influences * 4, budget, `${path}.skin.weights`);
    const joints = decodeUint16(jBytes, `${path}.skin.joints`);
    const weights = decodeFloat32(wBytes, `${path}.skin.weights`);

    for (let i = 0; i < joints.length; i++) {
      const jointIdx = joints[i] ?? 0;

      if (jointIdx >= jointCount) {
        return failFbx(`${path}.skin.joints`, `cooked skin joint index ${jointIdx} exceeds jointCount ${jointCount}.`);
      }

      if (!Number.isFinite(weights[i] ?? 0)) {
        return failFbx(`${path}.skin.weights`, 'cooked skin weight must be finite.');
      }
    }

    skinWeights = { influences, jointCount, joints, weights };
  }

  return {
    materialIndex,
    vertices: decodeFloat32(vertexBytes, `${path}.vertices`),
    indices,
    vertexCount,
    indexCount,
    hasNormals: Boolean(prim.hasNormals),
    hasTangents: Boolean(prim.hasTangents),
    hasUv0: Boolean(prim.hasUv0),
    hasUv1: Boolean(prim.hasUv1),
    hasColors: Boolean(prim.hasColors),
    skinWeights,
  };
};

const requireFiniteNumber = (value: unknown, path: string): number => {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return failFbx(path, `expected finite number at "${path}".`);
  }

  return value;
};

const validateCookedTextureBinding = (rawBinding: unknown, path: string, textureCount: number): void => {
  const bRec = requireRecord(rawBinding, path);
  const texIdx = bRec.textureIndex;

  if (typeof texIdx !== 'number' || !Number.isInteger(texIdx) || texIdx < 0 || texIdx >= textureCount) {
    failFbx(`${path}.textureIndex`, 'cooked material textureIndex is out of range.');
  }

  if (bRec.texCoord !== 0 && bRec.texCoord !== 1) {
    failFbx(`${path}.texCoord`, 'cooked material texCoord must be 0 or 1.');
  }

  requireFiniteVec(bRec.offset, 2, `${path}.offset`);
  requireFiniteNumber(bRec.rotation, `${path}.rotation`);
  requireFiniteVec(bRec.scale, 2, `${path}.scale`);
};

const isFloat32Finite = (v: number): boolean => Number.isFinite(v) && Number.isFinite(Math.fround(v));

const validateCookedMaterial = (rawMat: unknown, matIdx: number, textureCount: number): FbxNormalizedMaterial => {
  const path = `$cooked.materials[${matIdx}]`;
  const rec = requireRecord(rawMat, path);
  const baseColor = requireFiniteVec(rec.baseColorFactor, 4, `${path}.baseColorFactor`);
  const emissive = requireFiniteVec(rec.emissiveFactor, 3, `${path}.emissiveFactor`);

  if (baseColor.some(c => c < 0 || c > 1) || emissive.some(c => c < 0 || !isFloat32Finite(c))) {
    failFbx(path, 'cooked material color factor is out of range.');
  }

  const metallic = requireFiniteNumber(rec.metallicFactor, `${path}.metallicFactor`);
  const roughness = requireFiniteNumber(rec.roughnessFactor, `${path}.roughnessFactor`);
  const normalScale = requireFiniteNumber(rec.normalScale, `${path}.normalScale`);
  const alphaCutoff = requireFiniteNumber(rec.alphaCutoff, `${path}.alphaCutoff`);

  if (
    metallic < 0 ||
    metallic > 1 ||
    roughness < 0 ||
    roughness > 1 ||
    alphaCutoff < 0 ||
    alphaCutoff > 1 ||
    !isFloat32Finite(normalScale)
  ) {
    failFbx(path, 'cooked material scalar factor is out of range.');
  }

  if (rec.alphaMode !== 'OPAQUE' && rec.alphaMode !== 'MASK' && rec.alphaMode !== 'BLEND') {
    failFbx(`${path}.alphaMode`, 'invalid cooked material alphaMode.');
  }

  for (const slot of ['baseColorTexture', 'metallicRoughnessTexture', 'normalTexture', 'emissiveTexture'] as const) {
    const binding = rec[slot];

    if (binding !== undefined && binding !== null) {
      validateCookedTextureBinding(binding, `${path}.${slot}`, textureCount);
    }
  }

  return rawMat as FbxNormalizedMaterial;
};

const validateAnimSamples = (times: Float64Array, values: Float64Array, path: string): void => {
  if (times.length === 0) {
    failFbx(`${path}.times`, 'cooked animation channel times must be non-empty.');
  }

  for (let i = 0; i < times.length; i++) {
    const t = times[i] ?? 0;

    if (!Number.isFinite(t) || t < 0 || (i > 0 && t < (times[i - 1] ?? 0))) {
      failFbx(`${path}.times`, 'cooked animation channel times must be finite and non-decreasing.');
    }
  }

  for (let i = 0; i < values.length; i++) {
    if (!Number.isFinite(values[i] ?? 0)) {
      failFbx(`${path}.values`, 'cooked animation channel values must be finite.');
    }
  }
};

const decodeCookedAnimChannel = (
  rawCh: unknown,
  path: string,
  nodeCount: number,
  payload: Uint8Array,
  budget: FbxDecodeBudget,
): FbxNormalizedAnimationChannel => {
  const ch = requireRecord(rawCh, path);
  const nodeIndex = ch.nodeIndex;

  if (typeof nodeIndex !== 'number' || !Number.isInteger(nodeIndex) || nodeIndex < 0 || nodeIndex >= nodeCount) {
    return failFbx(path, `cooked animation channel nodeIndex ${String(nodeIndex)} is out of range.`);
  }

  const chPath = ch.path;

  if (chPath !== 'translation' && chPath !== 'rotation' && chPath !== 'scale') {
    return failFbx(`${path}.path`, `invalid cooked animation channel path ${String(chPath)}.`);
  }

  const interpolation = ch.interpolation;

  if (interpolation !== 'LINEAR' && interpolation !== 'STEP') {
    return failFbx(`${path}.interpolation`, `invalid cooked animation interpolation ${String(interpolation)}.`);
  }

  const expectedItemSize: 3 | 4 = chPath === 'rotation' ? 4 : 3;

  if (ch.itemSize !== expectedItemSize) {
    return failFbx(`${path}.itemSize`, `invalid cooked animation itemSize for ${chPath}.`);
  }

  const times = decodeFloat64(readSpan(payload, ch.times, undefined, budget, `${path}.times`), `${path}.times`);
  const values = decodeFloat64(
    readSpan(payload, ch.values, times.length * expectedItemSize * 8, budget, `${path}.values`),
    `${path}.values`,
  );
  validateAnimSamples(times, values, path);

  return {
    nodeIndex,
    path: chPath,
    interpolation,
    itemSize: expectedItemSize,
    times,
    values,
  };
};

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
  const rawNodes = requireHeaderArray<unknown>(parsedHeader.nodes, '$cooked.nodes');
  const rawMeshes = requireHeaderArray<unknown>(parsedHeader.meshes, '$cooked.meshes');
  const rawMaterials = requireHeaderArray<unknown>(parsedHeader.materials, '$cooked.materials');
  const rawTextures = requireHeaderArray<unknown>(parsedHeader.textures, '$cooked.textures');
  const rawSkins = requireHeaderArray<unknown>(parsedHeader.skins, '$cooked.skins');
  const rawAnimations = requireHeaderArray<unknown>(parsedHeader.animations, '$cooked.animations');
  const rawDiagnostics = requireHeaderArray<unknown>(parsedHeader.diagnostics, '$cooked.diagnostics');

  const nodes = validateCookedNodeGraph(rawNodes, rawRootNodes, rawMeshes.length, rawSkins.length);

  const payload = bytes.subarray(payloadStart);
  const budget = new FbxDecodeBudget(options.maxDecodedBytes ?? FBX_LIMITS.decodedBytes);

  const textures: FbxNormalizedTexture[] = rawTextures.map((rawTex, texIdx) => {
    const tex = requireRecord(rawTex, `$cooked.textures[${texIdx}]`);
    const embedded = tex.embedded;
    const wrapU = tex.wrapU === 'clamp' ? 'clamp' : 'repeat';
    const wrapV = tex.wrapV === 'clamp' ? 'clamp' : 'repeat';

    return {
      name: strOrEmpty(tex.name),
      relativePath: typeof tex.relativePath === 'string' ? tex.relativePath : undefined,
      mimeType: typeof tex.mimeType === 'string' ? tex.mimeType : undefined,
      wrapU,
      wrapV,
      embeddedBytes:
        embedded === null || embedded === undefined
          ? undefined
          : Uint8Array.from(readSpan(payload, embedded, undefined, budget, `textures[${texIdx}]`)),
    };
  });

  const materials: FbxNormalizedMaterial[] = rawMaterials.map((rawMat, matIdx) => validateCookedMaterial(rawMat, matIdx, textures.length));

  const meshes: FbxNormalizedMesh[] = rawMeshes.map((rawMesh, meshIdx) => {
    const mesh = requireRecord(rawMesh, `$cooked.meshes[${meshIdx}]`);
    const prims = requireHeaderArray<unknown>(mesh.primitives, `$cooked.meshes[${meshIdx}].primitives`);

    return {
      name: strOrEmpty(mesh.name),
      primitives: prims.map((prim, primIdx) =>
        decodeCookedPrimitive(prim, `meshes[${meshIdx}].primitives[${primIdx}]`, materials.length, payload, budget),
      ),
    };
  });

  const skins: FbxNormalizedSkin[] = rawSkins.map((rawSkin, skinIdx) => {
    const skin = requireRecord(rawSkin, `$cooked.skins[${skinIdx}]`);
    const joints = requireHeaderArray<number>(skin.joints, `skins[${skinIdx}].joints`);

    for (const j of joints) {
      if (typeof j !== 'number' || !Number.isInteger(j) || j < 0 || j >= nodes.length) {
        failFbx(`skins[${skinIdx}].joints`, `cooked skin joint index ${String(j)} is out of range.`);
      }
    }

    return {
      name: strOrEmpty(skin.name),
      joints,
      inverseBindMatrices: decodeFloat64(
        readSpan(payload, skin.inverseBindMatrices, joints.length * 16 * 8, budget, `skins[${skinIdx}]`),
        `skins[${skinIdx}].inverseBindMatrices`,
      ),
    };
  });

  const animations: FbxNormalizedAnimation[] = rawAnimations.map((rawAnim, animIdx) => {
    const anim = requireRecord(rawAnim, `$cooked.animations[${animIdx}]`);
    const duration = requireFiniteNumber(anim.duration, `$cooked.animations[${animIdx}].duration`);
    const sampleRate = requireFiniteNumber(anim.sampleRate, `$cooked.animations[${animIdx}].sampleRate`);

    if (duration < 0 || sampleRate <= 0) {
      return failFbx(`$cooked.animations[${animIdx}]`, 'cooked animation duration/sampleRate is out of range.');
    }

    const rawChannels = requireHeaderArray<unknown>(anim.channels, `animations[${animIdx}].channels`);
    const channels = rawChannels.map((ch, chIdx) =>
      decodeCookedAnimChannel(ch, `animations[${animIdx}].channels[${chIdx}]`, nodes.length, payload, budget),
    );

    for (let chIdx = 0; chIdx < channels.length; chIdx++) {
      const ch = channels[chIdx];
      const lastTime = ch === undefined ? 0 : (ch.times[ch.times.length - 1] ?? 0);

      if (lastTime > duration + 1e-6) {
        return failFbx(`$cooked.animations[${animIdx}].channels[${chIdx}]`, 'cooked animation channel timestamp exceeds clip duration.');
      }
    }

    return {
      name: strOrEmpty(anim.name),
      duration,
      sampleRate,
      channels,
    };
  });

  const diagnostics: FbxDiagnostic[] = rawDiagnostics.map((rawDiag, diagIdx) => {
    requireRecord(rawDiag, `$cooked.diagnostics[${diagIdx}]`);

    return rawDiag as FbxDiagnostic;
  });

  return {
    metadata: parsedHeader.metadata as FbxModelMetadata,
    rootNodes: rawRootNodes,
    nodes,
    meshes,
    materials,
    textures,
    skins,
    animations,
    diagnostics,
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
