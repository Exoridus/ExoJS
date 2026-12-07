import type { AnyMaterial } from '#rendering/material/Material';
import type { AnyMeshMaterial } from '#rendering/material/MeshMaterial';

import { analyticGraphicsBatchMaterial, retainAnalyticGraphicsMaterial } from './analyticGraphicsFill';
import { analyticGraphicsStrokeBatchMaterial, retainAnalyticGraphicsStrokeMaterial } from './analyticGraphicsStroke';
import { gpuGraphicsStrokeBatchMaterial, retainGpuGraphicsStrokeMaterial } from './gpuGraphicsStroke';

/** Resolve only native Graphics materials admitted by automatic packing. @internal */
export const nativeGraphicsBatchMaterial = (material: AnyMaterial): AnyMeshMaterial | null =>
  analyticGraphicsBatchMaterial(material) ?? analyticGraphicsStrokeBatchMaterial(material) ?? gpuGraphicsStrokeBatchMaterial(material);

/** Renderer resources keep shared materials alive until encoded work retires. @internal */
export const retainNativeGraphicsMaterial = (material: AnyMaterial): (() => void) | null =>
  retainAnalyticGraphicsMaterial(material) ?? retainAnalyticGraphicsStrokeMaterial(material) ?? retainGpuGraphicsStrokeMaterial(material);
