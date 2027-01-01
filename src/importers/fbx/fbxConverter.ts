import type { Matrix4 } from '#math/Matrix4';

import { convertFbxAnimations } from './fbxAnimConvert';
import {
  type FbxDocument,
  type FbxNode,
  type FbxProperty70,
  findChild,
  findRootNode,
  propertyAsBigInt,
  propertyAsString,
  readProperties70,
  readProperties70WithTemplate,
  readPropNumber,
  readPropVec3,
  readTemplateProperties,
  splitFbxObjectName,
} from './fbxAst';
import { checkAbort, failFbx, FBX_LIMITS, FbxDecodeBudget, type FbxDiagnostic, requireFbxValue } from './fbxLimits';
import { convertFbxMaterials, convertFbxTextures, sanitizeFbxRelativePath } from './fbxMaterialConvert';
import {
  axisLabel,
  composeTrsMatrix4,
  computeAxisUnitRootTransform,
  evaluateFbxGeometricTrs,
  evaluateFbxLocalTrs,
  type FbxGeometricParams,
  type FbxTransformParams,
  ONE_VEC3,
  type Quat4,
  type Vec3,
  ZERO_VEC3,
} from './fbxMath';
import { convertFbxGeometry, type FbxConvertedGeometry } from './fbxMeshConvert';
import type {
  FbxConvertOptions,
  FbxNormalizedMesh,
  FbxNormalizedModel,
  FbxNormalizedNode,
  FbxNormalizedPrimitive,
  FbxNormalizedSkin,
} from './fbxNormalized';
import { buildFbxSkin, type FbxGraphConnection, type FbxGraphObject } from './fbxSkinConvert';

export { sanitizeFbxRelativePath } from './fbxMaterialConvert';

const TIME_MODE_FPS = new Map<number, number>([
  [0, 30],
  [1, 120],
  [2, 100],
  [3, 60],
  [4, 50],
  [5, 48],
  [6, 30],
  [7, 30 / 1.001],
  [8, 30],
  [9, 30 / 1.001],
  [10, 25],
  [11, 24],
  [12, 1000],
  [13, 24 / 1.001],
  [15, 96],
  [16, 72],
  [17, 60 / 1.001],
]);

const parseObjects = (document: FbxDocument): { readonly byId: Map<bigint, FbxGraphObject>; readonly list: FbxGraphObject[] } => {
  const byId = new Map<bigint, FbxGraphObject>();
  const list: FbxGraphObject[] = [];
  const objectsNode = findRootNode(document, 'Objects');

  if (objectsNode === undefined) {
    return { byId, list };
  }

  for (const child of objectsNode.children) {
    const id = propertyAsBigInt(child.properties[0]);

    if (id === undefined) {
      continue;
    }

    const rawName = propertyAsString(child.properties[1]) ?? '';
    const subType = propertyAsString(child.properties[2]) ?? '';
    const { name } = splitFbxObjectName(rawName, child.name);
    const entry: FbxGraphObject = { id, kind: child.name, name, subType, node: child };
    byId.set(id, entry);
    list.push(entry);
  }

  return { byId, list };
};

const parseConnections = (document: FbxDocument): FbxGraphConnection[] => {
  const connectionsNode = findRootNode(document, 'Connections');

  if (connectionsNode === undefined) {
    return [];
  }

  if (connectionsNode.children.length > FBX_LIMITS.maxConnections) {
    return failFbx('Connections', `connection count exceeds limit (${FBX_LIMITS.maxConnections}).`, 'limit');
  }

  const out: FbxGraphConnection[] = [];

  for (const child of connectionsNode.children) {
    if (child.name !== 'C' || child.properties.length < 3) {
      continue;
    }

    const kind = propertyAsString(child.properties[0]);
    const childId = propertyAsBigInt(child.properties[1]);
    const parentId = propertyAsBigInt(child.properties[2]);

    if ((kind !== 'OO' && kind !== 'OP' && kind !== 'PO' && kind !== 'PP') || childId === undefined || parentId === undefined) {
      continue;
    }

    out.push({ kind, childId, parentId, property: propertyAsString(child.properties[3]) ?? '' });
  }

  return out;
};

const buildAdjacency = (
  connections: readonly FbxGraphConnection[],
): {
  readonly childrenOf: Map<bigint, FbxGraphConnection[]>;
  readonly parentsOf: Map<bigint, FbxGraphConnection[]>;
} => {
  const childrenOf = new Map<bigint, FbxGraphConnection[]>();
  const parentsOf = new Map<bigint, FbxGraphConnection[]>();

  for (const conn of connections) {
    const ch = childrenOf.get(conn.parentId) ?? [];
    ch.push(conn);
    childrenOf.set(conn.parentId, ch);

    const pa = parentsOf.get(conn.childId) ?? [];
    pa.push(conn);
    parentsOf.set(conn.childId, pa);
  }

  return { childrenOf, parentsOf };
};

const readCreator = (document: FbxDocument): string => {
  const headerExt = findRootNode(document, 'FBXHeaderExtension');
  const creatorProp = headerExt === undefined ? undefined : propertyAsString(findChild(headerExt, 'Creator')?.properties[0]);

  if (creatorProp !== undefined && creatorProp !== '') {
    return creatorProp;
  }

  return propertyAsString(findRootNode(document, 'Creator')?.properties[0]) ?? '';
};

interface GlobalSettingsData {
  readonly upAxis: number;
  readonly upAxisSign: number;
  readonly frontAxis: number;
  readonly frontAxisSign: number;
  readonly coordAxis: number;
  readonly coordAxisSign: number;
  readonly unitScaleFactor: number;
  readonly frameRate: number;
}

const readGlobalSettings = (document: FbxDocument): GlobalSettingsData => {
  const gs = findRootNode(document, 'GlobalSettings');
  const props = gs === undefined ? new Map() : readProperties70(gs);
  const timeMode = readPropNumber(props, 'TimeMode', 0);
  const customFps = readPropNumber(props, 'CustomFrameRate', -1);

  return {
    upAxis: readPropNumber(props, 'UpAxis', 1),
    upAxisSign: readPropNumber(props, 'UpAxisSign', 1),
    frontAxis: readPropNumber(props, 'FrontAxis', 2),
    frontAxisSign: readPropNumber(props, 'FrontAxisSign', 1),
    coordAxis: readPropNumber(props, 'CoordAxis', 0),
    coordAxisSign: readPropNumber(props, 'CoordAxisSign', 1),
    unitScaleFactor: readPropNumber(props, 'UnitScaleFactor', 1),
    frameRate: timeMode === 14 && customFps > 0 ? customFps : (TIME_MODE_FPS.get(timeMode) ?? 30),
  };
};

const readModelTransformParams = (
  node: FbxNode,
  modelTemplateProps?: ReadonlyMap<string, FbxProperty70>,
): { readonly trs: FbxTransformParams; readonly geom: FbxGeometricParams; readonly inheritType: number } => {
  const props = readProperties70WithTemplate(node, modelTemplateProps);
  const rotationActive = readPropNumber(props, 'RotationActive', 1) !== 0;
  const rotationLimitOnly = readPropNumber(props, 'RotationSpaceForLimitOnly', 0) !== 0;
  const useRotationSpace = rotationActive && !rotationLimitOnly;

  return {
    trs: {
      lclTranslation: readPropVec3(props, 'Lcl Translation', ZERO_VEC3),
      lclRotation: readPropVec3(props, 'Lcl Rotation', ZERO_VEC3),
      lclScaling: readPropVec3(props, 'Lcl Scaling', ONE_VEC3),
      rotationOrder: useRotationSpace ? Math.trunc(readPropNumber(props, 'RotationOrder', 0)) : 0,
      rotationOffset: readPropVec3(props, 'RotationOffset', ZERO_VEC3),
      rotationPivot: readPropVec3(props, 'RotationPivot', ZERO_VEC3),
      preRotation: useRotationSpace ? readPropVec3(props, 'PreRotation', ZERO_VEC3) : ZERO_VEC3,
      postRotation: useRotationSpace ? readPropVec3(props, 'PostRotation', ZERO_VEC3) : ZERO_VEC3,
      scalingOffset: readPropVec3(props, 'ScalingOffset', ZERO_VEC3),
      scalingPivot: readPropVec3(props, 'ScalingPivot', ZERO_VEC3),
    },
    geom: {
      translation: readPropVec3(props, 'GeometricTranslation', ZERO_VEC3),
      rotation: readPropVec3(props, 'GeometricRotation', ZERO_VEC3),
      scaling: readPropVec3(props, 'GeometricScaling', ONE_VEC3),
    },
    inheritType: Math.trunc(readPropNumber(props, 'InheritType', 0)),
  };
};

/** Inspect external relative texture paths referenced by an FBX 7.4 structural document without inflating arrays. */
export const inspectFbxExternalTextures = (document: FbxDocument): readonly string[] => {
  const { byId, list } = parseObjects(document);
  const connections = parseConnections(document);
  const videoByTexture = new Map<bigint, FbxGraphObject>();

  for (const conn of connections) {
    if (conn.kind !== 'OO') {
      continue;
    }

    const child = byId.get(conn.childId);
    const parent = byId.get(conn.parentId);

    if (child?.kind === 'Video' && parent?.kind === 'Texture') {
      videoByTexture.set(parent.id, child);
    }
  }

  const paths = new Set<string>();

  for (const obj of list) {
    if (obj.kind !== 'Texture') {
      continue;
    }

    const video = videoByTexture.get(obj.id);
    const contentProp = video === undefined ? undefined : findChild(video.node, 'Content')?.properties[0];

    if (contentProp?.kind === 'raw' && contentProp.value.byteLength > 0) {
      continue;
    }

    const relRaw =
      propertyAsString(findChild(obj.node, 'RelativeFilename')?.properties[0]) ??
      (video === undefined ? undefined : propertyAsString(findChild(video.node, 'RelativeFilename')?.properties[0])) ??
      '';
    const sanitized = sanitizeFbxRelativePath(relRaw);

    if (sanitized !== undefined) {
      paths.add(sanitized);
    }
  }

  return [...paths].sort();
};

interface MutableNode {
  readonly name: string;
  parentIndex: number;
  readonly children: number[];
  readonly translation: Vec3;
  readonly rotation: Quat4;
  readonly scale: Vec3;
  meshIndex: number | undefined;
  skinIndex: number | undefined;
  readonly synthetic: boolean;
}

interface BuiltModelHierarchy {
  readonly mutableNodes: MutableNode[];
  readonly rootNodes: number[];
  readonly modelParentId: Map<bigint, bigint>;
  readonly nodeIndexByModelId: Map<bigint, number>;
  readonly inheritTypeByModelId: Map<bigint, number>;
  readonly transformParamsByModelId: Map<bigint, FbxTransformParams>;
  readonly geomTrsByModelId: Map<bigint, ReturnType<typeof evaluateFbxGeometricTrs>>;
}

const validateModelHierarchyDepth = (
  modelObjects: readonly FbxGraphObject[],
  modelParentId: ReadonlyMap<bigint, bigint>,
  byId: ReadonlyMap<bigint, FbxGraphObject>,
): void => {
  const depthMemo = new Map<bigint, number>();

  for (const modelObj of modelObjects) {
    if (depthMemo.has(modelObj.id)) {
      continue;
    }

    const chain: bigint[] = [];
    const inChain = new Set<bigint>();
    let cur = modelObj.id;
    let baseDepth = -1;

    while (cur !== 0n && byId.has(cur)) {
      const known = depthMemo.get(cur);

      if (known !== undefined) {
        baseDepth = known;
        break;
      }

      if (inChain.has(cur)) {
        failFbx('Objects.Model', 'FBX Model hierarchy contains a cycle.');
      }

      inChain.add(cur);
      chain.push(cur);
      const parent = modelParentId.get(cur);

      if (parent === undefined || parent === 0n || !byId.has(parent)) {
        baseDepth = -1;
        break;
      }

      cur = parent;
    }

    for (let i = chain.length - 1; i >= 0; i--) {
      baseDepth += 1;

      if (baseDepth > FBX_LIMITS.maxHierarchyDepth) {
        failFbx('Objects.Model', `node hierarchy depth exceeds limit (${FBX_LIMITS.maxHierarchyDepth}).`, 'limit');
      }

      const id = chain[i];

      if (id !== undefined) {
        depthMemo.set(id, baseDepth);
      }
    }
  }
};

const buildModelHierarchy = (
  modelObjects: readonly FbxGraphObject[],
  byId: ReadonlyMap<bigint, FbxGraphObject>,
  connections: readonly FbxGraphConnection[],
  rootConv: ReturnType<typeof computeAxisUnitRootTransform>,
  modelTemplateProps: ReadonlyMap<string, FbxProperty70>,
  diagnostics: FbxDiagnostic[],
): BuiltModelHierarchy => {
  if (modelObjects.length > FBX_LIMITS.maxSceneNodes) {
    return failFbx('Objects.Model', `scene node count (${modelObjects.length}) exceeds limit.`, 'limit');
  }

  const modelParentId = new Map<bigint, bigint>();

  for (const conn of connections) {
    if (conn.kind !== 'OO') {
      continue;
    }

    const child = byId.get(conn.childId);

    if (child?.kind !== 'Model') {
      continue;
    }

    if (conn.parentId === 0n || byId.get(conn.parentId)?.kind === 'Model') {
      modelParentId.set(child.id, conn.parentId);
    }
  }

  validateModelHierarchyDepth(modelObjects, modelParentId, byId);

  const mutableNodes: MutableNode[] = [];
  const rootNodes: number[] = [];
  let convRootIndex = -1;

  if (!rootConv.isIdentity) {
    convRootIndex = 0;
    mutableNodes.push({
      name: '',
      parentIndex: -1,
      children: [],
      translation: ZERO_VEC3,
      rotation: rootConv.rotation,
      scale: rootConv.scale,
      meshIndex: undefined,
      skinIndex: undefined,
      synthetic: true,
    });
    rootNodes.push(0);
  }

  const nodeIndexByModelId = new Map<bigint, number>();
  const inheritTypeByModelId = new Map<bigint, number>();
  const transformParamsByModelId = new Map<bigint, FbxTransformParams>();
  const geomTrsByModelId = new Map<bigint, ReturnType<typeof evaluateFbxGeometricTrs>>();

  for (const modelObj of modelObjects) {
    if (modelObj.subType === 'Camera') {
      diagnostics.push(
        Object.freeze({
          code: 'camera-metadata',
          path: `Models.${modelObj.name}`,
          message: `Camera node "${modelObj.name}" is retained as a transform node; camera projection is not instantiated automatically.`,
        }),
      );
    } else if (modelObj.subType === 'Light') {
      diagnostics.push(
        Object.freeze({
          code: 'light-metadata',
          path: `Models.${modelObj.name}`,
          message: `Light node "${modelObj.name}" is retained as a transform node; light emission is not instantiated automatically.`,
        }),
      );
    }

    const { trs, geom, inheritType } = readModelTransformParams(modelObj.node, modelTemplateProps);
    inheritTypeByModelId.set(modelObj.id, inheritType);
    transformParamsByModelId.set(modelObj.id, trs);
    const evaluated = evaluateFbxLocalTrs(trs, `Models.${modelObj.name}`);
    geomTrsByModelId.set(modelObj.id, evaluateFbxGeometricTrs(geom));
    const finalScale = resolveStaticInheritScale(
      modelObj,
      inheritType,
      evaluated.rotation,
      evaluated.scale,
      modelParentId,
      byId,
      modelTemplateProps,
      diagnostics,
    );

    const index = mutableNodes.length;
    nodeIndexByModelId.set(modelObj.id, index);
    mutableNodes.push({
      name: modelObj.name,
      parentIndex: -1,
      children: [],
      translation: evaluated.translation,
      rotation: evaluated.rotation,
      scale: finalScale,
      meshIndex: undefined,
      skinIndex: undefined,
      synthetic: false,
    });
  }

  for (const modelObj of modelObjects) {
    const idx = requireFbxValue(nodeIndexByModelId.get(modelObj.id), 'Objects.Model');
    const parentId = modelParentId.get(modelObj.id);
    const parentIdx = parentId !== undefined && parentId !== 0n ? nodeIndexByModelId.get(parentId) : undefined;
    const node = requireFbxValue(mutableNodes[idx], 'Objects.Model');

    if (parentIdx !== undefined) {
      node.parentIndex = parentIdx;
      requireFbxValue(mutableNodes[parentIdx], 'Objects.Model').children.push(idx);
    } else if (convRootIndex !== -1) {
      node.parentIndex = convRootIndex;
      requireFbxValue(mutableNodes[convRootIndex], 'Objects.Model').children.push(idx);
    } else {
      rootNodes.push(idx);
    }
  }

  return { mutableNodes, rootNodes, modelParentId, nodeIndexByModelId, inheritTypeByModelId, transformParamsByModelId, geomTrsByModelId };
};

const isUnitScale = (s: Vec3): boolean => Math.abs(s[0] - 1) < 1e-6 && Math.abs(s[1] - 1) < 1e-6 && Math.abs(s[2] - 1) < 1e-6;
const isUniformScale = (s: Vec3): boolean => Math.abs(s[0] - s[1]) < 1e-5 && Math.abs(s[0] - s[2]) < 1e-5;
const isNonZeroScale = (s: Vec3): boolean => Math.abs(s[0]) > 1e-9 && Math.abs(s[1]) > 1e-9 && Math.abs(s[2]) > 1e-9;
const isIdentityQuat = (q: Quat4): boolean => Math.abs(q[0]) < 1e-5 && Math.abs(q[1]) < 1e-5 && Math.abs(q[2]) < 1e-5;

const resolveStaticInheritScale = (
  modelObj: FbxGraphObject,
  inheritType: number,
  childRotation: Quat4,
  childScale: Vec3,
  modelParentId: ReadonlyMap<bigint, bigint>,
  byId: ReadonlyMap<bigint, FbxGraphObject>,
  modelTemplateProps: ReadonlyMap<string, FbxProperty70>,
  diagnostics: FbxDiagnostic[],
): Vec3 => {
  if (inheritType === 1) {
    return childScale;
  }

  const parentId = modelParentId.get(modelObj.id);
  const parentObj = parentId !== undefined && parentId !== 0n ? byId.get(parentId) : undefined;
  const parentScale = parentObj === undefined ? ONE_VEC3 : readModelTransformParams(parentObj.node, modelTemplateProps).trs.lclScaling;

  if (inheritType === 2 && !isUnitScale(parentScale)) {
    if (isNonZeroScale(parentScale) && (isUniformScale(parentScale) || isIdentityQuat(childRotation))) {
      return [childScale[0] / parentScale[0], childScale[1] / parentScale[1], childScale[2] / parentScale[2]];
    }

    diagnostics.push(
      Object.freeze({
        code: 'transform-fallback',
        path: `Models.${modelObj.name}.InheritType`,
        message: `Node "${modelObj.name}" uses InheritType=2 under non-uniform parent scale with rotation; native Node3D uses RSrs inheritance.`,
      }),
    );

    return childScale;
  }

  if (inheritType === 0 && !(parentScale[0] > 0 && isUniformScale(parentScale))) {
    diagnostics.push(
      Object.freeze({
        code: 'transform-fallback',
        path: `Models.${modelObj.name}.InheritType`,
        message: `Node "${modelObj.name}" uses InheritType=0 under non-uniform parent scale; native Node3D uses RSrs inheritance.`,
      }),
    );
  }

  return childScale;
};

const findSkinDeformer = (
  geomObj: FbxGraphObject,
  byId: ReadonlyMap<bigint, FbxGraphObject>,
  childrenOf: ReadonlyMap<bigint, readonly FbxGraphConnection[]>,
  diagnostics: FbxDiagnostic[],
): FbxGraphObject | undefined => {
  let skinDeformerObj: FbxGraphObject | undefined;

  for (const conn of childrenOf.get(geomObj.id) ?? []) {
    if (conn.kind !== 'OO') {
      continue;
    }

    const def = byId.get(conn.childId);

    if (def?.kind !== 'Deformer') {
      continue;
    }

    if (def.subType === 'Skin') {
      if (skinDeformerObj === undefined) {
        skinDeformerObj = def;
      } else {
        diagnostics.push(
          Object.freeze({
            code: 'unsupported-deformer',
            path: `Geometry.${geomObj.name}`,
            message: `Multiple Skin deformers on "${geomObj.name}"; only the first skin deformer is bound.`,
          }),
        );
      }
    } else if (def.subType === 'BlendShape') {
      diagnostics.push(
        Object.freeze({
          code: 'unsupported-deformer',
          path: `Geometry.${geomObj.name}.${def.name}`,
          message: `BlendShape deformer "${def.name}" is not supported by the FBX 7.4 core profile; base mesh geometry is preserved.`,
        }),
      );
    } else {
      diagnostics.push(
        Object.freeze({
          code: 'unsupported-deformer',
          path: `Geometry.${geomObj.name}.${def.name}`,
          message: `Deformer "${def.name}" (${def.subType}) is unsupported.`,
        }),
      );
    }
  }

  return skinDeformerObj;
};

/**
 * Convert a parsed FBX 7.4 AST document into the canonical ExoJS normalized
 * model representation shared by direct runtime import and offline cooking.
 */
export const convertFbxDocument = (document: FbxDocument, options: FbxConvertOptions = {}): FbxNormalizedModel => {
  checkAbort(options.signal);

  if (document.version !== 7400) {
    return failFbx('$document.version', `FBX version ${document.version} is unsupported; expected 7400.`, 'unsupported');
  }

  const budget = new FbxDecodeBudget(options.maxDecodedBytes ?? FBX_LIMITS.decodedBytes);
  const diagnostics: FbxDiagnostic[] = [];
  const creator = readCreator(document);
  const isBlender = creator.toLowerCase().includes('blender');
  const gs = readGlobalSettings(document);
  const rootConv = computeAxisUnitRootTransform(gs);
  const { byId, list } = parseObjects(document);
  const connections = parseConnections(document);
  const { childrenOf, parentsOf } = buildAdjacency(connections);

  const { textures, textureIndexById } = convertFbxTextures(list, byId, childrenOf, budget, diagnostics);
  const { materials, materialIndexById } = convertFbxMaterials(list, byId, childrenOf, textureIndexById, isBlender, diagnostics);
  const modelTemplateProps = readTemplateProperties(document, 'Model');
  const animStackTemplateProps = readTemplateProperties(document, 'AnimationStack');
  const modelObjects = list.filter(obj => obj.kind === 'Model');
  const { mutableNodes, rootNodes, modelParentId, nodeIndexByModelId, inheritTypeByModelId, transformParamsByModelId, geomTrsByModelId } =
    buildModelHierarchy(modelObjects, byId, connections, rootConv, modelTemplateProps, diagnostics);

  const fbxWorldCache = new Map<bigint, Matrix4>();

  const getFbxWorldMatrix = (modelId: bigint): Matrix4 => {
    const cached = fbxWorldCache.get(modelId);

    if (cached !== undefined) {
      return cached;
    }

    const node = requireFbxValue(mutableNodes[requireFbxValue(nodeIndexByModelId.get(modelId), 'Objects.Model')], 'Objects.Model');
    const local = composeTrsMatrix4(node.translation, node.rotation, node.scale);
    const parentId = modelParentId.get(modelId);

    if (parentId !== undefined && parentId !== 0n && nodeIndexByModelId.has(parentId)) {
      local.premultiply(getFbxWorldMatrix(parentId));
    }

    fbxWorldCache.set(modelId, local);

    return local;
  };

  const { meshes, skins } = attachModelMeshesAndSkins(
    modelObjects,
    byId,
    childrenOf,
    materialIndexById,
    nodeIndexByModelId,
    geomTrsByModelId,
    mutableNodes,
    getFbxWorldMatrix,
    budget,
    diagnostics,
    options.signal,
  );

  const animations = convertFbxAnimations(
    list,
    byId,
    childrenOf,
    parentsOf,
    nodeIndexByModelId,
    modelParentId,
    inheritTypeByModelId,
    transformParamsByModelId,
    document.format === 'ascii',
    options.animationSampleRate ?? gs.frameRate,
    budget,
    diagnostics,
    options.signal,
    animStackTemplateProps,
  );

  const nodes: FbxNormalizedNode[] = mutableNodes.map(n => ({
    name: n.name,
    parentIndex: n.parentIndex,
    children: n.children,
    translation: n.translation,
    rotation: n.rotation,
    scale: n.scale,
    meshIndex: n.meshIndex,
    skinIndex: n.skinIndex,
    synthetic: n.synthetic,
  }));

  let vertexCount = 0;
  let triangleCount = 0;

  for (const mesh of meshes) {
    for (const primitive of mesh.primitives) {
      vertexCount += primitive.vertexCount;
      triangleCount += primitive.indexCount / 3;
    }
  }

  return {
    metadata: {
      version: document.version,
      sourceFormat: document.format,
      creator,
      unitScaleMeters: rootConv.unitScaleMeters,
      upAxis: axisLabel(gs.upAxis, gs.upAxisSign),
      frontAxis: axisLabel(gs.frontAxis, gs.frontAxisSign),
      frameRate: gs.frameRate,
      meshCount: meshes.length,
      vertexCount,
      triangleCount,
      materialCount: materials.length,
      textureCount: textures.length,
      skinCount: skins.length,
      animationCount: animations.length,
    },
    rootNodes,
    nodes,
    meshes,
    materials,
    textures,
    skins,
    animations,
    diagnostics,
  };
};

const collectModelAttachments = (
  modelId: bigint,
  byId: ReadonlyMap<bigint, FbxGraphObject>,
  childrenOf: ReadonlyMap<bigint, readonly FbxGraphConnection[]>,
  materialIndexById: ReadonlyMap<bigint, number>,
): { readonly geomObj: FbxGraphObject | undefined; readonly materials: Array<number | undefined> } => {
  let geomObj: FbxGraphObject | undefined;
  const materials: Array<number | undefined> = [];

  for (const conn of childrenOf.get(modelId) ?? []) {
    if (conn.kind !== 'OO') {
      continue;
    }

    const child = byId.get(conn.childId);

    if (child?.kind === 'Geometry' && (child.subType === 'Mesh' || child.subType === '')) {
      geomObj ??= child;
    } else if (child?.kind === 'Material') {
      materials.push(materialIndexById.get(child.id));
    }
  }

  return { geomObj, materials };
};

const attachModelMeshesAndSkins = (
  modelObjects: readonly FbxGraphObject[],
  byId: ReadonlyMap<bigint, FbxGraphObject>,
  childrenOf: ReadonlyMap<bigint, readonly FbxGraphConnection[]>,
  materialIndexById: ReadonlyMap<bigint, number>,
  nodeIndexByModelId: ReadonlyMap<bigint, number>,
  geomTrsByModelId: ReadonlyMap<bigint, ReturnType<typeof evaluateFbxGeometricTrs>>,
  mutableNodes: MutableNode[],
  getFbxWorldMatrix: (id: bigint) => Matrix4,
  budget: FbxDecodeBudget,
  diagnostics: FbxDiagnostic[],
  signal: AbortSignal | undefined,
): { readonly meshes: FbxNormalizedMesh[]; readonly skins: FbxNormalizedSkin[] } => {
  const meshes: FbxNormalizedMesh[] = [];
  const skins: FbxNormalizedSkin[] = [];
  const geometryConvertedCache = new Map<string, FbxConvertedGeometry>();
  const sharedUnskinnedMeshIndex = new Map<string, number>();
  let totalPrimitives = 0;

  const pushMesh = (name: string, primitives: readonly FbxNormalizedPrimitive[]): number => {
    if (meshes.length >= FBX_LIMITS.maxMeshes) {
      return failFbx('Objects.Geometry', `mesh count exceeds limit (${FBX_LIMITS.maxMeshes}).`, 'limit');
    }

    if ((totalPrimitives += primitives.length) > FBX_LIMITS.maxPrimitives) {
      return failFbx('Objects.Geometry', `aggregate primitive count exceeds limit (${FBX_LIMITS.maxPrimitives}).`, 'limit');
    }

    const index = meshes.length;
    meshes.push({ name, primitives });

    return index;
  };

  for (const modelObj of modelObjects) {
    checkAbort(signal);
    const { geomObj, materials: modelMaterialIndices } = collectModelAttachments(modelObj.id, byId, childrenOf, materialIndexById);

    if (geomObj === undefined) {
      continue;
    }

    const geomTrs = requireFbxValue(geomTrsByModelId.get(modelObj.id), 'Objects.Model');
    const modelNodeIdx = requireFbxValue(nodeIndexByModelId.get(modelObj.id), 'Objects.Model');
    const skinDeformerObj = findSkinDeformer(geomObj, byId, childrenOf, diagnostics);
    const cacheKey = `${geomObj.id.toString()}:${modelMaterialIndices.join(',')}`;
    let converted = geometryConvertedCache.get(cacheKey);

    if (converted === undefined) {
      converted = convertFbxGeometry(geomObj.node, modelMaterialIndices, budget, diagnostics, `Geometry.${geomObj.name || geomObj.id}`);
      geometryConvertedCache.set(cacheKey, converted);
    }

    if (converted.primitives.length === 0) {
      continue;
    }

    let meshIndex: number;
    let skinIndex: number | undefined;

    if (skinDeformerObj === undefined) {
      meshIndex =
        sharedUnskinnedMeshIndex.get(cacheKey) ??
        pushMesh(
          geomObj.name || modelObj.name,
          converted.primitives.map(p => p.primitive),
        );
      sharedUnskinnedMeshIndex.set(cacheKey, meshIndex);
    } else {
      let finalPrimitives: FbxNormalizedPrimitive[] = converted.primitives.map(p => p.primitive);
      const skinResult = buildFbxSkin(
        skinDeformerObj,
        modelObj,
        modelNodeIdx,
        geomTrs.matrix,
        converted,
        byId,
        childrenOf,
        nodeIndexByModelId,
        getFbxWorldMatrix,
        budget,
        diagnostics,
        `Deformer.${skinDeformerObj.name || skinDeformerObj.id}`,
      );

      if (skinResult !== undefined) {
        if (skins.length >= FBX_LIMITS.maxSkins) {
          return failFbx('Objects.Deformer', `skin count exceeds limit (${FBX_LIMITS.maxSkins}).`, 'limit');
        }

        skinIndex = skins.length;
        skins.push(skinResult.skin);
        finalPrimitives = skinResult.primitives;
      }

      meshIndex = pushMesh(geomObj.name || modelObj.name, finalPrimitives);
    }

    const hostNode = requireFbxValue(mutableNodes[modelNodeIdx], 'Objects.Model');

    if (skinIndex === undefined && !geomTrs.isIdentity) {
      const geomNodeIdx = mutableNodes.length;
      mutableNodes.push({
        name: `${modelObj.name}_GeometryOffset`,
        parentIndex: modelNodeIdx,
        children: [],
        translation: geomTrs.translation,
        rotation: geomTrs.rotation,
        scale: geomTrs.scale,
        meshIndex,
        skinIndex: undefined,
        synthetic: true,
      });
      hostNode.children.push(geomNodeIdx);
    } else {
      hostNode.meshIndex = meshIndex;
      hostNode.skinIndex = skinIndex;
    }
  }

  return { meshes, skins };
};
