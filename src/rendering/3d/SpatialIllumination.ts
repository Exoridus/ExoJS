import type { WebGl2Backend } from '#rendering/webgl2/WebGl2Backend';
import type { WebGpuBackend } from '#rendering/webgpu/WebGpuBackend';
import type { MultiRenderTarget } from '#rendering/MultiRenderTarget';
import type { RenderTexture } from '#rendering/texture/RenderTexture';

import type { SpatialEnvironment } from '#lighting/3d/SpatialEnvironment';
import type { SpatialShader } from './SpatialShader';
import type { SpatialRenderView } from './spatialTypes';

/** A lighting-owned capture, executed with the existing opaque selection and shadow resources. */
export interface SpatialIlluminationCapture {
  /** Lighting-owned single-sample color attachments and depth, matching the destination's pixel extent. */
  readonly target: MultiRenderTarget;
  /**
   * Uses the native scene, instance, texture and shadow bindings. GL uses main;
   * WGSL uses vertexMain and surfaceFragmentMain. Vertex deformation, alpha
   * rejection and surface orientation must agree with the ordinary opaque pass.
   */
  readonly shader: SpatialShader;
  /** Resolve the matching surface capture variant for a material shader. */
  shaderFor?(shader: SpatialShader): SpatialShader;
  /** Runs after opaque capture and before transparent rendering. Must preserve the destination depth. */
  compose(backend: WebGl2Backend | WebGpuBackend, view: SpatialRenderView, destination: RenderTexture): void;
}

/** @internal Resolve the same shading and vertex contract for both native backends. */
export const spatialCaptureShader = (capture: SpatialIlluminationCapture, material: SpatialShader | null): SpatialShader => {
  if (material === null) {
    return capture.shader;
  }

  if (capture.shaderFor === undefined) {
    throw new TypeError('Spatial illumination requires a compatible material surface contract.');
  }

  return capture.shaderFor(material);
};

/** Optional, caller-owned illumination. Ordinary views allocate no capture or illumination resources. */
export interface SpatialIllumination {
  /** Changes whenever authored settings require an on-demand view to render again. */
  readonly version: number;
  /**
   * Return null to keep the direct-lighting path. The returned resources remain
   * owned by this effect. Calls for separate views execute sequentially; no
   * scene preparation, material ownership or shadow ownership is transferred.
   * `clear` is the effective color/depth clear after applying a render override.
   */
  prepare(
    backend: WebGl2Backend | WebGpuBackend,
    view: SpatialRenderView,
    destination: RenderTexture,
    environment: SpatialEnvironment,
    clear?: SpatialRenderView['clear'],
  ): SpatialIlluminationCapture | null;
}
