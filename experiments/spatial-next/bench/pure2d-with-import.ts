/**
 * Pure-2D consumer that imports the optional spatial module without instantiating it,
 * proving zero runtime/counter/memory side effects when unused.
 */

import * as _unusedSpatialCamera from '../core/Camera3D';
import * as _unusedSpatialLayer from '../core/InstancedLayer3D';
import * as _unusedSpatialRenderer from '../core/SpatialRenderer';
import { runPure2dBenchmark } from './pure2d';

// Retain a dead reference check so bundlers measure actual retained import footprint when opted in.
const _keepRef = (): number =>
  (_unusedSpatialCamera.Camera3D.length + _unusedSpatialLayer.InstancedLayer3D.length + _unusedSpatialRenderer.SpatialRenderer.length) | 0;

(
  window as unknown as {
    __RUN_PURE_2D_WITH_IMPORT__: (backend: 'webgl2' | 'webgpu') => ReturnType<typeof runPure2dBenchmark>;
    __KEEP_REF__: typeof _keepRef;
  }
).__RUN_PURE_2D_WITH_IMPORT__ = backend => runPure2dBenchmark('unused-spatial-import', backend);
(window as unknown as { __KEEP_REF__: typeof _keepRef }).__KEEP_REF__ = _keepRef;
