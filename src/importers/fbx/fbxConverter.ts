import type { Matrix4 } from '#math/Matrix4';

import { convertFbxAnimations } from './fbxAnimConvert';
import {
  type FbxDocument,
  type FbxNode,
  findChild,
  findRootNode,
  propertyAsBigInt,
  propertyAsString,
  readProperties70,
  readPropNumber,
  readPropString,
  readPropVec3,
  splitFbxObjectName,
} from './fbxAst';
import { checkAbort, failFbx, FBX_LIMITS, FbxDecodeBudget, type FbxDiagnostic, requireFbxValue } from './fbxLimits';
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
  FbxNormalizedMaterial,
  FbxNormalizedMesh,
  FbxNormalizedModel,
  FbxNormalizedNode,
  FbxNormalizedPrimitive,
  FbxNormalizedSkin,
  FbxNormalizedTexture,
  FbxNormalizedTextureBinding,
} from './fbxNormalized';
import { buildFbxSkin, type FbxGraphConnection, type FbxGraphObject } from './fbxSkinConvert';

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

const clamp01 = (v: number): number => Math.max(0, Math.min(1, v));

const isPngBytes = (b: Uint8Array): boolean => b.byteLength >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47;
const isJpegBytes = (b: Uint8Array): boolean => b.byteLength >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
const isWebpBytes = (b: Uint8Array): boolean =>
  b.byteLength >= 12 &&
  b[0] === 0x52 &&
  b[1] === 0x49 &&
  b[2] === 0x46 &&
  b[3] === 0x46 &&
  b[8] === 0x57 &&
  b[9] === 0x45 &&
  b[10] === 0x42 &&
  b[11] === 0x50;

const detectImageMime = (bytes: Uint8Array, pathHint: string): string | undefined => {
  if (isPngBytes(bytes)) {
    return 'image/png';
  }

  if (isJpegBytes(bytes)) {
    return 'image/jpeg';
  }

  if (isWebpBytes(bytes)) {
    return 'image/webp';
  }

  const lower = pathHint.toLowerCase();

  if (lower.endsWith('.png')) {
    return 'image/png';
  }

  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) {
    return 'image/jpeg';
  }

  return lower.endsWith('.webp') ? 'image/webp' : undefined;
};

/** Normalize an external FBX relative texture path, rejecting absolute host paths or parent escapes. */
export const sanitizeFbxRelativePath = (raw: string): string | undefined => {
  const trimmed = raw.trim();

  if (trimmed === '' || /^(?:[A-Za-z]:|[\\/]{2}|\/|[a-z][a-z0-9+.-]*:)/i.test(trimmed)) {
    return undefined;
  }

  const parts: string[] = [];

  for (const segment of trimmed.replaceAll('\\', '/').split('/')) {
    if (segment === '' || segment === '.') {
      continue;
    }

    if (segment === '..') {
      if (parts.length === 0) {
        return undefined;
      }

      parts.pop();
      continue;
    }

    if (/[\p{Cc}?#]/u.test(segment)) {
      return undefined;
    }

    parts.push(segment);
  }

  return parts.length === 0 ? undefined : parts.join('/');
};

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
): { readonly trs: FbxTransformParams; readonly geom: FbxGeometricParams; readonly inheritType: number } => {
  const props = readProperties70(node);

  return {
    trs: {
      lclTranslation: readPropVec3(props, 'Lcl Translation', ZERO_VEC3),
      lclRotation: readPropVec3(props, 'Lcl Rotation', ZERO_VEC3),
      lclScaling: readPropVec3(props, 'Lcl Scaling', ONE_VEC3),
      rotationOrder: Math.trunc(readPropNumber(props, 'RotationOrder', 0)),
      rotationOffset: readPropVec3(props, 'RotationOffset', ZERO_VEC3),
      rotationPivot: readPropVec3(props, 'RotationPivot', ZERO_VEC3),
      preRotation: readPropVec3(props, 'PreRotation', ZERO_VEC3),
      postRotation: readPropVec3(props, 'PostRotation', ZERO_VEC3),
      scalingOffset: readPropVec3(props, 'ScalingOffset', ZERO_VEC3),
      scalingPivot: readPropVec3(props, 'ScalingPivot', ZERO_VEC3),
    },
    geom: {
      translation: readPropVec3(props, 'GeometricTranslation', ZERO_VEC3),
      rotation: readPropVec3(props, 'GeometricRotation', ZERO_VEC3),
      scaling: readPropVec3(props, 'GeometricScaling', ONE_VEC3),
    },
    inheritType: Math.trunc(readPropNumber(props, 'InheritType', 1)),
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

const findTextureVideo = (
  texId: bigint,
  byId: ReadonlyMap<bigint, FbxGraphObject>,
  childrenOf: ReadonlyMap<bigint, readonly FbxGraphConnection[]>,
): FbxGraphObject | undefined => {
  for (const conn of childrenOf.get(texId) ?? []) {
    if (conn.kind !== 'OO') {
      continue;
    }

    const child = byId.get(conn.childId);

    if (child?.kind === 'Video') {
      return child;
    }
  }

  return undefined;
};

const readTexturePathPair = (
  texObj: FbxGraphObject,
  videoObj: FbxGraphObject | undefined,
): { readonly relRaw: string; readonly fileRaw: string } => {
  const texRel = propertyAsString(findChild(texObj.node, 'RelativeFilename')?.properties[0]);
  const vidRel = videoObj === undefined ? undefined : propertyAsString(findChild(videoObj.node, 'RelativeFilename')?.properties[0]);
  const texFile = propertyAsString(findChild(texObj.node, 'FileName')?.properties[0]);
  const vidFile = videoObj === undefined ? undefined : propertyAsString(findChild(videoObj.node, 'Filename')?.properties[0]);

  return {
    relRaw: texRel ?? vidRel ?? '',
    fileRaw: texFile ?? vidFile ?? '',
  };
};

const extractEmbeddedTexture = (
  videoObj: FbxGraphObject | undefined,
  texIndex: number,
  fallbackPath: string,
  budget: FbxDecodeBudget,
): { readonly embeddedBytes?: Uint8Array | undefined; readonly mimeType?: string | undefined } => {
  const contentProp = videoObj === undefined ? undefined : findChild(videoObj.node, 'Content')?.properties[0];

  if (contentProp?.kind !== 'raw' || contentProp.value.byteLength === 0) {
    return {};
  }

  if (contentProp.value.byteLength > FBX_LIMITS.maxImageBytes) {
    return failFbx(`Textures[${texIndex}]`, 'embedded texture exceeds maximum image byte limit.', 'limit');
  }

  budget.add(contentProp.value.byteLength, `Textures[${texIndex}]`);

  return {
    embeddedBytes: contentProp.value,
    mimeType: detectImageMime(contentProp.value, fallbackPath),
  };
};

const convertOneTexture = (
  texObj: FbxGraphObject,
  texIndex: number,
  byId: ReadonlyMap<bigint, FbxGraphObject>,
  childrenOf: ReadonlyMap<bigint, readonly FbxGraphConnection[]>,
  budget: FbxDecodeBudget,
  diagnostics: FbxDiagnostic[],
): FbxNormalizedTexture => {
  const videoObj = findTextureVideo(texObj.id, byId, childrenOf);
  const { relRaw, fileRaw } = readTexturePathPair(texObj, videoObj);
  const fallbackPath = relRaw !== '' ? relRaw : fileRaw;
  const { embeddedBytes, mimeType } = extractEmbeddedTexture(videoObj, texIndex, fallbackPath, budget);
  const relativePath = embeddedBytes === undefined ? sanitizeFbxRelativePath(relRaw) : undefined;

  if (embeddedBytes === undefined && relativePath === undefined && fallbackPath !== '') {
    diagnostics.push(
      Object.freeze({
        code: 'external-texture-skipped',
        path: `Textures[${texIndex}]`,
        message: `Texture "${texObj.name}" references non-relative or unsafe path "${fallbackPath}"; skipped.`,
      }),
    );
  }

  const props = readProperties70(texObj.node);

  return {
    name: texObj.name,
    relativePath,
    embeddedBytes,
    mimeType,
    wrapU: readPropNumber(props, 'WrapModeU', 0) === 1 ? 'clamp' : 'repeat',
    wrapV: readPropNumber(props, 'WrapModeV', 0) === 1 ? 'clamp' : 'repeat',
  };
};

const convertTextures = (
  list: readonly FbxGraphObject[],
  byId: ReadonlyMap<bigint, FbxGraphObject>,
  childrenOf: ReadonlyMap<bigint, readonly FbxGraphConnection[]>,
  budget: FbxDecodeBudget,
  diagnostics: FbxDiagnostic[],
): { readonly textures: FbxNormalizedTexture[]; readonly textureIndexById: Map<bigint, number> } => {
  const textureObjects = list.filter(obj => obj.kind === 'Texture');

  if (textureObjects.length > FBX_LIMITS.maxTextures) {
    return failFbx('Objects.Texture', `texture count (${textureObjects.length}) exceeds limit.`, 'limit');
  }

  const textureIndexById = new Map<bigint, number>();
  const textures: FbxNormalizedTexture[] = [];

  for (const texObj of textureObjects) {
    const texIndex = textures.length;
    textureIndexById.set(texObj.id, texIndex);
    textures.push(convertOneTexture(texObj, texIndex, byId, childrenOf, budget, diagnostics));
  }

  return { textures, textureIndexById };
};

const buildTextureBinding = (texObj: FbxGraphObject, texIndex: number): FbxNormalizedTextureBinding => {
  const props = readProperties70(texObj.node);
  const translation = readPropVec3(props, 'Translation', ZERO_VEC3);
  const scaling = readPropVec3(props, 'Scaling', ONE_VEC3);
  const rotation = readPropVec3(props, 'Rotation', ZERO_VEC3);
  const uvSet = readPropString(props, 'UVSet', '');

  return {
    textureIndex: texIndex,
    texCoord: uvSet.includes('1') ? 1 : 0,
    offset: [translation[0], -translation[1]],
    rotation: (-rotation[2] * Math.PI) / 180,
    scale: [scaling[0], scaling[1]],
  };
};

const convertMaterialMetallic = (
  props: ReadonlyMap<string, ReturnType<typeof readProperties70> extends Map<string, infer V> ? V : never>,
): number => {
  if (props.has('Metallic')) {
    return clamp01(readPropNumber(props, 'Metallic', 0));
  }

  if (props.has('Metalness')) {
    return clamp01(readPropNumber(props, 'Metalness', 0));
  }

  return clamp01(readPropNumber(props, 'ReflectionFactor', 0));
};

const convertMaterials = (
  list: readonly FbxGraphObject[],
  byId: ReadonlyMap<bigint, FbxGraphObject>,
  childrenOf: ReadonlyMap<bigint, readonly FbxGraphConnection[]>,
  textureIndexById: ReadonlyMap<bigint, number>,
  isBlender: boolean,
  diagnostics: FbxDiagnostic[],
): { readonly materials: FbxNormalizedMaterial[]; readonly materialIndexById: Map<bigint, number> } => {
  const materialObjects = list.filter(obj => obj.kind === 'Material');

  if (materialObjects.length > FBX_LIMITS.maxMaterials) {
    return failFbx('Objects.Material', `material count (${materialObjects.length}) exceeds limit.`, 'limit');
  }

  const materialIndexById = new Map<bigint, number>();
  const materials: FbxNormalizedMaterial[] = [];

  for (const matObj of materialObjects) {
    const matIndex = materials.length;
    materialIndexById.set(matObj.id, matIndex);
    const props = readProperties70(matObj.node);
    const diffuseColor = readPropVec3(props, 'DiffuseColor', readPropVec3(props, 'Diffuse', [0.8, 0.8, 0.8]));
    const diffuseFactor = readPropNumber(props, 'DiffuseFactor', 1);

    let alpha = 1;

    if (props.has('Opacity')) {
      alpha = clamp01(readPropNumber(props, 'Opacity', 1));
    } else if (props.has('TransparencyFactor') || props.has('TransparentColor')) {
      const tc = readPropVec3(props, 'TransparentColor', ONE_VEC3);
      const tf = clamp01(readPropNumber(props, 'TransparencyFactor', 0));
      alpha = 1 - clamp01(((tc[0] + tc[1] + tc[2]) / 3) * tf);
    }

    const hasEmissive = props.has('EmissiveColor') || props.has('Emissive');
    const emissiveColor = readPropVec3(props, 'EmissiveColor', readPropVec3(props, 'Emissive', ZERO_VEC3));
    const emissiveScale = hasEmissive ? readPropNumber(props, 'EmissiveFactor', 1) : 0;

    let roughnessFactor = 0.5;

    if (props.has('Roughness')) {
      roughnessFactor = clamp01(readPropNumber(props, 'Roughness', 0.5));
    } else if (props.has('ShininessExponent') || props.has('Shininess')) {
      const shininess = Math.max(0, readPropNumber(props, 'ShininessExponent', readPropNumber(props, 'Shininess', 25)));
      roughnessFactor =
        isBlender || shininess <= 100 ? clamp01(1 - Math.sqrt(Math.min(100, shininess) / 100)) : clamp01(Math.sqrt(2 / (shininess + 2)));
    }

    const bumpFactor = readPropNumber(props, 'BumpFactor', 1);
    const normalScale = Number.isFinite(bumpFactor) && bumpFactor !== 0 ? bumpFactor : 1;
    const slots = resolveMaterialTextureSlots(matObj, matIndex, byId, childrenOf, textureIndexById, diagnostics);

    materials.push({
      name: matObj.name,
      baseColorFactor: [
        clamp01(diffuseColor[0] * diffuseFactor),
        clamp01(diffuseColor[1] * diffuseFactor),
        clamp01(diffuseColor[2] * diffuseFactor),
        alpha,
      ],
      metallicFactor: convertMaterialMetallic(props),
      roughnessFactor,
      emissiveFactor: [
        Math.max(0, emissiveColor[0] * emissiveScale),
        Math.max(0, emissiveColor[1] * emissiveScale),
        Math.max(0, emissiveColor[2] * emissiveScale),
      ],
      normalScale,
      alphaMode: alpha < 0.999 ? 'BLEND' : 'OPAQUE',
      alphaCutoff: 0.5,
      doubleSided: false,
      baseColorTexture: slots.baseColorTexture,
      metallicRoughnessTexture: undefined,
      normalTexture: slots.normalTexture,
      emissiveTexture: slots.emissiveTexture,
    });
  }

  return { materials, materialIndexById };
};

const resolveMaterialTextureSlots = (
  matObj: FbxGraphObject,
  matIndex: number,
  byId: ReadonlyMap<bigint, FbxGraphObject>,
  childrenOf: ReadonlyMap<bigint, readonly FbxGraphConnection[]>,
  textureIndexById: ReadonlyMap<bigint, number>,
  diagnostics: FbxDiagnostic[],
): {
  readonly baseColorTexture: FbxNormalizedTextureBinding | undefined;
  readonly normalTexture: FbxNormalizedTextureBinding | undefined;
  readonly emissiveTexture: FbxNormalizedTextureBinding | undefined;
} => {
  let baseColorTexture: FbxNormalizedTextureBinding | undefined;
  let normalTexture: FbxNormalizedTextureBinding | undefined;
  let emissiveTexture: FbxNormalizedTextureBinding | undefined;

  for (const conn of childrenOf.get(matObj.id) ?? []) {
    if (conn.kind !== 'OP') {
      continue;
    }

    const texObj = byId.get(conn.childId);
    const texIndex = textureIndexById.get(conn.childId);

    if (texObj?.kind !== 'Texture' || texIndex === undefined) {
      continue;
    }

    const binding = buildTextureBinding(texObj, texIndex);

    if (conn.property === 'DiffuseColor' || conn.property === 'Diffuse' || conn.property === 'BaseColor') {
      baseColorTexture ??= binding;
    } else if (conn.property === 'NormalMap') {
      normalTexture ??= binding;
    } else if (conn.property === 'Bump') {
      if (normalTexture === undefined) {
        normalTexture = binding;
        diagnostics.push(
          Object.freeze({
            code: 'unsupported-material-channel',
            path: `Materials[${matIndex}].Bump`,
            message: `Material "${matObj.name}" binds Bump texture "${texObj.name}"; mapped to normalTexture (verify tangent-space normal map).`,
          }),
        );
      }
    } else if (conn.property === 'EmissiveColor' || conn.property === 'Emissive') {
      emissiveTexture ??= binding;
    } else {
      diagnostics.push(
        Object.freeze({
          code: 'unsupported-material-channel',
          path: `Materials[${matIndex}].${conn.property}`,
          message: `Material "${matObj.name}" texture channel "${conn.property}" ("${texObj.name}") is not directly mapped to native packed PBR slots.`,
        }),
      );
    }
  }

  return { baseColorTexture, normalTexture, emissiveTexture };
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
  readonly transformParamsByModelId: Map<bigint, FbxTransformParams>;
  readonly geomTrsByModelId: Map<bigint, ReturnType<typeof evaluateFbxGeometricTrs>>;
}

const buildModelHierarchy = (
  modelObjects: readonly FbxGraphObject[],
  byId: ReadonlyMap<bigint, FbxGraphObject>,
  connections: readonly FbxGraphConnection[],
  rootConv: ReturnType<typeof computeAxisUnitRootTransform>,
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

  const visitState = new Map<bigint, 1 | 2>();

  const checkDepth = (id: bigint, depth: number): void => {
    if (depth > FBX_LIMITS.maxHierarchyDepth) {
      failFbx('Objects.Model', `node hierarchy depth exceeds limit (${FBX_LIMITS.maxHierarchyDepth}).`, 'limit');
    }

    const state = visitState.get(id);

    if (state === 1) {
      failFbx('Objects.Model', 'FBX Model hierarchy contains a cycle.');
    }

    if (state === 2) {
      return;
    }

    visitState.set(id, 1);
    const parent = modelParentId.get(id);

    if (parent !== undefined && parent !== 0n && byId.has(parent)) {
      checkDepth(parent, depth + 1);
    }

    visitState.set(id, 2);
  };

  for (const modelObj of modelObjects) {
    checkDepth(modelObj.id, 0);
  }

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

    const { trs, geom, inheritType } = readModelTransformParams(modelObj.node);
    transformParamsByModelId.set(modelObj.id, trs);
    const evaluated = evaluateFbxLocalTrs(trs, `Models.${modelObj.name}`);
    geomTrsByModelId.set(modelObj.id, evaluateFbxGeometricTrs(geom));
    warnInheritFallback(modelObj, inheritType, modelParentId, byId, diagnostics);

    const index = mutableNodes.length;
    nodeIndexByModelId.set(modelObj.id, index);
    mutableNodes.push({
      name: modelObj.name,
      parentIndex: -1,
      children: [],
      translation: evaluated.translation,
      rotation: evaluated.rotation,
      scale: evaluated.scale,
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

  return { mutableNodes, rootNodes, modelParentId, nodeIndexByModelId, transformParamsByModelId, geomTrsByModelId };
};

const warnInheritFallback = (
  modelObj: FbxGraphObject,
  inheritType: number,
  modelParentId: ReadonlyMap<bigint, bigint>,
  byId: ReadonlyMap<bigint, FbxGraphObject>,
  diagnostics: FbxDiagnostic[],
): void => {
  if (inheritType === 1) {
    return;
  }

  const parentId = modelParentId.get(modelObj.id);
  const parentObj = parentId !== undefined && parentId !== 0n ? byId.get(parentId) : undefined;
  const parentScale = parentObj === undefined ? ONE_VEC3 : readModelTransformParams(parentObj.node).trs.lclScaling;
  const uniformUnit = Math.abs(parentScale[0] - 1) < 1e-6 && Math.abs(parentScale[1] - 1) < 1e-6 && Math.abs(parentScale[2] - 1) < 1e-6;
  const uniformPositive =
    parentScale[0] > 0 && Math.abs(parentScale[0] - parentScale[1]) < 1e-6 && Math.abs(parentScale[0] - parentScale[2]) < 1e-6;

  if ((inheritType === 0 && !uniformPositive) || (inheritType === 2 && !uniformUnit)) {
    diagnostics.push(
      Object.freeze({
        code: 'transform-fallback',
        path: `Models.${modelObj.name}.InheritType`,
        message: `Node "${modelObj.name}" uses InheritType=${inheritType} under non-uniform parent scale; native Node3D uses RSrs inheritance.`,
      }),
    );
  }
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

  const { textures, textureIndexById } = convertTextures(list, byId, childrenOf, budget, diagnostics);
  const { materials, materialIndexById } = convertMaterials(list, byId, childrenOf, textureIndexById, isBlender, diagnostics);
  const modelObjects = list.filter(obj => obj.kind === 'Model');
  const { mutableNodes, rootNodes, modelParentId, nodeIndexByModelId, transformParamsByModelId, geomTrsByModelId } = buildModelHierarchy(
    modelObjects,
    byId,
    connections,
    rootConv,
    diagnostics,
  );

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
    transformParamsByModelId,
    options.animationSampleRate ?? gs.frameRate,
    budget,
    diagnostics,
    options.signal,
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
