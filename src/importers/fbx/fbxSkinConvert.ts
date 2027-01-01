import { Matrix4 } from '#math/Matrix4';

import { type FbxNode, findChild, propertyAsString, readNodeInt32Array, readNodeNumberArray } from './fbxAst';
import { failFbx, FBX_LIMITS, type FbxDecodeBudget, type FbxDiagnostic, requireFbxValue } from './fbxLimits';
import type { FbxConvertedGeometry } from './fbxMeshConvert';
import type { FbxNormalizedPrimitive, FbxNormalizedSkin, FbxNormalizedSkinWeights } from './fbxNormalized';

export interface FbxGraphConnection {
  readonly kind: 'OO' | 'OP' | 'PO' | 'PP';
  readonly childId: bigint;
  readonly parentId: bigint;
  readonly property: string;
}

export interface FbxGraphObject {
  readonly id: bigint;
  readonly kind: string;
  readonly name: string;
  readonly subType: string;
  readonly node: FbxNode;
}

export interface FbxSkinBuildResult {
  readonly skin: FbxNormalizedSkin;
  readonly primitives: FbxNormalizedPrimitive[];
}

const readMatrix16 = (node: FbxNode | undefined, path: string): Matrix4 | undefined => {
  const arr = readNodeNumberArray(node, path);

  if (arr === undefined) {
    return undefined;
  }

  if (arr.length !== 16) {
    return failFbx(path, `expected 16 matrix elements, found ${arr.length}.`);
  }

  for (let i = 0; i < 16; i++) {
    if (!Number.isFinite(arr[i] ?? Number.NaN)) {
      return failFbx(path, 'matrix contains non-finite elements.');
    }
  }

  return new Matrix4().fromArray(arr);
};

const findClusterBone = (
  clusterId: bigint,
  byId: ReadonlyMap<bigint, FbxGraphObject>,
  childrenOf: ReadonlyMap<bigint, readonly FbxGraphConnection[]>,
): FbxGraphObject | undefined => {
  for (const cConn of childrenOf.get(clusterId) ?? []) {
    if (cConn.kind === 'OO') {
      const candidate = byId.get(cConn.childId);

      if (candidate?.kind === 'Model') {
        return candidate;
      }
    }
  }

  return undefined;
};

const computeClusterIbm = (
  cluster: FbxGraphObject,
  boneObj: FbxGraphObject,
  meshModelId: bigint,
  geomMatrix: Matrix4,
  getFbxWorldMatrix: (id: bigint) => Matrix4,
  path: string,
): Matrix4 => {
  const clusterTransform = readMatrix16(findChild(cluster.node, 'Transform'), `${path}.${cluster.name}.Transform`);

  if (clusterTransform !== undefined) {
    return clusterTransform.clone().multiply(geomMatrix);
  }

  const boneBind =
    readMatrix16(findChild(cluster.node, 'TransformLink'), `${path}.${cluster.name}.TransformLink`) ??
    getFbxWorldMatrix(boneObj.id).clone();
  const meshBind = getFbxWorldMatrix(meshModelId).clone();

  return boneBind.clone().invert().multiply(meshBind).multiply(geomMatrix);
};

const accumulateClusterWeights = (
  cluster: FbxGraphObject,
  jointOrdinal: number,
  controlPointCount: number,
  cpWeights: ReadonlyArray<Map<number, number>>,
  path: string,
): void => {
  const indexes = readNodeInt32Array(findChild(cluster.node, 'Indexes'), `${path}.${cluster.name}.Indexes`);
  const weights = readNodeNumberArray(findChild(cluster.node, 'Weights'), `${path}.${cluster.name}.Weights`);

  if (indexes === undefined || weights === undefined) {
    return;
  }

  if (indexes.length !== weights.length) {
    failFbx(`${path}.${cluster.name}`, 'Cluster Indexes and Weights arrays have mismatched lengths.');
  }

  for (let i = 0; i < indexes.length; i++) {
    const cp = indexes[i] ?? -1;
    const w = weights[i] ?? Number.NaN;

    if (cp < 0 || cp >= controlPointCount) {
      failFbx(`${path}.${cluster.name}.Indexes[${i}]`, `control point index ${cp} out of bounds.`);
    }

    if (!Number.isFinite(w) || w < 0) {
      failFbx(`${path}.${cluster.name}.Weights[${i}]`, 'skin weight must be finite and nonnegative.');
    }

    if (w === 0) {
      continue;
    }

    const map = requireFbxValue(cpWeights[cp], path);
    map.set(jointOrdinal, (map.get(jointOrdinal) ?? 0) + w);
  }
};

const packPrimitiveSkinWeights = (
  converted: FbxConvertedGeometry,
  cpWeights: ReadonlyArray<Map<number, number>>,
  influences: 4 | 8,
  jointCount: number,
  rigidJointOrdinal: number,
  budget: FbxDecodeBudget,
  path: string,
): FbxNormalizedPrimitive[] =>
  converted.primitives.map(convPrim => {
    const vCount = convPrim.controlPointIndices.length;
    budget.add(vCount * influences * 6, path);
    const joints = new Uint16Array(vCount * influences);
    const weights = new Float32Array(vCount * influences);

    for (let v = 0; v < vCount; v++) {
      const cp = convPrim.controlPointIndices[v] ?? 0;
      const map = requireFbxValue(cpWeights[cp], path);
      const base = v * influences;

      if (map.size === 0) {
        joints[base] = rigidJointOrdinal;
        weights[base] = 1;
        continue;
      }

      const sorted = [...map.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0]).slice(0, influences);
      let sum = 0;

      for (const [, w] of sorted) {
        sum += w;
      }

      for (const [slot, [joint, weight]] of sorted.entries()) {
        joints[base + slot] = joint;
        weights[base + slot] = weight / sum;
      }
    }

    const skinWeights: FbxNormalizedSkinWeights = { joints, weights, influences, jointCount };

    return {
      ...convPrim.primitive,
      skinWeights,
    };
  });

const summarizeInfluenceCounts = (
  converted: FbxConvertedGeometry,
  cpWeights: ReadonlyArray<Map<number, number>>,
  path: string,
): { readonly unweightedVertexCount: number; readonly truncatedVertexCount: number; readonly maxInfluences: number } => {
  let unweightedVertexCount = 0;
  let truncatedVertexCount = 0;
  let maxInfluences = 0;

  for (const convPrim of converted.primitives) {
    for (let v = 0; v < convPrim.controlPointIndices.length; v++) {
      const map = requireFbxValue(cpWeights[convPrim.controlPointIndices[v] ?? 0], path);

      if (map.size === 0) {
        unweightedVertexCount++;
      } else {
        if (map.size > 8) {
          truncatedVertexCount++;
        }

        maxInfluences = Math.max(maxInfluences, map.size);
      }
    }
  }

  return { unweightedVertexCount, truncatedVertexCount, maxInfluences };
};

const collectSkinClusters = (
  skinObj: FbxGraphObject,
  meshModelObj: FbxGraphObject,
  geomMatrix: Matrix4,
  controlPointCount: number,
  byId: ReadonlyMap<bigint, FbxGraphObject>,
  childrenOf: ReadonlyMap<bigint, readonly FbxGraphConnection[]>,
  nodeIndexByModelId: ReadonlyMap<bigint, number>,
  getFbxWorldMatrix: (id: bigint) => Matrix4,
  path: string,
): {
  readonly jointNodeIndices: number[];
  readonly jointIndexByNodeIdx: Map<number, number>;
  readonly inverseBindList: Matrix4[];
  readonly cpWeights: Array<Map<number, number>>;
} => {
  const jointNodeIndices: number[] = [];
  const jointIndexByNodeIdx = new Map<number, number>();
  const inverseBindList: Matrix4[] = [];
  const cpWeights: Array<Map<number, number>> = Array.from({ length: controlPointCount }, () => new Map<number, number>());

  for (const conn of childrenOf.get(skinObj.id) ?? []) {
    if (conn.kind !== 'OO') {
      continue;
    }

    const cluster = byId.get(conn.childId);

    if (cluster?.kind !== 'Deformer' || cluster.subType !== 'Cluster') {
      continue;
    }

    const linkMode = propertyAsString(findChild(cluster.node, 'Mode')?.properties[0]) ?? 'Normalize';

    if (linkMode === 'Additive') {
      return failFbx(`${path}.${cluster.name}`, 'Additive skin cluster LinkMode is unsupported; re-export with Normalize.', 'unsupported');
    }

    const boneObj = findClusterBone(cluster.id, byId, childrenOf);
    const boneNodeIdx = boneObj === undefined ? undefined : nodeIndexByModelId.get(boneObj.id);

    if (boneObj === undefined || boneNodeIdx === undefined) {
      continue;
    }

    let jointOrdinal = jointIndexByNodeIdx.get(boneNodeIdx);

    if (jointOrdinal === undefined) {
      if (jointNodeIndices.length >= FBX_LIMITS.maxSkinJoints) {
        return failFbx(path, `skin joint count exceeds limit (${FBX_LIMITS.maxSkinJoints}).`, 'limit');
      }

      jointOrdinal = jointNodeIndices.length;
      jointIndexByNodeIdx.set(boneNodeIdx, jointOrdinal);
      jointNodeIndices.push(boneNodeIdx);
      inverseBindList.push(computeClusterIbm(cluster, boneObj, meshModelObj.id, geomMatrix, getFbxWorldMatrix, path));
    }

    accumulateClusterWeights(cluster, jointOrdinal, controlPointCount, cpWeights, path);
  }

  return { jointNodeIndices, jointIndexByNodeIdx, inverseBindList, cpWeights };
};

/** Build a normalized skin definition and per-primitive vertex skin weights from an FBX Skin deformer. */
export const buildFbxSkin = (
  skinObj: FbxGraphObject,
  meshModelObj: FbxGraphObject,
  meshNodeIdx: number,
  geomMatrix: Matrix4,
  converted: FbxConvertedGeometry,
  byId: ReadonlyMap<bigint, FbxGraphObject>,
  childrenOf: ReadonlyMap<bigint, readonly FbxGraphConnection[]>,
  nodeIndexByModelId: ReadonlyMap<bigint, number>,
  getFbxWorldMatrix: (id: bigint) => Matrix4,
  budget: FbxDecodeBudget,
  diagnostics: FbxDiagnostic[],
  path: string,
): FbxSkinBuildResult | undefined => {
  const skinningType = propertyAsString(findChild(skinObj.node, 'SkinningType')?.properties[0]) ?? 'Linear';

  if (skinningType !== 'Linear') {
    diagnostics.push(
      Object.freeze({
        code: 'unsupported-feature',
        path: `${path}.SkinningType`,
        message: `Skin deformer "${skinObj.name}" uses SkinningType="${skinningType}"; native skinning evaluates linear blend skinning.`,
      }),
    );
  }

  const { jointNodeIndices, jointIndexByNodeIdx, inverseBindList, cpWeights } = collectSkinClusters(
    skinObj,
    meshModelObj,
    geomMatrix,
    converted.controlPointCount,
    byId,
    childrenOf,
    nodeIndexByModelId,
    getFbxWorldMatrix,
    path,
  );

  if (jointNodeIndices.length === 0) {
    return undefined;
  }

  const { unweightedVertexCount, truncatedVertexCount, maxInfluences } = summarizeInfluenceCounts(converted, cpWeights, path);

  let rigidJointOrdinal = -1;

  if (unweightedVertexCount > 0) {
    const existing = jointIndexByNodeIdx.get(meshNodeIdx);

    if (existing !== undefined) {
      rigidJointOrdinal = existing;
    } else {
      rigidJointOrdinal = jointNodeIndices.length;
      jointIndexByNodeIdx.set(meshNodeIdx, rigidJointOrdinal);
      jointNodeIndices.push(meshNodeIdx);
      inverseBindList.push(geomMatrix.clone());
    }

    diagnostics.push(
      Object.freeze({
        code: 'skin-unweighted-vertices',
        path,
        message: `${unweightedVertexCount} skinned vertex/vertices had zero bone weights; bound rigidly to mesh node "${meshModelObj.name}".`,
      }),
    );
  }

  if (truncatedVertexCount > 0) {
    diagnostics.push(
      Object.freeze({
        code: 'skin-influence-truncated',
        path,
        message: `${truncatedVertexCount} vertex/vertices had >8 skin influences; retained top 8 by weight and renormalized.`,
      }),
    );
  }

  const influences: 4 | 8 = maxInfluences > 4 ? 8 : 4;
  const jointCount = jointNodeIndices.length;
  const inverseBindMatrices = new Float64Array(jointCount * 16);
  budget.add(jointCount * 16 * 8, path);

  for (let j = 0; j < jointCount; j++) {
    const elems = requireFbxValue(inverseBindList[j], path).elements;
    inverseBindMatrices.set(elems, j * 16);
    inverseBindMatrices[j * 16 + 3] = 0;
    inverseBindMatrices[j * 16 + 7] = 0;
    inverseBindMatrices[j * 16 + 11] = 0;
    inverseBindMatrices[j * 16 + 15] = 1;
  }

  const primitives = packPrimitiveSkinWeights(converted, cpWeights, influences, jointCount, rigidJointOrdinal, budget, path);

  return {
    skin: {
      name: skinObj.name || `${meshModelObj.name}_Skin`,
      joints: jointNodeIndices,
      inverseBindMatrices,
    },
    primitives,
  };
};
