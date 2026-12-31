import type { SpatialVisibilityProvider } from '#rendering/3d/rendering/spatialVisibility';
import { WebGpuSpatialVisibility } from '#rendering/3d/rendering/WebGpuSpatialVisibility';

/**
 * Opt-in GPU frustum compaction and native indexed indirect execution on the
 * existing WebGPU device. Pass to SpatialRenderer or SpatialView as gpuVisibility.
 * WebGL2 and unsupported populations retain CPU visibility; no readback is required.
 */
export const gpuSpatialVisibility: SpatialVisibilityProvider = {
  supports: WebGpuSpatialVisibility.supports,
  create: (backend, metrics) => new WebGpuSpatialVisibility(backend, metrics),
};
