import { findChild, propertyAsNumber, propertyAsString, readProperties70, readPropNumber, readPropString, readPropVec3 } from './fbxAst';
import { failFbx, FBX_LIMITS, type FbxDecodeBudget, type FbxDiagnostic } from './fbxLimits';
import { computeFbxUvTransform, ONE_VEC3, ZERO_VEC3 } from './fbxMath';
import type { FbxNormalizedMaterial, FbxNormalizedTexture, FbxNormalizedTextureBinding } from './fbxNormalized';
import type { FbxGraphConnection, FbxGraphObject } from './fbxSkinConvert';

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

const decodeSegmentSafe = (segment: string): string | undefined => {
  let current = segment;

  for (let pass = 0; pass < 3; pass++) {
    if (!current.includes('%')) {
      return current;
    }

    try {
      const decoded = decodeURIComponent(current);

      if (decoded === current) {
        return current;
      }

      current = decoded;
    } catch {
      return undefined;
    }
  }

  return current.includes('%') ? undefined : current;
};

/** Normalize an external FBX relative texture path, rejecting absolute host paths or parent escapes (raw or percent-encoded). */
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

    const decoded = decodeSegmentSafe(segment);

    if (
      decoded === undefined ||
      decoded === '' ||
      decoded === '.' ||
      decoded === '..' ||
      /[/\\:?#\p{Cc}]/u.test(decoded) ||
      /[\p{Cc}?#]/u.test(segment)
    ) {
      return undefined;
    }

    parts.push(segment);
  }

  return parts.length === 0 ? undefined : parts.join('/');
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
  diagnostics: FbxDiagnostic[],
): { readonly embeddedBytes?: Uint8Array | undefined; readonly mimeType?: string | undefined; readonly hasEmbeddedContent: boolean } => {
  const contentProp = videoObj === undefined ? undefined : findChild(videoObj.node, 'Content')?.properties[0];

  if (contentProp?.kind !== 'raw' || contentProp.value.byteLength === 0) {
    return { hasEmbeddedContent: false };
  }

  if (contentProp.value.byteLength > FBX_LIMITS.maxImageBytes) {
    return failFbx(`Textures[${texIndex}]`, 'embedded texture exceeds maximum image byte limit.', 'limit');
  }

  const mimeType = detectImageMime(contentProp.value, fallbackPath);

  if (mimeType === undefined) {
    diagnostics.push(
      Object.freeze({
        code: 'unsupported-image-format',
        path: `Textures[${texIndex}]`,
        message: `Embedded texture "${fallbackPath || texIndex}" is not PNG, JPEG, or WebP; skipped.`,
      }),
    );

    return { hasEmbeddedContent: true };
  }

  budget.add(contentProp.value.byteLength, `Textures[${texIndex}]`);

  return {
    embeddedBytes: contentProp.value,
    mimeType,
    hasEmbeddedContent: true,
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
  const { embeddedBytes, mimeType, hasEmbeddedContent } = extractEmbeddedTexture(videoObj, texIndex, fallbackPath, budget, diagnostics);
  const relativePath = hasEmbeddedContent ? undefined : sanitizeFbxRelativePath(relRaw);

  if (!hasEmbeddedContent && relativePath === undefined && fallbackPath !== '') {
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

export const convertFbxTextures = (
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

const resolveUvCoordIndex = (
  uvSet: string,
  uvSetNames: readonly string[] | undefined,
  path: string,
  diagnostics: FbxDiagnostic[],
): 0 | 1 => {
  if (uvSet === '' || uvSetNames === undefined || uvSetNames.length === 0) {
    return 0;
  }

  const found = uvSetNames.indexOf(uvSet);

  if (found === 0) {
    return 0;
  }

  if (found === 1) {
    return 1;
  }

  if (found >= 2) {
    diagnostics.push(
      Object.freeze({
        code: 'unsupported-feature',
        path,
        message: `Texture references UVSet "${uvSet}" at layer index ${found}; native PBR supports UV0 and UV1 only.`,
      }),
    );
  }

  return 0;
};

const buildTextureBinding = (
  texObj: FbxGraphObject,
  texIndex: number,
  uvSetNames: readonly string[] | undefined,
  path: string,
  diagnostics: FbxDiagnostic[],
): FbxNormalizedTextureBinding => {
  const props = readProperties70(texObj.node);
  const translation = readPropVec3(props, 'Translation', ZERO_VEC3);
  const scaling = readPropVec3(props, 'Scaling', ONE_VEC3);
  const rotation = readPropVec3(props, 'Rotation', ZERO_VEC3);
  const rotationPivot = readPropVec3(props, 'TextureRotationPivot', readPropVec3(props, 'RotationPivot', ZERO_VEC3));
  const scalingPivot = readPropVec3(props, 'TextureScalingPivot', readPropVec3(props, 'ScalingPivot', ZERO_VEC3));
  const uvSet = readPropString(props, 'UVSet', '');
  const uvTransform = computeFbxUvTransform(translation, rotation, scaling, rotationPivot, scalingPivot);

  if (uvTransform.sheared) {
    diagnostics.push(
      Object.freeze({
        code: 'transform-fallback',
        path,
        message: `Texture "${texObj.name}" combines rotation with non-uniform UV scaling; PbrTextureBinding approximates without UV shear.`,
      }),
    );
  }

  return {
    textureIndex: texIndex,
    texCoord: resolveUvCoordIndex(uvSet, uvSetNames, path, diagnostics),
    offset: uvTransform.offset,
    rotation: uvTransform.rotation,
    scale: uvTransform.scale,
  };
};

const collectGeometryUvSetNames = (list: readonly FbxGraphObject[]): Map<bigint, readonly string[]> => {
  const map = new Map<bigint, readonly string[]>();

  for (const obj of list) {
    if (obj.kind === 'Geometry' && (obj.subType === 'Mesh' || obj.subType === '')) {
      const uvNodes = obj.node.children
        .filter(c => c.name === 'LayerElementUV')
        .sort((a, b) => (propertyAsNumber(a.properties[0]) ?? 0) - (propertyAsNumber(b.properties[0]) ?? 0));
      map.set(
        obj.id,
        uvNodes.map(n => propertyAsString(findChild(n, 'Name')?.properties[0]) ?? ''),
      );
    }
  }

  return map;
};

const collectMaterialUvSetNames = (
  list: readonly FbxGraphObject[],
  byId: ReadonlyMap<bigint, FbxGraphObject>,
  childrenOf: ReadonlyMap<bigint, readonly FbxGraphConnection[]>,
): Map<bigint, readonly string[]> => {
  const uvNamesByGeomId = collectGeometryUvSetNames(list);
  const uvNamesByMatId = new Map<bigint, readonly string[]>();

  for (const obj of list) {
    if (obj.kind !== 'Model') {
      continue;
    }

    let geomId: bigint | undefined;
    const matIds: bigint[] = [];

    for (const conn of childrenOf.get(obj.id) ?? []) {
      if (conn.kind !== 'OO') {
        continue;
      }

      const child = byId.get(conn.childId);

      if (child?.kind === 'Geometry' && (child.subType === 'Mesh' || child.subType === '')) {
        geomId ??= child.id;
      } else if (child?.kind === 'Material') {
        matIds.push(child.id);
      }
    }

    const uvNames = geomId === undefined ? undefined : uvNamesByGeomId.get(geomId);

    if (uvNames === undefined || uvNames.length === 0) {
      continue;
    }

    for (const matId of matIds) {
      if (!uvNamesByMatId.has(matId)) {
        uvNamesByMatId.set(matId, uvNames);
      }
    }
  }

  return uvNamesByMatId;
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

const resolveMaterialTextureSlots = (
  matObj: FbxGraphObject,
  matIndex: number,
  uvSetNames: readonly string[] | undefined,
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

    const binding = buildTextureBinding(texObj, texIndex, uvSetNames, `Materials[${matIndex}].${conn.property}`, diagnostics);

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

export const convertFbxMaterials = (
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
  const uvNamesByMatId = collectMaterialUvSetNames(list, byId, childrenOf);

  for (const matObj of materialObjects) {
    const matIndex = materials.length;
    materialIndexById.set(matObj.id, matIndex);
    const props = readProperties70(matObj.node);
    const diffuseColor = readPropVec3(
      props,
      'BaseColor',
      readPropVec3(props, 'DiffuseColor', readPropVec3(props, 'Diffuse', [0.8, 0.8, 0.8])),
    );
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
    const slots = resolveMaterialTextureSlots(
      matObj,
      matIndex,
      uvNamesByMatId.get(matObj.id),
      byId,
      childrenOf,
      textureIndexById,
      diagnostics,
    );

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
