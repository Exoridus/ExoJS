import { DestroyScope } from '#core/DestroyScope';
import type { RenderBackend } from '#rendering/RenderBackend';
import { DataTexture } from '#rendering/texture/DataTexture';
import type { Filter } from '#rendering/filters/Filter';
import type { RenderingContext } from '#rendering/RenderingContext';
import { RenderPass } from '#rendering/RenderPass';
import { RenderTexture } from '#rendering/texture/RenderTexture';
import { ScaleModes, TextureFormat } from '#rendering/types';
import { ShaderFilter } from '#rendering/filters/ShaderFilter';
import { Sprite } from '#rendering/sprite/Sprite';

import fragment from '#vfx/shaders/vfx-optical-glow.frag';
import wgsl from '#vfx/shaders/vfx-optical-glow.wgsl';

import { isVfxBackendAvailable } from './backendAvailability';
import { createGrainShader } from './grainNoise';

export const opticalGlowShader = /* @__PURE__ */ createGrainShader(fragment, wgsl);

/** Analytic surface profiles sharing one procedural radial rendering path. */
export type OpticalGlowMode = 'accretion' | 'portal' | 'shield';

/** Construction options for {@link OpticalGlow}. */
export interface OpticalGlowOptions {
  readonly x?: number;
  readonly y?: number;
  /** Characteristic radius, in world units. Default `150`. */
  readonly radius?: number;
  readonly mode?: OpticalGlowMode;
  /** Linear HDR emission multiplier. Default `2`. */
  readonly intensity?: number;
  /** Relative ring width. Default `0.1`. */
  readonly thickness?: number;
  /** Presentation texels per world unit. Default `0.75`, bounded to 1024 per axis. */
  readonly resolution?: number;
  /** Linear-light emission tint. Default white for accretion, `[0.2, 0.65, 1]` otherwise. */
  readonly color?: readonly [red: number, green: number, blue: number];
}

const modes: Record<OpticalGlowMode, number> = { accretion: 0, portal: 1, shield: 2 };

/**
 * An asset-free radial emissive surface, composed after a distortion boundary.
 * The accretion profile is physically inspired; it is not an optical solver.
 * Refraction remains the responsibility of a shared {@link DistortionField}.
 *
 * Eight bounded impact records animate local rings without allocating render
 * targets or creating a class per effect. Texture and filters are borrowed by
 * their consumers; the pass owns only its own procedural resources.
 * Output emission is capped at 16000 per channel to remain finite in RGBA16F.
 * Emissive RGB may be nonzero at zero alpha. Composite over scene color before
 * output tone mapping; an isolated transparent, tone-mapped export cannot
 * preserve that additive light through ordinary alpha compositing.
 */
export class OpticalGlow extends RenderPass {
  public x: number;
  public y: number;
  public radius: number;
  public intensity: number;
  public thickness: number;
  /** Animation time in seconds, finite within +/-1e9. Seeking before an impact discards it. */
  public time = 0;
  public mode: OpticalGlowMode;
  private readonly _resources = new DestroyScope();
  private readonly _resolution: number;
  private readonly _source = this._resources.track(new RenderTexture(1, 1));
  private readonly _target = this._resources.track(
    new RenderTexture(1, 1, { format: TextureFormat.Rgba16F, scaleMode: ScaleModes.Linear }),
  );
  private readonly _sprite = this._resources.track(new Sprite(this._target));
  private readonly _impacts = this._resources.track(new DataTexture({ width: 8, height: 1, format: TextureFormat.Rgba32F }));
  private readonly _impactTimes = new Float64Array(8).fill(Infinity);
  private readonly _shape = new Float32Array(4);
  private readonly _color = new Float32Array(4);
  private readonly _filter: ShaderFilter;
  private _cursor = 0;
  private _destroyed = false;
  private _backend: RenderBackend | null = null;

  public constructor(options: OpticalGlowOptions = {}) {
    super();
    this.x = options.x ?? 0;
    this.y = options.y ?? 0;
    this.radius = options.radius ?? 150;
    this.intensity = options.intensity ?? 2;
    this.thickness = options.thickness ?? 0.1;
    this.mode = options.mode ?? 'portal';
    this._resolution = options.resolution ?? 0.75;

    if (!Number.isFinite(this._resolution) || this._resolution <= 0 || this._resolution > 4) {
      throw new RangeError('OpticalGlow resolution must be finite and in (0, 4].');
    }

    const color: readonly number[] = options.color ?? (this.mode === 'accretion' ? [1, 1, 1] : [0.2, 0.65, 1]);

    if (color.length !== 3) {
      throw new RangeError('OpticalGlow color channels must be finite and in [0, 64].');
    }

    for (const value of color) {
      if (!Number.isFinite(value) || value < 0 || value > 64) {
        throw new RangeError('OpticalGlow color channels must be finite and in [0, 64].');
      }
    }

    this._color.set([...color, 1]);

    for (let i = 0; i < 8; i++) {
      this._impacts.buffer[i * 4 + 2] = 2;
    }

    this._filter = this._resources.track(
      new ShaderFilter({
        shader: opticalGlowShader,
        uniforms: { uShape: this._shape, uColor: this._color, uImpacts: this._impacts },
      }),
    );
  }

  /** Borrowed native filters, applied to this emissive surface after generation. */
  public get filters(): readonly Filter[] {
    return this._sprite.filters;
  }

  public set filters(filters: readonly Filter[]) {
    this._assertLive();
    this._sprite.filters = filters;
  }

  /** Logical private color and impact-table bytes; borrowed filter intermediates are separate. */
  public get memoryBytes(): number {
    return this._destroyed
      ? 0
      : this._target.width * this._target.height * 8 + 4 + this._impacts.buffer.byteLength * 2 + this._impactTimes.byteLength;
  }

  /** Add a reaction ring within eight radii of the center on each axis. Oldest impacts are replaced after eight records. */
  public impact(x: number, y: number, strength = 1): this {
    this._assertLive();

    if (
      !Number.isFinite(x) ||
      !Number.isFinite(y) ||
      !Number.isFinite(strength) ||
      strength < 0 ||
      !Number.isFinite(this.time) ||
      Math.abs(this.time) > 1e9 ||
      !Number.isFinite(this.x) ||
      !Number.isFinite(this.y) ||
      !Number.isFinite(this.radius) ||
      this.radius <= 0 ||
      this.radius > 4096
    ) {
      throw new RangeError('OpticalGlow impact needs finite coordinates and time, nonnegative strength and a valid radius.');
    }

    const localX = (x - this.x) / this.radius;
    const localY = (y - this.y) / this.radius;

    if (Math.abs(localX) > 8 || Math.abs(localY) > 8) {
      throw new RangeError('OpticalGlow impacts must lie within eight radii of the center.');
    }

    const offset = this._cursor * 4;
    this._impacts.buffer[offset] = localX;
    this._impacts.buffer[offset + 1] = localY;
    this._impacts.buffer[offset + 2] = 0;
    this._impacts.buffer[offset + 3] = Math.min(strength, 8);
    this._impactTimes[this._cursor] = this.time;
    this._impacts.commitRect(this._cursor, 0, 1, 1);
    this._cursor = (this._cursor + 1) % 8;

    return this;
  }

  public override execute(context: RenderingContext): void {
    this._assertLive();

    if (!isVfxBackendAvailable(context.backend)) {
      return;
    }

    this._validateAppearance();

    if (this._backend !== null && this._backend !== context.backend) {
      throw new Error('OpticalGlow resources cannot be shared across rendering backends.');
    }

    this._backend = context.backend;

    const extent = this.radius * 4;
    const size = Math.max(1, Math.min(1024, Math.ceil(extent * this._resolution)));

    if (this._target.width !== size) {
      this._target.setSize(size, size);
      this._sprite.resetTextureFrame();
    }

    this._shape[0] = modes[this.mode];
    this._shape[1] = ((this.time % 65536) + 65536) % 65536;
    this._shape[2] = this.intensity;
    this._shape[3] = this.thickness;
    this._updateImpactAges();
    this._filter.apply(context.backend, this._source, this._target);
    this._sprite.setPosition(this.x - extent / 2, this.y - extent / 2).setScale(extent / size);
    context.render(this._sprite);
  }

  public override destroy(): void {
    if (this._destroyed) {
      return;
    }

    this._destroyed = true;
    this._backend = null;

    try {
      this._resources.destroy();
    } finally {
      super.destroy();
    }
  }

  private _validateAppearance(): void {
    if (
      !Number.isFinite(this.radius) ||
      this.radius <= 0 ||
      this.radius > 4096 ||
      !Number.isFinite(this.x) ||
      !Number.isFinite(this.y) ||
      Math.abs(this.x) > 1e12 ||
      Math.abs(this.y) > 1e12 ||
      !Number.isFinite(this.time) ||
      Math.abs(this.time) > 1e9 ||
      !Number.isFinite(this.intensity) ||
      this.intensity < 0 ||
      this.intensity > 64 ||
      !Number.isFinite(this.thickness) ||
      this.thickness < 0.005 ||
      this.thickness > 0.5 ||
      !Object.hasOwn(modes, this.mode)
    ) {
      throw new RangeError('Invalid OpticalGlow position, time, radius, profile, intensity or thickness.');
    }
  }

  private _updateImpactAges(): void {
    let dirty = false;

    for (let index = 0; index < 8; index++) {
      const offset = index * 4;

      if (this._impacts.buffer[offset + 3] === 0) {
        continue;
      }

      const age = this.time - (this._impactTimes[index] ?? Infinity);

      if (age < 0 || age >= 1.8) {
        this._impacts.buffer[offset + 3] = 0;
        dirty = true;
      } else if (this._impacts.buffer[offset + 2] !== Math.fround(age)) {
        this._impacts.buffer[offset + 2] = age;
        dirty = true;
      }
    }

    if (dirty) {
      this._impacts.commitRect(0, 0, 8, 1);
    }
  }

  private _assertLive(): void {
    if (this._destroyed) {
      throw new Error('OpticalGlow has been destroyed.');
    }
  }
}
