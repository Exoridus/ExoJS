import { DestroyScope } from '#core/DestroyScope';
import type { RenderBackend } from '#rendering/RenderBackend';
import { RenderTexture } from '#rendering/texture/RenderTexture';
import { ScaleModes, TextureFormat, WrapModes } from '#rendering/types';
import { ShaderFilter } from '#rendering/filters/ShaderFilter';

import fragment from '#vfx/shaders/vfx-distance-field.frag';
import wgsl from '#vfx/shaders/vfx-distance-field.wgsl';

import { isVfxBackendAvailable } from './backendAvailability';
import { GpuField, type GpuFieldBounds } from './GpuField';

/** Construction options for {@link SignedDistanceField}. */
export interface SignedDistanceFieldOptions {
  /** Texels on the x axis, an integer from 1 through 1024. */
  readonly width: number;
  /** Texels on the y axis, an integer from 1 through 1024. */
  readonly height: number;
  /** Domain shared with the masks it is generated from. Defaults to `(0, 0, width, height)`. */
  readonly bounds?: GpuFieldBounds;
}

/** Which mask texels count as solid. */
export interface SignedDistanceFieldMask {
  /** Channel read from the mask, 0 through 3. Default `0`. */
  readonly channel?: 0 | 1 | 2 | 3;
  /** Values above this are inside. Default `0.5`. */
  readonly threshold?: number;
}

const textureOptions = {
  format: TextureFormat.Rgba16F,
  scaleMode: ScaleModes.Nearest,
  wrapMode: WrapModes.ClampToEdge,
  premultiplyAlpha: false,
  generateMipMap: false,
} as const;

/**
 * Signed distances to the boundary of a mask, generated on the GPU by jump flooding.
 *
 * {@link generate} reads any `GpuField` over the same domain, for example an occupancy raster,
 * a sprite or a tilemap drawn into a field, and publishes distances in domain units into
 * {@link field}: negative inside, positive outside, the boundary half a texel from the texel
 * centres it separates. Bind `field` as `GpuParticleFieldBindings.distance` for particle
 * collision. A generation runs `ceil(log2(max(width, height))) + 3` full-field passes and reads
 * nothing back; jump flooding can misplace the nearest seed by about a texel in rare
 * configurations, so collision radii below one texel are not resolved. A mask without solid texels
 * yields a large positive distance everywhere. WebGL2 and WebGPU.
 */
export class SignedDistanceField {
  /** Published distances in domain units (R channel). */
  public readonly field: GpuField;

  private readonly _resources = new DestroyScope();
  private readonly _flood: readonly [RenderTexture, RenderTexture];
  private readonly _jump = new Float32Array(4);
  private readonly _scale = new Float32Array(4);
  private readonly _filter: ShaderFilter;
  private _destroyed = false;

  public constructor(options: SignedDistanceFieldOptions) {
    this.field = this._resources.track(
      new GpuField({
        width: options.width,
        height: options.height,
        ...(options.bounds === undefined ? {} : { bounds: options.bounds }),
        units: 'domain',
        channels: ['distance', 'unused', 'unused', 'unused'],
      }),
    );
    this._flood = [
      this._resources.track(new RenderTexture(options.width, options.height, textureOptions)),
      this._resources.track(new RenderTexture(options.width, options.height, textureOptions)),
    ];
    this._filter = this._resources.track(
      new ShaderFilter({ glsl: { fragment }, wgsl, uniforms: { uJump: this._jump, uScale: this._scale } }),
    );
  }

  /** Owned GPU texture storage, excluding driver alignment and shader caches. */
  public get memoryBytes(): number {
    return this._destroyed ? 0 : this.field.memoryBytes * 2;
  }

  /** Regenerate from the mask's current publication and publish the result. */
  public generate(backend: RenderBackend, mask: GpuField, options: SignedDistanceFieldMask = {}): void {
    if (this._destroyed) {
      throw new Error('SignedDistanceField has been destroyed.');
    }

    const { channel = 0, threshold = 0.5 } = options;
    const a = mask.bounds;
    const b = this.field.bounds;

    if (
      ![0, 1, 2, 3].includes(channel) ||
      !Number.isFinite(threshold) ||
      a.x !== b.x ||
      a.y !== b.y ||
      a.width !== b.width ||
      a.height !== b.height
    ) {
      throw new RangeError('SignedDistanceField masks share its domain; channel is 0..3 and threshold finite.');
    }

    if (!isVfxBackendAvailable(backend)) {
      return;
    }

    this.field.prepare(backend);
    mask.prepare(backend);

    if (!this.field.ready || !mask.ready) {
      return;
    }

    const width = this._flood[0].width;
    const height = this._flood[0].height;
    this._scale.set([b.width / width, b.height / height, width, height]);
    let [read, write] = this._flood;
    this._pass(backend, 0, 0, threshold, channel, mask.texture, read);

    // The halving sequence, then one more unit step that repairs most residual jump-flood errors.
    for (let step = 2 ** (Math.ceil(Math.log2(Math.max(width, height))) - 1); step >= 0.5; step /= 2) {
      this._pass(backend, 1, Math.max(1, step), 0, 0, read, write);
      [read, write] = [write, read];
    }

    this._pass(backend, 2, 0, 0, 0, read, this.field.writeTexture);
    this.field.swap();
  }

  public destroy(): void {
    if (this._destroyed) {
      return;
    }

    this._destroyed = true;
    this._resources.destroy();
  }

  private _pass(
    backend: RenderBackend,
    mode: number,
    step: number,
    threshold: number,
    channel: number,
    input: RenderTexture,
    output: RenderTexture,
  ): void {
    this._jump.set([mode, step, threshold, channel]);
    this._filter.apply(backend, input, output);
  }
}
