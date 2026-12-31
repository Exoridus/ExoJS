import type { Color } from '#core/Color';
import type { Rectangle } from '#math/Rectangle';

import type { LightingDebugView, LightingQuality } from '#lighting/2d/Lighting';
import type { Light } from '#lighting/2d/lights/Light';
import type { NormalSurface } from '#lighting/2d/normals/NormalSurface';
import type { OccluderField } from '#lighting/2d/occluders/OccluderField';

/**
 * What every renderer behind {@link Lighting} implements.
 *
 * Internal until all three renderers run through it unchanged: a contract with
 * one implementation describes that implementation rather than the job. The
 * three differ enough - `forward` has no G-buffer at all - that they shape it
 * honestly between them.
 *
 * Users who want a renderer of their own do not need this: `app.framePasses`
 * hands a pass the finished frame and lets it write the canvas, with no
 * agreement with this package at all.
 */
export interface LightingBackend {
  /** Which renderer this is. */
  readonly quality: LightingQuality;

  /** Lights the last {@link publish} actually wrote. */
  readonly activeLightCount: number;

  /** Normal surfaces the last {@link publish} actually wrote. */
  readonly activeSurfaceCount: number;

  /**
   * Whether this renderer turns the occluder field into shadows. A renderer
   * that does not lets the system skip collecting one at all, so registering
   * occluder sources costs nothing where they cannot be seen.
   */
  readonly castsShadows: boolean;

  /**
   * Whether this renderer reads registered normal surfaces. A renderer that
   * takes its normals from a material instead ignores them.
   */
  readonly readsSurfaces: boolean;

  /**
   * Whether this renderer rasterises occluders rather than turning them into
   * geometry, which is what decides whether a source may hand a drawable over
   * whole. See `OccluderSink.addDrawable`.
   */
  readonly rasterisesOccluders: boolean;

  /**
   * Whether light accumulates with headroom above `1.0`. See
   * {@link Lighting.hdr}.
   */
  readonly hdr: boolean;

  /**
   * Show an intermediate instead of the shaded frame, or `null` to shade
   * normally. A renderer that has no such intermediate ignores it.
   */
  debug: LightingDebugView;

  /**
   * Scale applied to the shaded output. See {@link Lighting.debugExposure}.
   * A renderer that composites nothing ignores it.
   */
  debugExposure: number;

  /**
   * Take this frame's lights, ambient term and occluder field. Called once by
   * the owning system at construction and once per frame from its update
   * phase, in both cases before anything draws.
   *
   * The four are the system's, not this renderer's: the arrays and the field
   * are rewritten between frames, so a renderer must not mutate them or treat
   * them as state of its own. A renderer that casts no shadows ignores the
   * field, and one that takes its normals from a material ignores the
   * surfaces.
   */
  publish(lights: readonly Light[], ambient: Color, occluders: OccluderField, surfaces: readonly NormalSurface[]): void;

  /**
   * Write the world region this renderer needs occluders for into `out` and
   * answer `true`, or answer `false` to be given the region the lights' own
   * reach spans.
   *
   * A renderer whose shadows end at each light's radius is served by that
   * reach. One that transports light through a field is not: light arrives
   * well past any light's nominal radius, so a wall outside every radius still
   * casts, and a region bounded by the radii drops it from the frame as soon
   * as a lamp moves away from it.
   *
   * `directional` also requests the field margin for sun casters. A CPU
   * filler extends this region by the local lights' reach; a raster filler
   * uses only the returned field.
   */
  collectRegion(out: Rectangle, directional?: boolean): boolean;

  /**
   * Take this renderer's place in the host's frame: install whatever passes it
   * runs in the frame slot and start following the host's surface. A renderer
   * that runs no pass has nothing to install. Idempotent.
   *
   * Construction never does this on its own, so a renderer can be built for a
   * scene that is not on screen yet without touching the frame another scene
   * is drawing.
   */
  attach(): void;

  /**
   * Leave the host's frame again, keeping every resource for a later
   * {@link attach}. Idempotent.
   */
  detach(): void;

  /** Leave the host's frame if still in it, and release GPU resources. The lights are not owned. */
  destroy(): void;
}
