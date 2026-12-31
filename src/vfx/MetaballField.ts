import { DestroyScope } from '#core/DestroyScope';
import type { RenderBackend } from '#rendering/RenderBackend';
import { DataTexture } from '#rendering/texture/DataTexture';
import { ShaderFilter } from '#rendering/filters/ShaderFilter';
import { TextureFormat } from '#rendering/types';

import fragment from '#vfx/shaders/vfx-metaball-field.frag';
import wgsl from '#vfx/shaders/vfx-metaball-field.wgsl';

import { isVfxBackendAvailable } from './backendAvailability';
import { GpuField, type GpuFieldBounds } from './GpuField';

/** A copied analytic density source in the field's world-space domain. */
export interface Metaball {
  readonly x: number;
  readonly y: number;
  /** Radius of the isolated unit-weight isosurface at threshold one. */
  readonly radius: number;
  /** Nonnegative density weight. Default `1`; zero disables this slot. */
  readonly weight?: number;
}

/** Construction limits for {@link MetaballField}. */
export interface MetaballFieldOptions {
  readonly width: number;
  readonly height: number;
  readonly bounds?: GpuFieldBounds;
  /** Fixed source slots, from 1 through 128. Default `32`. */
  readonly capacity?: number;
}

/**
 * Evaluates a bounded analytic metaball density into the shared native GpuField contract.
 *
 * This is an implicit visual surface source, not a gas or liquid solver. Each source contributes
 * `weight * radius^2 / max(distance^2, radius^2 * .04)`; density is capped to remain finite in RGBA16F.
 * Source positions are uploaded in one bounded table; no per-texel CPU work or readback occurs.
 * `render` coalesces edits and publishes only after its distinct output surface has been written.
 */
export class MetaballField {
  public readonly field: GpuField;
  public readonly capacity: number;

  private readonly _resources = new DestroyScope();
  private readonly _sources: Float64Array;
  private readonly _table: DataTexture;
  private readonly _filter: ShaderFilter;
  private readonly _domain = new Float32Array(4);
  private readonly _settings = new Float32Array(4);
  private _dirty = true;
  private _generation = -1;
  private _count = 0;
  private _destroyed = false;

  public constructor(options: MetaballFieldOptions) {
    const capacity = options.capacity ?? 32;

    if (!Number.isInteger(capacity) || capacity < 1 || capacity > 128) {
      throw new RangeError('MetaballField capacity must be an integer in 1..128.');
    }

    this.capacity = capacity;
    this.field = this._resources.track(
      new GpuField({
        width: options.width,
        height: options.height,
        ...(options.bounds === undefined ? {} : { bounds: options.bounds }),
        channels: ['density', 'unused', 'unused', 'unused'],
      }),
    );
    this._sources = new Float64Array(capacity * 4);
    this._table = this._resources.track(new DataTexture({ width: capacity, height: 1, format: TextureFormat.Rgba32F }));
    this._settings[0] = capacity;
    this._filter = this._resources.track(
      new ShaderFilter({
        glsl: { fragment },
        wgsl,
        uniforms: { uSources: this._table, uDomain: this._domain, uSettings: this._settings },
      }),
    );
  }

  /** Number of enabled source slots. */
  public get count(): number {
    return this._count;
  }

  /** Owned GPU texture storage, excluding driver alignment and shader caches. */
  public get memoryBytes(): number {
    return this._destroyed ? 0 : this.field.memoryBytes + this.capacity * 16;
  }

  /** Copy one source into a stable slot. All validation happens before the previous source changes. */
  public set(index: number, source: Metaball): this {
    this._assertLive();
    this._validateIndex(index);
    const { x, y, radius, weight = 1 } = source;

    if (
      !Number.isFinite(x) ||
      !Number.isFinite(y) ||
      Math.abs(x) > 1e12 ||
      Math.abs(y) > 1e12 ||
      !Number.isFinite(radius) ||
      radius < 0.0001 ||
      radius > 1e6 ||
      !Number.isFinite(weight) ||
      weight < 0 ||
      weight > 16
    ) {
      throw new RangeError('Invalid MetaballField source position, radius or weight.');
    }

    const offset = index * 4;

    if (
      this._sources[offset] === x &&
      this._sources[offset + 1] === y &&
      this._sources[offset + 2] === radius &&
      this._sources[offset + 3] === weight
    ) {
      return this;
    }

    this._count += Number(weight > 0) - Number((this._sources[offset + 3] ?? 0) > 0);
    this._sources[offset] = x;
    this._sources[offset + 1] = y;
    this._sources[offset + 2] = radius;
    this._sources[offset + 3] = weight;
    this._dirty = true;

    return this;
  }

  /** Disable a slot without reallocating resources or changing other identities. */
  public remove(index: number): boolean {
    this._assertLive();
    this._validateIndex(index);
    const offset = index * 4 + 3;

    if (this._sources[offset] === 0) {
      return false;
    }

    this._sources[offset] = 0;
    this._count--;
    this._dirty = true;

    return true;
  }

  public clear(): void {
    this._assertLive();
    this._sources.fill(0);
    this._count = 0;
    this._dirty = true;
  }

  /** Evaluate once after pending edits or recovery. Multiple cameras reuse the published surface. */
  public render(backend: RenderBackend): void {
    this._assertLive();

    if (!isVfxBackendAvailable(backend)) {
      return;
    }

    this.field.prepare(backend);

    if (!this.field.ready || (!this._dirty && this._generation === this.field.generation)) {
      return;
    }

    const bounds = this.field.bounds;

    for (let index = 0; index < this.capacity; index++) {
      const offset = index * 4;
      this._table.buffer[offset] = (this._sources[offset] ?? 0) - bounds.x;
      this._table.buffer[offset + 1] = (this._sources[offset + 1] ?? 0) - bounds.y;
      this._table.buffer[offset + 2] = this._sources[offset + 2] ?? 0;
      this._table.buffer[offset + 3] = this._sources[offset + 3] ?? 0;
    }

    this._table.commitRect(0, 0, this.capacity, 1);
    this._domain[0] = bounds.width;
    this._domain[1] = bounds.height;
    this._filter.apply(backend, this.field.texture, this.field.writeTexture);
    this.field.swap();
    this._generation = this.field.generation;
    this._dirty = false;
  }

  public destroy(): void {
    if (this._destroyed) {
      return;
    }

    this._destroyed = true;
    this._count = 0;
    this._resources.destroy();
  }

  private _assertLive(): void {
    if (this._destroyed) {
      throw new Error('MetaballField has been destroyed.');
    }
  }

  private _validateIndex(index: number): void {
    if (!Number.isInteger(index) || index < 0 || index >= this.capacity) {
      throw new RangeError('MetaballField source slot is outside capacity.');
    }
  }
}
