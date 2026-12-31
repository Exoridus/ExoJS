import { DestroyScope } from '#core/DestroyScope';
import type { RenderBackend } from '#rendering/RenderBackend';
import type { Filter } from '#rendering/filters/Filter';
import type { RenderingContext } from '#rendering/RenderingContext';
import { RenderPass } from '#rendering/RenderPass';
import { RenderTexture } from '#rendering/texture/RenderTexture';
import { ScaleModes, TextureFormat } from '#rendering/types';
import { ShaderFilter } from '#rendering/filters/ShaderFilter';
import { Sprite } from '#rendering/sprite/Sprite';

import fragment from '#vfx/shaders/vfx-fluid-display.frag';
import wgsl from '#vfx/shaders/vfx-fluid-display.wgsl';

import { isVfxBackendAvailable } from './backendAvailability';
import type { FluidField } from './FluidField';
import { createGrainShader } from './grainNoise';

export const fluidDisplayShader = /* @__PURE__ */ createGrainShader(fragment, wgsl);

/** Presentation modes; diagnostic colors never alter the simulated fields. */
export type FluidDisplayMode = 'smoke' | 'fire' | 'fog' | 'density' | 'temperature' | 'velocity';

/** Appearance and independent presentation resolution for {@link FluidRenderer}. */
export interface FluidRendererOptions {
  /** Appearance preset. Default `smoke`. */
  readonly mode?: FluidDisplayMode;
  /** Presentation texels per domain unit, clamped to 2048 texels per axis. Default `0.5`. */
  readonly resolution?: number;
  /** Optical depth multiplier in `[0, 100]`. Default `1.8`. */
  readonly opacity?: number;
  /** Emission multiplier for the fire profile in `[0, 64]`. Default `3`. */
  readonly exposure?: number;
  /** Small-scale shading variation in `[0, 1]`; never changes transport. Default `0.3`. */
  readonly detail?: number;
  /** Linear-light smoke color. Default `[0.28, 0.33, 0.4]`. */
  readonly color?: readonly [red: number, green: number, blue: number];
  /** Direction toward an approximate light, in domain coordinates. Default `[-0.6, -0.8]`. */
  readonly lightDirection?: readonly [x: number, y: number];
}

const modes: Record<FluidDisplayMode, number> = { smoke: 0, fire: 1, fog: 2, density: 3, temperature: 4, velocity: 5 };

/**
 * Presents a GPU fluid as a native, linear-light sprite. The simulation remains
 * a borrowed resource and may be shared by several renderers or cameras.
 *
 * Add the field to a scene's systems for updates, then call this pass before
 * foreground objects from `Scene.draw`. Pending simulation steps are consumed
 * only once; another camera sees the same field state. The display is a 2D
 * optical-depth and directional-light approximation, not volumetric ray tracing.
 */
export class FluidRenderer extends RenderPass {
  public mode: FluidDisplayMode;
  public opacity: number;
  public exposure: number;
  public detail: number;
  /** Presentation phase in seconds, finite within +/-1e9; does not advance transport. */
  public time = 0;
  private readonly _resources = new DestroyScope();
  private readonly _fluid: FluidField;
  private readonly _target: RenderTexture;
  private readonly _sprite: Sprite;
  private readonly _filter: ShaderFilter;
  private readonly _style = new Float32Array(4);
  private readonly _domain = new Float32Array(4);
  private readonly _color = new Float32Array(4);
  private readonly _light = new Float32Array(4);
  private readonly _clock = new Float32Array(4);
  private readonly _resolution: number;
  private _destroyed = false;

  public constructor(fluid: FluidField, options: FluidRendererOptions = {}) {
    super();
    this._fluid = fluid;
    this.mode = options.mode ?? 'smoke';
    this.opacity = options.opacity ?? 1.8;
    this.exposure = options.exposure ?? 3;
    this.detail = options.detail ?? 0.3;
    this._resolution = options.resolution ?? 0.5;

    if (!Number.isFinite(this._resolution) || this._resolution <= 0 || this._resolution > 4) {
      throw new RangeError('FluidRenderer resolution must be finite and in (0, 4].');
    }

    const color: readonly number[] = options.color ?? [0.28, 0.33, 0.4];
    const light: readonly number[] = options.lightDirection ?? [-0.6, -0.8];

    if (color.length !== 3 || !finiteComponentsInRange(color, 0, 64)) {
      throw new RangeError('FluidRenderer color channels must be finite and in [0, 64].');
    }

    if (light.length !== 2 || !finiteComponentsInRange(light, -10000, 10000)) {
      throw new RangeError('FluidRenderer light direction must contain two finite components in [-10000, 10000].');
    }

    this._color.set([...color, 1]);
    this._light.set(light);
    this._light[2] = 0.28;
    this._light[3] = 1.1;
    this._target = this._resources.track(new RenderTexture(1, 1, { format: TextureFormat.Rgba16F, scaleMode: ScaleModes.Linear }));
    this._sprite = this._resources.track(new Sprite(this._target));
    this._filter = this._resources.track(
      new ShaderFilter({
        shader: fluidDisplayShader,
        uniforms: {
          uStyle: this._style,
          uDomain: this._domain,
          uColor: this._color,
          uLight: this._light,
          uClock: this._clock,
          uDye: fluid.dye.texture,
          uVelocity: fluid.velocity.texture,
        },
      }),
    );
  }

  /** Borrowed simulation. Destroying the renderer leaves this resource alive. */
  public get fluid(): FluidField {
    return this._fluid;
  }

  /** Current linear-PMA presentation texture, borrowed until resize or destruction. */
  public get texture(): RenderTexture {
    this._assertLive();

    return this._target;
  }

  /** Logical presentation color bytes; borrowed fields and filter intermediates are separate. */
  public get memoryBytes(): number {
    return this._destroyed ? 0 : this._target.width * this._target.height * 8;
  }

  /** Borrowed native filters, applied after field colorization, for example HDR bloom. */
  public get filters(): readonly Filter[] {
    return this._sprite.filters;
  }

  public set filters(filters: readonly Filter[]) {
    this._assertLive();
    this._sprite.filters = filters;
  }

  /** Colorize the current fields and draw their domain through the current camera. */
  public override execute(context: RenderingContext): void {
    this._assertLive();

    if (!isVfxBackendAvailable(context.backend)) {
      return;
    }

    this._fluid.execute(context.backend);
    this.render(context);
  }

  /**
   * Present fields already advanced by an earlier pass. Use this when another
   * consumer, such as temperature refraction, must run between simulation and display.
   */
  public render(context: RenderingContext): void {
    this._assertLive();

    if (!isVfxBackendAvailable(context.backend)) {
      return;
    }

    this.prepareTexture(context.backend);
    context.render(this._sprite);
  }

  /**
   * Colorize fields already advanced by a simulation pass without drawing a 2D
   * sprite. The returned linear-PMA texture is borrowed and can be sampled by
   * native spatial materials without copying or reading it back. This method
   * does not advance transport or apply the presentation sprite's filters.
   * An unavailable backend leaves the previous texture unchanged.
   */
  public prepareTexture(backend: RenderBackend): RenderTexture {
    this._assertLive();

    if (!isVfxBackendAvailable(backend)) {
      return this._target;
    }

    this._fluid.scalars.prepare(backend);
    this._fluid.dye.prepare(backend);
    this._fluid.velocity.prepare(backend);

    if (!Object.hasOwn(modes, this.mode)) {
      throw new RangeError(`Unknown fluid display mode: ${String(this.mode)}.`);
    }

    if (
      !Number.isFinite(this.opacity) ||
      !Number.isFinite(this.exposure) ||
      !Number.isFinite(this.detail) ||
      !Number.isFinite(this.time) ||
      Math.abs(this.time) > 1e9 ||
      this.opacity < 0 ||
      this.opacity > 100 ||
      this.exposure < 0 ||
      this.exposure > 64
    ) {
      throw new RangeError(
        'FluidRenderer appearance needs finite values, opacity in [0, 100], exposure in [0, 64] and time within +/-1e9.',
      );
    }

    const bounds = this._fluid.bounds;
    const width = Math.max(1, Math.min(2048, Math.ceil(bounds.width * this._resolution)));
    const height = Math.max(1, Math.min(2048, Math.ceil(bounds.height * this._resolution)));

    if (this._target.width !== width || this._target.height !== height) {
      this._target.setSize(width, height);
      this._sprite.resetTextureFrame();
    }

    this._style[0] = modes[this.mode];
    this._style[1] = this.opacity;
    this._style[2] = this.exposure;
    this._style[3] = Math.max(0, Math.min(1, this.detail));
    this._domain[0] = bounds.x;
    this._domain[1] = bounds.y;
    this._domain[2] = bounds.width;
    this._domain[3] = bounds.height;
    this._clock[0] = ((this.time % 65536) + 65536) % 65536;
    this._filter.setUniform('uDye', this._fluid.dye.texture);
    this._filter.setUniform('uVelocity', this._fluid.velocity.texture);
    this._filter.apply(backend, this._fluid.scalars.texture, this._target);
    this._sprite.setPosition(bounds.x, bounds.y).setScale(bounds.width / width, bounds.height / height);

    return this._target;
  }

  /** Releases presentation resources; safe to call more than once. */
  public override destroy(): void {
    if (this._destroyed) {
      return;
    }

    this._destroyed = true;

    try {
      this._resources.destroy();
    } finally {
      super.destroy();
    }
  }

  private _assertLive(): void {
    if (this._destroyed) {
      throw new Error('FluidRenderer has been destroyed.');
    }
  }
}

const finiteComponentsInRange = (values: readonly number[], minimum: number, maximum: number): boolean => {
  for (const value of values) {
    if (!Number.isFinite(value) || value < minimum || value > maximum) {
      return false;
    }
  }

  return true;
};
