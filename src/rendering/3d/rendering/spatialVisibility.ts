import type { Frustum } from '#math/Frustum';
import type { WebGpuBackend } from '#rendering/webgpu/WebGpuBackend';

import type { InstancedMesh3D } from '#rendering/3d/InstancedMesh3D';
import type { SpatialOcclusion } from './SpatialOcclusion';

import type { PreparedLayer, SpatialFrameMetrics } from './spatialRendering';

/** Optional native visibility implementation. The renderer owns each created executor. */
export interface SpatialVisibilityProvider {
  supports(device: GPUDevice, source: InstancedMesh3D): boolean;
  create(backend: WebGpuBackend, metrics: SpatialFrameMetrics): SpatialVisibilityExecutor;
}

/** Four aligned order regions and matching 20-byte indexed indirect commands. */
export interface SpatialVisibilitySelection {
  readonly order: GPUBuffer;
  readonly indirect: GPUBuffer;
  readonly stride: number;
}

/** An executor borrows the backend and instance records and owns its visibility resources. */
export interface SpatialVisibilityExecutor {
  /** Number of populations currently holding GPU visibility buffers. */
  readonly activeLayerCount?: number;
  beginFrame(main: Frustum, shadow: Frustum, occlusion?: SpatialOcclusion | null): void;
  prepare(prepared: PreparedLayer, instance: GPUBuffer, renderShadow: boolean): SpatialVisibilitySelection;
  dispatch(): void;
  disposeLayer(source: InstancedMesh3D): void;
  destroy(): void;
}
