import { RadianceBackend } from '#lighting/2d/backends/RadianceBackend';

import type { DensityMedium } from './DensityMedium';
import type { FieldEmission } from './FieldEmission';
import { frameBackendOptions, type FrameLightingOptions } from './frameLighting';
import { Lighting, NativeLighting } from './Lighting';
import { isLightingHost, type LightingHost } from './LightingHost';

/** Construction options for {@link RadianceLighting}. */
export interface RadianceLightingOptions extends FrameLightingOptions {
  /**
   * Light-field texels between the finest cascade's probes. Lower is sharper
   * and costs a probe grid four times as large per halving. Defaults to `2`.
   *
   * This is tuning rather than scene description: it changes how finely the
   * same scene is sampled, never what is in it.
   */
  readonly probeSpacing?: number;
  /**
   * Levels in the cascade chain. Defaults to as many as the view's own diagonal
   * needs, which is what keeps the far end of a scene from going dark on a
   * large surface.
   */
  readonly cascades?: number;
  /**
   * The finest cascade's ray length, in probe spacings. Each level covers four
   * times what the level below it did, so this sets where the chain starts.
   * Defaults to `1`.
   */
  readonly interval?: number;
  /**
   * How much of the light that lands on a surface it gives off again, in
   * `0..1`. A lit wall then tints what stands beside it with its own colour,
   * one frame later - the light field of the previous frame is what says how
   * lit it was. `0` switches the bounce off. Defaults to `0.5`.
   *
   * Above one the feedback runs away; the value is clamped below it.
   */
  readonly bounce?: number;
  /**
   * A borrowed field that emits into the radiance cascades, so its light
   * propagates and is blocked by occluders like any source. Every cascade walk
   * that crosses the field's domain gathers `color * intensity` times the
   * field's thresholded value integrated along its unblocked part, divided by
   * `radius`. `radius` therefore normalizes brightness rather than bounding reach.
   *
   * A walk takes at most `samples * 4` texel reads, and no more samples than the
   * field has texels along it. A texel below the top level walks to each of its
   * four coarser probes, so it pays up to `samples * 16` reads per level. The
   * walk from a receiver to its probes gathers no field emission: an emitter
   * smaller than the probe spacing reaches receivers at probe resolution through
   * the probes' own rays, which a wall on that walk still blocks. Fixed for the
   * system's lifetime.
   */
  readonly fieldEmission?: FieldEmission;
  /**
   * A borrowed participating medium. Every cascade walk, receiver gather and
   * bounce is attenuated by Beer-Lambert transmittance through the field, and
   * lit receivers inside it glow by the medium's `scattering`; see
   * {@link DensityMedium}. Occluders still end a walk. Fixed for the system's
   * lifetime.
   */
  readonly densityMedium?: DensityMedium;
}

/**
 * Lighting as radiance that propagates, filled by a chain of cascades traced
 * over this frame's geometry.
 *
 * ```ts
 * // In Scene.init():
 * const lighting = this.systems.add(new RadianceLighting({ probeSpacing: 2, interval: 1, bounce: 0.5 }));
 *
 * lighting.occludeFrom(new PhysicsOccluder(world));
 * ```
 *
 * Light propagates from what emits rather than falling off inside each light's
 * radius, so a lamp fills the room it stands in, a wall between two rooms
 * leaves the second one dark, a source with a size casts a penumbra that widens
 * with distance, and a lit surface gives part of that light off again in its
 * own colour (see {@link RadianceLightingOptions.bounce}). A `SpotLight` emits
 * across its cone and a `DirectionalLight` is the sky every unblocked ray ends in.
 *
 * It does NOT make a scene look the way {@link LightmapLighting} makes it look,
 * and it is the only renderer whose cost is per probe rather than per light.
 * Registered normal surfaces are shaded against: the gather weights the
 * finest cascade's four directions by what each surface takes of them (see
 * {@link Lighting.normalsFrom}). Without a registered surface the gather is the
 * unweighted mean and nothing about the frame changes. With bounce enabled,
 * a separate unweighted gather supplies the feedback history while the normal
 * gather shades the display; this requires an extra target and reconstruction
 * only when both bounce and normal surfaces are active.
 *
 * Built from options alone, it takes its application and scene from the
 * registry it is added to (see {@link Lighting}); given a host as the first
 * argument, it is built against that host at once, and the scene the system
 * belongs to goes in {@link LightingOptions.scene}. Float render targets are
 * required too - a field of radiance has no ceiling to clamp at - and a device
 * without them is refused at construction rather than shaded differently under
 * the same name.
 */
export class RadianceLighting extends Lighting {
  public constructor(options?: RadianceLightingOptions);
  public constructor(host: LightingHost, options?: RadianceLightingOptions);
  public constructor(hostOrOptions?: LightingHost | RadianceLightingOptions, maybeOptions?: RadianceLightingOptions) {
    const host = isLightingHost(hostOrOptions) ? hostOrOptions : null;
    const options = (host === null ? (hostOrOptions as RadianceLightingOptions | undefined) : maybeOptions) ?? {};
    const settings = frameBackendOptions(options, 1);
    const create = (target: LightingHost): RadianceBackend =>
      new RadianceBackend({
        // The cascades SAMPLE the light field rather than painting into it, so
        // it is rasterised at full density by default: a coarse field
        // quantises the scene rather than the light, and a source that moves
        // by less than a texel makes the whole picture jump. Measured on a
        // moving lamp, a quarter-probe step changed the light arriving at a
        // fixed point by 25 percent at half resolution and by 2 percent at full.
        ...settings(target),
        field: {
          probeSpacing: Math.max(1, Math.round(options.probeSpacing ?? 2)),
          cascades: options.cascades ?? null,
          interval: Math.max(0.25, options.interval ?? 1),
          bounce: Math.min(0.95, Math.max(0, options.bounce ?? 0.5)),
          emission: options.fieldEmission,
          medium: options.densityMedium,
        },
      });

    super(new NativeLighting(host === null ? create : create(host)), options);
  }
}
