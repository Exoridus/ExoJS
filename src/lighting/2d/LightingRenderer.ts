import type { Color } from '#core/Color';
import type { Light } from '#lighting/2d/lights/Light';
import type { NormalSurface } from '#lighting/2d/normals/NormalSurface';
import type { Rectangle } from '#math/Rectangle';

/**
 * Borrowed world-space edges. Only the first `count * 4` floats are valid,
 * in x1, y1, x2, y2 order. Do not retain, modify or detach the storage.
 */
export interface OccluderView {
  readonly count: number;
  readonly segments: Readonly<Float32Array>;
}

/**
 * Shading for a {@link Lighting} system. The factory creates one renderer per
 * registration. Keep frame passes out of the host until {@link attach}.
 */
export interface LightingRenderer {
  /** Receive the initial ambient term, then each update. All inputs are borrowed for this call. */
  publish(lights: readonly Light[], ambient: Color, occluders: OccluderView, surfaces: readonly NormalSurface[]): void;
  /** Install frame passes and resize listeners. */
  attach(): void;
  /** Remove them, including any installed before a failed attach. */
  detach(): void;
  /** Release resources owned by this renderer. The host and scene members are borrowed. */
  destroy(): void;
  /** Request world-space edges. Defaults to false, which skips collection. */
  readonly castsShadows?: boolean;
  /** Write a world-space collection bound and return true, or use the selected lights' reach. */
  collectRegion?(out: Rectangle, directional?: boolean): boolean;
}
