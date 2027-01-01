import type { Box3 } from '#math/Box3';
import { type SpatialDrawContext, SpatialRenderNode3D } from '#rendering/3d/SpatialRenderNode3D';
import { observeNativeBackendLifetime } from '#rendering/observeNativeBackendLifetime';
import type { WebGl2Backend } from '#rendering/webgl2/WebGl2Backend';
import type { WebGpuBackend } from '#rendering/webgpu/WebGpuBackend';
import { readSpatialNumber } from '#vfx/3d/spatialSampling';

import { distortionBoundsRadius3D, validateDistortionNumber3D, wrapDistortionPhase3D } from './distortionMath3D';
import { DistortionRenderer3D } from './DistortionRenderer3D';

/** Chooses the displacement pattern for a heat source, expanding shockwave or lens. */
export type DistortionMode3D = 'heat' | 'shockwave' | 'lens';

const distortionModes = new Set(['heat', 'shockwave', 'lens']);

/** Sets the reach, strength and falloff of a distortion source. Adjust phase to animate the chosen pattern. */
export interface DistortionSourceOptions3D {
  /** Local footprint radius. Parent transforms affect its projected extent. */
  radius?: number;
  /** Maximum displacement in output pixels; negative values reverse the displacement. */
  strength?: number;
  mode?: DistortionMode3D;
  opacity?: number;
  /** Optional intersection fade distance in camera-space world units. */
  softDistance?: number;
  /** Wrapped radians; update(seconds) advances one cycle per second. */
  phase?: number;
}

/**
 * Native depth-aware heat haze, shockwaves and lens distortion.
 *
 * The camera-facing footprint samples the Spatial view's shared scene color and
 * depth while drawing into its separate weighted transparency target. It owns no
 * capture and performs no readback. Both the original pixel and all four displaced
 * color-filter taps exclude opaque foreground geometry.
 *
 * This is a plane-depth screen-space approximation. Overlapping sources and other
 * weighted transparent surfaces share weighted composition, without recursively
 * refracting each other. A view with sampleable depth and weighted transparency is
 * required; unavailable capabilities are reported by SpatialRenderer.
 */
export class DistortionSource3D extends SpatialRenderNode3D {
  public readonly transparency = 'weighted' as const;
  private _radius = 1;
  private _strength = 8;
  private _mode: DistortionMode3D = 'heat';
  private _opacity = 1;
  private _softDistance = 0;
  private _phase = 0;
  private _backend: WebGl2Backend | WebGpuBackend | null = null;
  private _renderer: DistortionRenderer3D | null = null;
  private _releaseBackend: (() => void) | null = null;

  public constructor(options: DistortionSourceOptions3D = {}) {
    super();
    this.radius = options.radius ?? 1;
    this.strength = options.strength ?? 8;
    this.mode = options.mode ?? 'heat';
    this.opacity = options.opacity ?? 1;
    this.softDistance = options.softDistance ?? 0;
    this.phase = options.phase ?? 0;
  }

  public get radius(): number {
    return this._radius;
  }

  public set radius(value: number) {
    this._radius = validateDistortionNumber3D(value, 0, 1e20, 'radius');
    this.markChanged();
  }

  public get strength(): number {
    return this._strength;
  }

  public set strength(value: number) {
    this._strength = validateDistortionNumber3D(value, -4096, 4096, 'strength');
    this.markChanged();
  }

  public get mode(): DistortionMode3D {
    return this._mode;
  }

  public set mode(value: DistortionMode3D) {
    if (!distortionModes.has(value)) {
      throw new TypeError('Spatial distortion mode must be heat, shockwave or lens.');
    }

    this._mode = value;
    this.markChanged();
  }

  public get opacity(): number {
    return this._opacity;
  }

  public set opacity(value: number) {
    this._opacity = validateDistortionNumber3D(value, 0, 1, 'opacity');
    this.markChanged();
  }

  public get softDistance(): number {
    return this._softDistance;
  }

  public set softDistance(value: number) {
    this._softDistance = validateDistortionNumber3D(value, 0, 1e20, 'soft distance');
    this.markChanged();
  }

  public get phase(): number {
    return this._phase;
  }

  public set phase(value: number) {
    this._phase = wrapDistortionPhase3D(value);
    this.markChanged();
  }

  public update(seconds: number): void {
    this._assertSourceAlive();
    validateDistortionNumber3D(seconds, 0, Number.MAX_VALUE, 'elapsed seconds');
    this.phase = this._phase + (seconds % 1) * Math.PI * 2;
  }

  public override prepareSpatial(backend: WebGl2Backend | WebGpuBackend): void {
    this._assertSourceAlive();

    if (backend._isDestroyed) {
      throw new Error('Cannot prepare spatial distortion on a destroyed native backend.');
    }

    if (this._backend !== null && this._backend !== backend) {
      throw new Error('A spatial distortion source belongs to one native backend.');
    }

    if (this._backend === null) {
      this._backend = backend;

      const lose = (): void => {
        this._renderer?.destroy();
        this._renderer = null;
        this.markChanged();
      };

      this._releaseBackend = observeNativeBackendLifetime(backend, lose, () => {
        this._backend = this._releaseBackend = null;
        lose();
      });
    }

    this._renderer ??= new DistortionRenderer3D(backend, this);
  }

  public override drawSpatial(context: SpatialDrawContext): void {
    this._assertSourceAlive();

    if (!context.weighted || context.sceneDepth === null || context.sceneColor === null) {
      throw new Error('Spatial distortion requires the native weighted pass with shared scene color and sampleable depth.');
    }

    if (context.sceneColor === context.target) {
      throw new Error('Spatial distortion must sample scene color while writing a distinct target.');
    }

    if (this._backend !== context.backend || this._renderer === null) {
      throw new Error('Prepare the spatial distortion source before drawing with its native backend.');
    }

    if (this._radius > 0 && this._strength !== 0 && this._opacity > 0) {
      this._renderer.draw(context, context.sceneColor, context.sceneDepth);
    }
  }

  public override getWorldBounds(out: Box3): Box3 {
    const world = this.getWorldMatrix();
    const radius = distortionBoundsRadius3D(world, this._radius);
    const m = world.elements;
    const x = readSpatialNumber(m, 12);
    const y = readSpatialNumber(m, 13);
    const z = readSpatialNumber(m, 14);
    out.min.set(x - radius, y - radius, z - radius);
    out.max.set(x + radius, y + radius, z + radius);

    return out;
  }

  public override destroy(): void {
    if (this.destroyed) {
      return;
    }

    try {
      super.destroy();
    } finally {
      this._releaseBackend?.();
      this._backend = this._releaseBackend = null;
      this._renderer?.destroy();
      this._renderer = null;
    }
  }

  private _assertSourceAlive(): void {
    if (this.destroyed) {
      throw new Error('The spatial distortion source has been destroyed.');
    }
  }
}
