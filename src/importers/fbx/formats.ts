/**
 * Optional Node-safe FBX 7.4 typed-import analyzer, parser, normalized converter,
 * and ExoPack cooking foundation. Imports no browser runtime, renderer, or
 * animation scheduler.
 * @module
 */
import type { AssetImportFormat } from '#assets/formats/contract';

import { type FbxDocument, type FbxNode, findChild, findRootNode, propertyAsBigInt, propertyAsString, splitFbxObjectName } from './fbxAst';
import { inspectFbxExternalTextures } from './fbxConverter';
import { fbxFormat } from './fbxFormat';
import { parseFbxStructure } from './fbxParser';

export type {
  FbxArrayType,
  FbxCompressedArrayRef,
  FbxDocument,
  FbxHeaderProfile,
  FbxNode,
  FbxParseOptions,
  FbxProperty70,
  FbxPropertyValue,
  FbxScalarType,
  FbxTypedArray,
} from './fbxAst';
export { convertFbxDocument, inspectFbxExternalTextures, sanitizeFbxRelativePath } from './fbxConverter';
export { createFbxAssetProcessor, type FbxAssetProcessorContract } from './fbxCooked';
export { fbxFormat } from './fbxFormat';
export { FBX_KTIME_PER_SECOND, ktimeToSeconds } from './fbxMath';
export type {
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
  FbxNormalizedTextureBinding,
} from './fbxNormalized';
export { detectFbxFormat, type FbxInputKind, parseFbxDocument, parseFbxStructure } from './fbxParser';

const uniqueSorted = (names: readonly string[]): string[] => {
  const counts = new Map<string, number>();

  for (const name of names) {
    if (name !== '') {
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
  }

  return [...counts]
    .filter(([, count]) => count === 1)
    .map(([name]) => name)
    .sort();
};

const hasNonEmptyCurveKeys = (curveNode: ReturnType<typeof findChild>): boolean => {
  if (curveNode === undefined) {
    return false;
  }

  const keyTimeProp = findChild(curveNode, 'KeyTime')?.properties[0];

  if (keyTimeProp === undefined) {
    return false;
  }

  if (keyTimeProp.kind === 'compressed-array') {
    return keyTimeProp.length > 0;
  }

  return keyTimeProp.kind === 'array' && keyTimeProp.value.length > 0;
};

const TRS_PROPERTIES = new Set(['Lcl Translation', 'Lcl Rotation', 'Lcl Scaling']);
const AXIS_SUFFIXES = new Set(['x', 'y', 'z', '|x', '|y', '|z']);

const isAxisProperty = (prop: string): boolean => {
  const lower = prop.toLowerCase();

  return AXIS_SUFFIXES.has(lower) || AXIS_SUFFIXES.has(lower.slice(-2));
};

interface AnimationObjectIndex {
  readonly modelIds: Set<bigint>;
  readonly layerIds: Set<bigint>;
  readonly curveNodeIds: Set<bigint>;
  readonly nonEmptyCurveIds: Set<bigint>;
  readonly stacks: Array<{ readonly id: bigint; readonly name: string }>;
}

const indexAnimationObjects = (objects: NonNullable<ReturnType<typeof findRootNode>>): AnimationObjectIndex => {
  const modelIds = new Set<bigint>();
  const layerIds = new Set<bigint>();
  const curveNodeIds = new Set<bigint>();
  const nonEmptyCurveIds = new Set<bigint>();
  const stacks: Array<{ readonly id: bigint; readonly name: string }> = [];

  for (const child of objects.children) {
    const id = propertyAsBigInt(child.properties[0]);

    if (id === undefined) {
      continue;
    }

    if (child.name === 'Model') {
      modelIds.add(id);
    } else if (child.name === 'AnimationLayer') {
      layerIds.add(id);
    } else if (child.name === 'AnimationCurveNode') {
      curveNodeIds.add(id);
    } else if (child.name === 'AnimationCurve' && hasNonEmptyCurveKeys(child)) {
      nonEmptyCurveIds.add(id);
    } else if (child.name === 'AnimationStack') {
      const rawName = propertyAsString(child.properties[1]) ?? '';
      stacks.push({ id, name: splitFbxObjectName(rawName, 'AnimationStack').name });
    }
  }

  return { modelIds, layerIds, curveNodeIds, nonEmptyCurveIds, stacks };
};

interface AnimationConnectionIndex {
  readonly stackFirstLayer: Map<bigint, bigint>;
  readonly layerCurveNodes: Map<bigint, bigint[]>;
  readonly curveNodeTargetsModel: Set<bigint>;
  readonly curveNodeHasAxisCurve: Set<bigint>;
}

const recordAnimationConnection = (conn: FbxNode, idx: ReturnType<typeof indexAnimationObjects>, out: AnimationConnectionIndex): void => {
  if (conn.name !== 'C' || conn.properties.length < 3) {
    return;
  }

  const kind = propertyAsString(conn.properties[0]);
  const childId = propertyAsBigInt(conn.properties[1]);
  const parentId = propertyAsBigInt(conn.properties[2]);

  if (childId === undefined || parentId === undefined) {
    return;
  }

  if (kind === 'OO') {
    if (idx.layerIds.has(childId) && !out.stackFirstLayer.has(parentId)) {
      out.stackFirstLayer.set(parentId, childId);
    } else if (idx.curveNodeIds.has(childId) && idx.layerIds.has(parentId)) {
      const list = out.layerCurveNodes.get(parentId) ?? [];
      list.push(childId);
      out.layerCurveNodes.set(parentId, list);
    }

    return;
  }

  if (kind !== 'OP') {
    return;
  }

  const prop = propertyAsString(conn.properties[3]) ?? '';

  if (idx.curveNodeIds.has(childId) && idx.modelIds.has(parentId) && TRS_PROPERTIES.has(prop)) {
    out.curveNodeTargetsModel.add(childId);
  } else if (idx.nonEmptyCurveIds.has(childId) && idx.curveNodeIds.has(parentId) && isAxisProperty(prop)) {
    out.curveNodeHasAxisCurve.add(parentId);
  }
};

const collectActiveAnimationNames = (document: FbxDocument): string[] => {
  const objects = findRootNode(document, 'Objects');
  const connections = findRootNode(document, 'Connections');

  if (objects === undefined || connections === undefined) {
    return [];
  }

  const idx = indexAnimationObjects(objects);
  const links: AnimationConnectionIndex = {
    stackFirstLayer: new Map<bigint, bigint>(),
    layerCurveNodes: new Map<bigint, bigint[]>(),
    curveNodeTargetsModel: new Set<bigint>(),
    curveNodeHasAxisCurve: new Set<bigint>(),
  };

  for (const conn of connections.children) {
    recordAnimationConnection(conn, idx, links);
  }

  return idx.stacks
    .filter(stack => {
      const firstLayer = links.stackFirstLayer.get(stack.id);

      return (
        firstLayer !== undefined &&
        (links.layerCurveNodes.get(firstLayer) ?? []).some(cn => links.curveNodeTargetsModel.has(cn) && links.curveNodeHasAxisCurve.has(cn))
      );
    })
    .map(stack => stack.name);
};

/** FBX 7.4 typed-import descriptor narrowing model and instance helpers to unambiguous authored names. */
export const fbxImport: AssetImportFormat = {
  ...fbxFormat,
  runtime: { module: '@codexo/exojs/fbx', name: 'FbxAssetType' },
  resource: {
    imports: [{ module: '@codexo/exojs/fbx', name: 'FbxModel' }],
    type: schema => `FbxModel<${schema}>`,
  },
  analyze(context) {
    try {
      const document = parseFbxStructure(context.bytes());
      const objects = findRootNode(document, 'Objects');
      const nodeNames: string[] = [];
      const meshNames: string[] = [];
      const materialNames: string[] = [];

      if (objects !== undefined) {
        for (const child of objects.children) {
          const rawName = propertyAsString(child.properties[1]) ?? '';
          const { name } = splitFbxObjectName(rawName, child.name);

          if (child.name === 'Model') {
            nodeNames.push(name);
          } else if (child.name === 'Geometry') {
            meshNames.push(name);
          } else if (child.name === 'Material') {
            materialNames.push(name);
          }
        }
      }

      const animationNames = collectActiveAnimationNames(document);

      // Register external relative textures as tracked build dependencies when present.
      for (const relativeTexture of inspectFbxExternalTextures(document)) {
        const resolved = context.resolve(relativeTexture);

        if (context.exists(resolved)) {
          context.bytes(resolved);
        }
      }

      return {
        schema: {
          members: [
            { name: 'nodes', type: { literals: uniqueSorted(nodeNames) } },
            { name: 'meshes', type: { literals: uniqueSorted(meshNames) } },
            { name: 'materials', type: { literals: uniqueSorted(materialNames) } },
            { name: 'animations', type: { literals: uniqueSorted(animationNames) } },
          ],
        },
      };
    } catch (error) {
      return context.fail(error instanceof Error ? error.message : 'Invalid FBX 7.4 metadata.');
    }
  },
};
