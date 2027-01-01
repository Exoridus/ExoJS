/**
 * Optional Node-safe FBX 7.4 typed-import analyzer, parser, normalized converter,
 * and ExoPack cooking foundation. Imports no browser runtime, renderer, or
 * animation scheduler.
 * @module
 */
import type { AssetImportFormat } from '#assets/formats/contract';

import { findRootNode, propertyAsString, splitFbxObjectName } from './fbxAst';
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
export {
  cookFbx,
  createFbxAssetProcessor,
  decodeCookedFbx,
  encodeCookedFbx,
  type FbxAssetProcessorContract,
  type FbxCookResult,
  type FbxCookStatistics,
} from './fbxCooked';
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
export { COOKED_FBX_MAGIC, detectFbxFormat, type FbxInputKind, isCookedFbx, parseFbxDocument, parseFbxStructure } from './fbxParser';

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
      const animationNames: string[] = [];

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
          } else if (child.name === 'AnimationStack') {
            animationNames.push(name);
          }
        }
      }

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
