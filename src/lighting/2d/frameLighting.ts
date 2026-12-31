import type { Filter } from '#rendering/filters/Filter';

import type { FrameLightingBackendOptions } from '#lighting/2d/backends/FrameLightingBackend';
import type { LightingOptions } from './Lighting';
import type { LightingHost } from './LightingHost';

/** What {@link LightmapLighting} and {@link RadianceLighting} both take. */
export interface FrameLightingOptions extends LightingOptions {
  /**
   * Texels per logical unit of the light target. Light is low-frequency, so
   * half resolution is hard to tell apart and costs a quarter of the fill.
   *
   * Defaults to `0.5` under {@link LightmapLighting} and to `1` under
   * {@link RadianceLighting}, which SAMPLES the field instead of painting into
   * it: the occluder mask a ray reads is rasterised at this density, so a
   * coarse field quantises the scene rather than the light and a source moving
   * by less than a texel makes the whole picture jump. Must be finite and above
   * 0; anything else throws at construction.
   */
  readonly lightResolution?: number;
  /**
   * How far beyond the camera's view the occluder mask and the geometry a ray
   * walks reach, as a fraction of the view's size on each side. It is what lets
   * a wall or a lamp just outside the picture still shadow or light what is in
   * it, so neither pops in at the edge as the camera moves; the probes
   * themselves still cover only the view. Defaults to `0.25`, and costs that
   * much more mask fill and collected geometry. Directional lightmap shadows
   * use this margin for upstream casters with either shadow filler.
   */
  readonly fieldMargin?: number;
  /**
   * Angular bins for local lights, or linear strips for directional lights.
   * With local CPU shadows, silhouettes, faces and corners
   * keep their exact place within a bin, so edges sit where the geometry puts
   * them, move smoothly with it, and a hard edge is drawn to the pixel at any
   * resolution. The cost of building and uploading the rows is linear in the
   * bins and the light count. Defaults to `256`, clamped to 8..4096. A
   * non-finite value throws.
   *
   * It bounds how wide a penumbra can get. The shadow filter reads every bin
   * under its widest kernel and caps that kernel at ten bins either side -
   * three percent of a turn at the default, and proportionally less as the
   * resolution rises. Local CPU rows use 32 bytes per bin for exact faces and
   * partial coverage; directional CPU rows use 4 bytes per strip. GPU-filled
   * rows use one 8-byte texel per bin or strip and sample the occluder mask at
   * the field's texel density.
   */
  readonly shadowResolution?: number;
  /**
   * Filters applied to the shaded frame, in order. A bloom belongs here rather
   * than on a node: it reads the light the system produced, including the parts
   * no single node drew.
   *
   * They run as one pass in the host's frame slot, reading the composite, which
   * is where the light the system accumulated is still above `1.0` (see
   * {@link Lighting.hdr}).
   *
   * Caller-owned, and fixed for the system's lifetime - the filters' own
   * parameters stay live, which is what an animated effect actually needs.
   */
  readonly post?: readonly Filter[];
}

const maxShadowResolution = 4096;

/**
 * The backend options a frame-composing renderer is built from, validated now
 * and bound to a host later - at construction, or when a system built from
 * options alone is added to a registry. @internal
 */
export const frameBackendOptions = (
  options: FrameLightingOptions,
  resolution: number,
): ((host: LightingHost) => FrameLightingBackendOptions) => {
  const lightResolution = options.lightResolution ?? resolution;
  const shadowResolution = options.shadowResolution ?? 256;

  if (!Number.isFinite(lightResolution) || lightResolution <= 0) {
    throw new RangeError(`lightResolution must be a finite number above 0, got ${lightResolution}.`);
  }

  if (!Number.isFinite(shadowResolution)) {
    throw new RangeError(`shadowResolution must be a finite number, got ${shadowResolution}.`);
  }

  const settings = {
    post: options.post ?? [],
    resolution: lightResolution,
    shadowResolution: Math.min(maxShadowResolution, Math.max(8, Math.round(shadowResolution))),
    fieldMargin: Math.min(1, Math.max(0, options.fieldMargin ?? 0.25)),
  };

  return host => ({ app: host, ...settings });
};
