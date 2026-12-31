import { DestroyScope } from '#core/DestroyScope';
import type { Filter } from '#rendering/filters/Filter';
import type { RenderingContext } from '#rendering/RenderingContext';
import { RenderPass } from '#rendering/RenderPass';
import { RenderTexture } from '#rendering/texture/RenderTexture';
import { ScaleModes, TextureFormat } from '#rendering/types';
import { ShaderFilter } from '#rendering/filters/ShaderFilter';
import { Sprite } from '#rendering/sprite/Sprite';

import fragment from '#vfx/shaders/vfx-density-surface.frag';
import wgsl from '#vfx/shaders/vfx-density-surface.wgsl';

import { isVfxBackendAvailable } from './backendAvailability';
import type { GpuField } from './GpuField';

/** Native isosurface presentation options for {@link DensitySurface}. */
export interface DensitySurfaceOptions {
  /** R-channel isovalue in (0, 1000]. Default `1`. */
  readonly threshold?: number;
  /** Texture samples per domain unit, in (0, 4], capped to 2048 per axis. Default `1`. */
  readonly resolution?: number;
  /** Surface opacity in [0, 1]. Default `1`. */
  readonly opacity?: number;
  /** Linear-light RGB tint, copied. Default green. */
  readonly color?: readonly [number, number, number];
  /** Self emission in [0, 64]. This does not illuminate other objects. Default `0`. */
  readonly emission?: number;
}

/**
 * Extracts an antialiased 2D implicit surface from a borrowed centered density field.
 *
 * Uses the live R channel directly, including fields produced on the GPU. It does not duplicate
 * the field or run its producer. Execute the producer first, then this pass at the desired painter
 * boundary. Field domain and backend orientation remain authoritative. Multiple surfaces/cameras
 * can borrow one field. Destroying the pass releases only its own presentation target and filter.
 *
 * The glossy profile is an artistic material response, not a second Lighting system. Smoke and fog
 * should use continuous density/transmission presentation rather than an isosurface threshold.
 */
export class DensitySurface extends RenderPass {
  public threshold: number;
  public opacity: number;
  public emission: number;
  public readonly field: GpuField;

  private readonly _resources = new DestroyScope();
  private readonly _target: RenderTexture;
  private readonly _sprite: Sprite;
  private readonly _filter: ShaderFilter;
  private readonly _settings = new Float32Array(4);
  private readonly _color = new Float32Array(4);
  private readonly _resolution: number;
  private _destroyed = false;

  public constructor(field: GpuField, options: DensitySurfaceOptions = {}) {
    super();

    if (field.layout !== 'center' || field.units !== 'scalar') {
      throw new TypeError('DensitySurface requires a centered scalar field.');
    }

    const color: readonly number[] = options.color ?? [0.08, 0.7, 0.25];
    this._resolution = options.resolution ?? 1;

    if (
      !Number.isFinite(this._resolution) ||
      this._resolution <= 0 ||
      this._resolution > 4 ||
      color.length !== 3 ||
      !color.every(value => Number.isFinite(value) && value >= 0 && value <= 64)
    ) {
      throw new RangeError('DensitySurface requires a resolution in (0, 4] and finite RGB channels in [0, 64].');
    }

    this.field = field;
    this.threshold = options.threshold ?? 1;
    this.opacity = options.opacity ?? 1;
    this.emission = options.emission ?? 0;
    this._validate();
    this._color.set([...color, 1]);
    this._target = this._resources.track(new RenderTexture(1, 1, { format: TextureFormat.Rgba16F, scaleMode: ScaleModes.Linear }));
    this._sprite = this._resources.track(new Sprite(this._target));
    this._filter = this._resources.track(
      new ShaderFilter({
        glsl: { fragment },
        wgsl,
        uniforms: { uSettings: this._settings, uColor: this._color },
      }),
    );
  }

  /** Current owned presentation texture, borrowed by callers. */
  public get texture(): RenderTexture {
    return this._target;
  }

  public get memoryBytes(): number {
    return this._destroyed ? 0 : this._target.width * this._target.height * 8;
  }

  /** Ordinary native filters, borrowed rather than destroyed with this pass. */
  public get filters(): readonly Filter[] {
    return this._sprite.filters;
  }

  public set filters(filters: readonly Filter[]) {
    this._assertLive();
    this._sprite.filters = filters;
  }

  public override execute(context: RenderingContext): void {
    this._assertLive();

    if (!isVfxBackendAvailable(context.backend)) {
      return;
    }

    this._validate();
    this.field.prepare(context.backend);

    if (!this.field.ready) {
      return;
    }

    const bounds = this.field.bounds;
    const width = Math.max(1, Math.min(2048, Math.ceil(bounds.width * this._resolution)));
    const height = Math.max(1, Math.min(2048, Math.ceil(bounds.height * this._resolution)));

    if (this._target.width !== width || this._target.height !== height) {
      this._target.setSize(width, height);
      this._sprite.resetTextureFrame();
    }

    this._settings[0] = this.threshold;
    this._settings[1] = this.opacity;
    this._settings[2] = this.emission;
    this._settings[3] = 0;
    this._filter.apply(context.backend, this.field.texture, this._target);
    this._sprite.setPosition(bounds.x, bounds.y).setScale(bounds.width / width, bounds.height / height);
    context.render(this._sprite);
  }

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

  private _validate(): void {
    if (
      !Number.isFinite(this.threshold) ||
      this.threshold <= 0 ||
      this.threshold > 1000 ||
      !Number.isFinite(this.opacity) ||
      this.opacity < 0 ||
      this.opacity > 1 ||
      !Number.isFinite(this.emission) ||
      this.emission < 0 ||
      this.emission > 64
    ) {
      throw new RangeError('Invalid DensitySurface threshold, opacity or emission.');
    }
  }

  private _assertLive(): void {
    if (this._destroyed) {
      throw new Error('DensitySurface has been destroyed.');
    }
  }
}
