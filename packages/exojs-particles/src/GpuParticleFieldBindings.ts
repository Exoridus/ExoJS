import type { RenderTexture } from '@codexo/exojs';
import type { RenderBackend } from '@codexo/exojs/renderer-sdk';

/** A borrowed numeric field. Its live texture getter is resolved after preparation on every particle step. */
export interface GpuParticleFieldSource {
  readonly texture: RenderTexture;
  readonly bounds: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
  readonly layout: 'center' | 'staggered';
  readonly units: 'scalar' | 'domain' | 'domain-per-second';
  readonly orientation: number;
  readonly destroyed: boolean;
  prepare(backend: RenderBackend): void;
}

/**
 * Device-local sampling in the particle population's simulation coordinates. All field resources remain borrowed.
 * This strategy uploads absolute Float32 origins: domain endpoints must remain finite and distinguishable,
 * and extents must be normal positive Float32 values (at least 2**-126) for shader division.
 * Rebase a narrow domain and its particle coordinates before sampling at very large world translations.
 * Camera-relative consumers of the same generic field may have a different precision contract.
 */
export interface GpuParticleFieldBindings {
  /** Centered RG velocity or fluid face layout: R at right face, G at bottom face. */
  readonly velocity?: GpuParticleFieldSource;
  /** Relaxation toward the field velocity in inverse seconds. Defaults to 1. */
  readonly velocityInfluence?: number;
  /** Centered R density and G temperature. */
  readonly scalars?: GpuParticleFieldSource;
  /** Declared f32 channels receiving the current samples. */
  readonly densityAttribute?: string;
  readonly temperatureAttribute?: string;
  /**
   * Centered occupancy: R above 0.5 is solid, for example a tilemap or obstacle raster. A particle
   * whose step ends inside a solid cell returns to its previous position on each blocked axis, that
   * velocity component reflects with {@link collisionRestitution}, and `collision` event rules fire.
   * Collision is per step and per cell: a particle fast enough to cross a whole cell in one step can
   * tunnel through it.
   */
  readonly collision?: GpuParticleFieldSource;
  /** Kept fraction of the reflected velocity component, in [0, 1]. Defaults to 0.5. */
  readonly collisionRestitution?: number;
  /**
   * Centered emission weights in [0, 1] (R), for `emitGpu` commands with `fromShape`. The field can
   * be redrawn every frame, for example a sprite, text or mask rendered into a `GpuField`, so
   * emission follows animated content without a readback. Each particle tries up to 32 random
   * positions and keeps one with probability equal to its weight; a particle that finds none expires
   * unseen and is counted in `uncoveredShapeSamples`.
   */
  readonly shape?: GpuParticleFieldSource;
}
