import { DestroyScope } from '#core/DestroyScope';
import type { RenderBackend } from '#rendering/RenderBackend';
import { DataTexture } from '#rendering/texture/DataTexture';
import { ShaderFilter } from '#rendering/filters/ShaderFilter';
import { TextureFormat } from '#rendering/types';

import fragment from '#vfx/shaders/vfx-distortion-field.frag';
import wgsl from '#vfx/shaders/vfx-distortion-field.wgsl';

import { isVfxBackendAvailable } from './backendAvailability';
import type { DistortionSource } from './DistortionSource';
import { GpuField, type GpuFieldOptions } from './GpuField';

/** Construction options for a bounded shared distortion field. */
export interface DistortionFieldOptions extends Pick<GpuFieldOptions, 'width' | 'height' | 'bounds'> {
  /** Maximum number of analytic contributions, from 1 to 128. Default 64. */
  readonly maxSources?: number;
  /** Maximum combined vector length in domain units. Default 256, at most 16000. */
  readonly maxDisplacement?: number;
}

/** How a borrowed field contributes to the displacement sum. */
export interface DistortionMapOptions {
  /** RG vectors or the spatial derivative of a scalar channel. Default 'vector'. */
  readonly mode?: 'vector' | 'gradient';
  /** Converts the borrowed field's units into displacement units. Default 1. */
  readonly strength?: number;
  /** Scalar channel used by gradient mode. Default 0. Temperature is channel 1 on FluidField.scalars. */
  readonly channel?: 0 | 1 | 2 | 3;
}

/**
 * Accumulates analytic sources and an optional borrowed field in one GPU pass.
 * RG stores signed displacement in domain units; B stores relative chromatic
 * separation. The sum is commutative inside this explicit composition boundary.
 * No source captures scene color. Use {@link DistortionPass} to refract a background once.
 */
export class DistortionField {
  public readonly field: GpuField;
  public readonly maxSources: number;
  public readonly maxDisplacement: number;
  public time = 0;

  private readonly _resources = new DestroyScope();
  private readonly _sources: DistortionSource[] = [];
  private readonly _table: DataTexture<typeof TextureFormat.Rgba32F>;
  private readonly _filter: ShaderFilter;
  private readonly _domain = new Float32Array(4);
  private readonly _mapDomain = new Float32Array(4);
  private readonly _settings = new Float32Array(4);
  private readonly _mapSettings = new Float32Array(4);
  private _map: GpuField | null = null;
  private _dirty = true;
  private _generation = -1;
  private _mapGeneration = -1;
  private _mapRevision = -1;
  private _lastTime = Number.NaN;
  private _animated = false;
  private _destroyed = false;

  public constructor(options: DistortionFieldOptions) {
    const maxSources = options.maxSources ?? 64;
    const maxDisplacement = options.maxDisplacement ?? 256;

    if (!Number.isInteger(maxSources) || maxSources < 1 || maxSources > 128) {
      throw new RangeError('DistortionField maxSources must be an integer in [1, 128].');
    }

    if (!Number.isFinite(maxDisplacement) || maxDisplacement <= 0 || maxDisplacement > 16000) {
      throw new RangeError('DistortionField maxDisplacement must be in (0, 16000].');
    }

    this.maxSources = maxSources;
    this.maxDisplacement = maxDisplacement;
    this.field = this._resources.track(
      new GpuField({
        ...options,
        units: 'domain',
        layout: 'center',
        channels: ['displacementX', 'displacementY', 'chromatic', 'coverage'],
      }),
    );
    this._table = this._resources.track(new DataTexture({ width: 4, height: maxSources, format: TextureFormat.Rgba32F }));
    this._filter = this._resources.track(
      new ShaderFilter({
        glsl: { fragment },
        wgsl,
        uniforms: {
          uDomain: this._domain,
          uMapDomain: this._mapDomain,
          uSettings: this._settings,
          uMapSettings: this._mapSettings,
          uSources: this._table,
          uMap: this.field.texture,
        },
      }),
    );
  }

  /** Number of borrowed sources, including disabled sources. */
  public get size(): number {
    return this._sources.length;
  }

  /** Float targets plus the bounded CPU/GPU source table, excluding driver metadata. */
  public get memoryBytes(): number {
    return this.field.memoryBytes + this._table.buffer.byteLength * 2;
  }

  /** Borrow a source. Duplicate registration and capacity overflow are errors. */
  public add<T extends DistortionSource>(source: T): T {
    this._assertLive();

    if (this._sources.includes(source) || this._sources.length === this.maxSources) {
      throw new Error('DistortionField source is already registered or source capacity is exhausted.');
    }

    this._sources.push(source);
    this._dirty = true;

    return source;
  }

  /** Release a borrowed source without changing it. */
  public remove(source: DistortionSource): boolean {
    this._assertLive();
    const index = this._sources.indexOf(source);

    if (index === -1) {
      return false;
    }

    this._sources.splice(index, 1);
    this._dirty = true;

    return true;
  }

  /**
   * Add a live, GPU-resident vector or scalar field. The map is borrowed and
   * must be produced on this backend before render(). Its domain may differ.
   * A staggered velocity field must first be reconstructed at cell centers.
   */
  public setMap(map: GpuField | null, options: DistortionMapOptions = {}): this {
    this._assertLive();
    const strength = options.strength ?? 1;
    const channel = options.channel ?? 0;
    const mode = options.mode ?? 'vector';

    if (!Object.hasOwn(mapModes, mode)) {
      throw new RangeError('Distortion map mode must be vector or gradient.');
    }

    if (!Number.isFinite(strength) || Math.abs(strength) > 16000 || !Number.isInteger(channel) || channel < 0 || channel > 3) {
      throw new RangeError('Distortion map strength must be finite within +/-16000 and channel an integer in [0, 3].');
    }

    if (map === this.field || (map !== null && map.layout !== 'center')) {
      throw new Error('Distortion maps must be a different, cell-centered GpuField.');
    }

    this._map = map;
    this._mapSettings[0] = map === null ? 0 : mapModes[mode];
    this._mapSettings[1] = strength;
    this._mapSettings[2] = channel;
    this._mapRevision = -1;
    this._dirty = true;

    return this;
  }

  /** Render changed sources once; repeated camera consumers reuse the published field. */
  public render(backend: RenderBackend): void {
    this._assertLive();

    if (!isVfxBackendAvailable(backend)) {
      return;
    }

    if (!Number.isFinite(this.time) || Math.abs(this.time) > 1e9) {
      throw new RangeError('DistortionField time must be finite within +/-1e9 seconds.');
    }

    this.field.prepare(backend);
    this._map?.prepare(backend);
    const tableChanged = this._packSources();

    if (tableChanged) {
      this._table.commit();
    }

    const mapRevision = this._map?.revision ?? -1;
    const mapGeneration = this._map?.generation ?? -1;

    if (
      !tableChanged &&
      (!this._animated || this.time === this._lastTime) &&
      this._generation === this.field.generation &&
      this._mapRevision === mapRevision &&
      this._mapGeneration === mapGeneration
    ) {
      return;
    }

    const bounds = this.field.bounds;
    const mapBounds = this._map?.bounds ?? bounds;
    this._dirty = true;
    // Subtract world origins in JS double precision before GPU float conversion.
    this._domain[0] = 0;
    this._domain[1] = 0;
    this._domain[2] = bounds.width;
    this._domain[3] = bounds.height;
    this._mapDomain[0] = mapBounds.x - bounds.x;
    this._mapDomain[1] = mapBounds.y - bounds.y;
    this._mapDomain[2] = mapBounds.width;
    this._mapDomain[3] = mapBounds.height;
    this._settings[0] = this._sources.length;
    this._settings[1] = this.time % 65536;
    this._settings[2] = this.maxDisplacement;
    this._filter.setUniform('uMap', this._map?.texture ?? this.field.texture);
    this._filter.apply(backend, this.field.texture, this.field.writeTexture);
    this.field.swap();
    this._dirty = false;
    this._generation = this.field.generation;
    this._mapRevision = mapRevision;
    this._mapGeneration = mapGeneration;
    this._lastTime = this.time;
  }

  /** Change simulation texel count without changing the domain or source positions. */
  public resize(width: number, height: number): void {
    this._assertLive();
    this.field.resize(width, height);
    this._dirty = true;
  }

  /** Clear published history. Analytic sources are evaluated again on the next render. */
  public reset(backend?: RenderBackend): void {
    this._assertLive();
    this.field.reset(backend);
    this._dirty = true;
  }

  /** Release owned resources; sources and the optional map remain caller-owned. */
  public destroy(): void {
    if (this._destroyed) {
      return;
    }

    this._destroyed = true;
    this._sources.length = 0;
    this._map = null;
    this._resources.destroy();
  }

  private _assertLive(): void {
    if (this._destroyed) {
      throw new Error('DistortionField has been destroyed.');
    }
  }

  private _packSources(): boolean {
    let changed = this._dirty;
    let offset = 0;
    const bounds = this.field.bounds;
    this._animated = false;

    try {
      for (const source of this._sources) {
        changed = source._pack(this._table.buffer, offset, bounds.x, bounds.y) || changed;
        this._animated ||= source.enabled && source.kind === 'noise' && source.speed !== 0;
        offset += 16;
      }
    } catch (error) {
      // Earlier records may have changed before a later record failed validation.
      // Retry must upload the table even when the invalid value is restored.
      this._dirty = true;

      throw error;
    }

    return changed;
  }
}

const mapModes = { vector: 1, gradient: 2 } as const;
