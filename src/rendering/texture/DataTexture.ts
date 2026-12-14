import { ScaleModes, TextureFormat, WrapModes } from '#rendering/types';

import { Texture } from './Texture';
import type { TextureColorSpace, TextureOptions } from './TextureOptions';
import { isArrayBuffer, isUint8Array, typedArrayName } from './typedArrayBrand';

/**
 * Pixel format for {@link DataTexture} - the {@link TextureFormat} subset that
 * can be uploaded from a typed array. Excludes `Rgba16F`, which has no
 * matching JS buffer kind.
 *
 * Float formats are core in WebGL2 and WebGPU; no extension probe required.
 */
export type DataTextureFormat = TextureFormat.R8 | TextureFormat.R32F | TextureFormat.Rgba8 | TextureFormat.Rgba32F;

/** Buffer typed-array kind for a given format. */
export type DataTextureBuffer<F extends DataTextureFormat = DataTextureFormat> = F extends TextureFormat.R8 | TextureFormat.Rgba8
  ? Uint8Array
  : F extends TextureFormat.R32F | TextureFormat.Rgba32F
    ? Float32Array
    : Uint8Array | Float32Array;

const channelsForFormat: Record<DataTextureFormat, number> = {
  [TextureFormat.R8]: 1,
  [TextureFormat.R32F]: 1,
  [TextureFormat.Rgba8]: 4,
  [TextureFormat.Rgba32F]: 4,
};

const bytesPerChannelForFormat: Record<DataTextureFormat, number> = {
  [TextureFormat.R8]: 1,
  [TextureFormat.R32F]: 4,
  [TextureFormat.Rgba8]: 1,
  [TextureFormat.Rgba32F]: 4,
};

/**
 * A region of the buffer marked for upload by the next backend sync.
 * Bounds are pixel coordinates with origin at the top-left.
 *
 * The instance {@link DataTexture._consumeDirtyRegion} hands out is the
 * texture's own long-lived record, reused across consume cycles - read it
 * inside the sync pass that consumed it and do not retain it.
 */
export interface DataTextureDirtyRegion {
  /** Whether the whole texture should be re-uploaded (covers initial alloc and full {@link DataTexture.commit}). */
  readonly full: boolean;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** The writable view of {@link DataTextureDirtyRegion} the owning texture mutates. @internal */
interface MutableDataTextureDirtyRegion {
  full: boolean;
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Construction options for {@link DataTexture}. */
export interface DataTextureOptions {
  readonly width: number;
  readonly height: number;
  readonly format: DataTextureFormat;
  /**
   * Optional external buffer. When omitted, an internal buffer is allocated
   * sized exactly `width * height * channels`. When supplied:
   * - A `Uint8Array` requires an 8-bit format (`r8`/`rgba8`).
   * - A `Float32Array` requires a 32-bit float format (`r32f`/`rgba32f`).
   * - An `ArrayBuffer` is accepted for any format and wrapped in the
   *   appropriate typed-array kind (zero-copy view, no allocation).
   *
   * In all cases the byte length must equal `width * height * channels * bytesPerChannel`,
   * otherwise the constructor throws.
   */
  readonly data?: Uint8Array | Float32Array | ArrayBuffer;
  /** Sampling and upload overrides; defaults to nearest filtering and clamp-to-edge wrapping. */
  readonly textureOptions?: Partial<TextureOptions>;
}

/**
 * A 2D texture whose pixels live in a CPU-side typed array. Mutate the
 * `buffer` directly and call {@link commit} to upload the whole array, or
 * {@link commitRect} to upload a sub-region (cheaper for ring-buffer
 * patterns like spectrograms).
 *
 * `DataTexture` extends {@link Texture}, so any API that accepts a
 * `Texture` (filter uniforms, mesh textures, custom shader uniforms)
 * accepts a `DataTexture` unchanged.
 *
 * # Numeric samples
 *
 * The texels are data, never colour: they are sampled exactly as stored, with
 * no sRGB decode, alpha premultiplication or output transform, and the format
 * list has no sRGB entry. A producer that stores colour in a `DataTexture`
 * (such as `Gradient.toTexture`) does its own conversion first.
 *
 * # Default sampler
 *
 * `DataTexture` defaults to nearest filtering, clamp-to-edge wrap, no mip
 * generation, and no premultiply. These match the typical "raw data
 * lookup" use case where bilinear filtering would corrupt sampled values
 * (e.g. spectrum bins sampled by index).
 *
 * # Bring-your-own buffer
 *
 * Pass `data` in options to share an external buffer. Useful for:
 * - SharedArrayBuffer + Worker pipelines (audio DSP off the main thread)
 * - Buffer pooling across many small textures
 * - Interop with WebAssembly memory or other APIs that produce typed-array views
 *
 * The buffer reference is fixed for the lifetime of the texture (the
 * `buffer` property is `readonly`); only its contents may be mutated.
 *
 * # Format / buffer correspondence
 *
 * The TypeScript type system narrows `buffer` based on `format`:
 *
 *   const r8 = new DataTexture({ width: 256, height: 1, format: TextureFormat.R8 });
 *   r8.buffer  // Uint8Array
 *
 *   const r32f = new DataTexture({ width: 256, height: 1, format: TextureFormat.R32F });
 *   r32f.buffer  // Float32Array
 */
export class DataTexture<F extends DataTextureFormat = DataTextureFormat> extends Texture {
  public static override defaultOptions: TextureOptions = {
    scaleMode: ScaleModes.Nearest,
    wrapMode: WrapModes.ClampToEdge,
    premultiplyAlpha: false,
    colorSpace: 'none',
    generateMipMap: false,
    flipY: false,
  };

  public readonly format: F;
  public readonly buffer: DataTextureBuffer<F>;

  /**
   * The one dirty-region record this texture ever owns. `commit`/`commitRect`
   * rewrite it in place and `_dirtyPending` says whether it currently describes
   * anything, so marking a region dirty allocates nothing - the transform and
   * tint stores commit a rect per moved node per frame, which previously cost
   * one record per commit and a second one per union.
   *
   * Reuse is safe because every consumer reads the region synchronously inside
   * the sync pass that consumed it (`_syncTexture` on both backends) and none
   * holds it beyond that.
   */
  private readonly _dirty: MutableDataTextureDirtyRegion = { full: false, x: 0, y: 0, width: 0, height: 0 };
  private _dirtyPending = false;
  /**
   * Version the texture stood at immediately before the current pending partial
   * window opened. A backend whose last synced version matches this value can
   * safely upload only `_dirty`; any lagging backend falls back to a full upload
   * instead of dropping regions already consumed by another backend.
   */
  private _dirtyBaseVersion = -1;
  /**
   * Whether at least one multi-consumer backend has already read the current
   * pending dirty window, so the next `commitRect` starts a fresh window rather
   * than unioning with already-synced regions.
   */
  private _dirtyConsumed = false;

  public constructor(options: DataTextureOptions & { format: F }) {
    const textureOptions = { ...DataTexture.defaultOptions, ...options.textureOptions };

    // An explicitly undefined option must not override the data default; a
    // numeric texture is never colour-managed.
    textureOptions.colorSpace ??= 'none';

    if (textureOptions.colorSpace === 'srgb') {
      throw new Error("DataTexture colorSpace cannot be 'srgb' - numerical data is never colour-managed.");
    }

    super(null, textureOptions);

    const { width, height, format, data } = options;

    if (!Number.isInteger(width) || width <= 0) {
      throw new Error(`DataTexture width must be a positive integer (got ${width}).`);
    }

    if (!Number.isInteger(height) || height <= 0) {
      throw new Error(`DataTexture height must be a positive integer (got ${height}).`);
    }

    const channels = channelsForFormat[format];
    const bpc = bytesPerChannelForFormat[format];
    const expectedBytes = width * height * channels * bpc;

    let buffer: Uint8Array | Float32Array;

    if (data === undefined) {
      buffer = isFloatFormat(format) ? new Float32Array(expectedBytes / 4) : new Uint8Array(expectedBytes);
    } else if (isArrayBuffer(data)) {
      if (data.byteLength !== expectedBytes) {
        throw new Error(
          `DataTexture data byteLength ${data.byteLength} does not match ${width}x${height} ${format} (${expectedBytes} bytes expected).`,
        );
      }

      buffer = isFloatFormat(format) ? new Float32Array(data) : new Uint8Array(data);
    } else if (isUint8Array(data)) {
      if (isFloatFormat(format)) {
        throw new Error(`DataTexture format '${format}' requires a Float32Array, got Uint8Array.`);
      }

      if (data.byteLength !== expectedBytes) {
        throw new Error(
          `DataTexture Uint8Array length ${data.length} does not match ${width}x${height} ${format} (${expectedBytes} expected).`,
        );
      }

      buffer = data;
    } else if (typedArrayName(data) === 'Float32Array') {
      if (!isFloatFormat(format)) {
        throw new Error(`DataTexture format '${format}' requires a Uint8Array, got Float32Array.`);
      }

      if (data.byteLength !== expectedBytes) {
        throw new Error(
          `DataTexture Float32Array byteLength ${data.byteLength} does not match ${width}x${height} ${format} (${expectedBytes} expected).`,
        );
      }

      buffer = data;
    } else {
      throw new Error('DataTexture data must be a Uint8Array, Float32Array or ArrayBuffer.');
    }

    this.format = format;
    this.buffer = buffer as DataTextureBuffer<F>;
    this.setSize(width, height);

    // Mark fully dirty so the first sync uploads the whole buffer.
    this._markFullyDirty();
  }

  /** Point the record at the whole texture. Shared by construction and {@link commit}. */
  private _markFullyDirty(): void {
    this._dirty.full = true;
    this._dirty.x = 0;
    this._dirty.y = 0;
    this._dirty.width = this.width;
    this._dirty.height = this.height;
    this._dirtyPending = true;
    this._dirtyBaseVersion = -1;
    this._dirtyConsumed = false;
  }

  /**
   * Numerical data is never colour-managed: `'srgb'` would imply a hardware
   * decode of raw samples, silently corrupting them.
   * @throws Error - `colorSpace` is `'srgb'`.
   */
  public override setColorSpace(colorSpace: TextureColorSpace | undefined): this {
    if (colorSpace === 'srgb') {
      throw new Error("DataTexture colorSpace cannot be 'srgb' - numerical data is never colour-managed.");
    }

    return super.setColorSpace(colorSpace);
  }

  /**
   * DataTexture has no external image source. Override the base implementation
   * so Sprite/Mesh texture assignment does not collapse dimensions to 0x0.
   */
  public override updateSource(): this {
    return this.commit();
  }

  /**
   * Mark the entire buffer for re-upload on next backend sync. Call after
   * mutating `buffer` contents to flush changes to the GPU.
   */
  public commit(): this {
    this._markFullyDirty();
    this.setSize(this.width, this.height);
    // setSize is a no-op when dimensions don't change; force version bump for sync detection.
    this._bumpVersion();

    return this;
  }

  /**
   * Mark a sub-region of the buffer dirty for partial upload. More efficient
   * than {@link commit} for ring-buffer patterns where only one row or column
   * changes per frame. If a region was already pending, the union is uploaded.
   *
   * Coordinates are pixel-space with origin at the top-left. They are not
   * clamped: a rectangle that leaves the texture throws.
   */
  public commitRect(x: number, y: number, width: number, height: number): this {
    if (!Number.isInteger(x) || !Number.isInteger(y) || !Number.isInteger(width) || !Number.isInteger(height)) {
      throw new Error(`DataTexture commitRect requires integer coordinates (got ${x}, ${y}, ${width}, ${height}).`);
    }

    if (width <= 0 || height <= 0) {
      throw new Error(`DataTexture commitRect requires positive width and height (got ${width}, ${height}).`);
    }

    if (x < 0 || y < 0 || x + width > this.width || y + height > this.height) {
      throw new Error(`DataTexture commitRect (${x}, ${y}, ${width}, ${height}) is out of bounds for ${this.width}x${this.height}.`);
    }

    const dirty = this._dirty;

    if (!this._dirtyPending || this._dirtyConsumed) {
      dirty.full = false;
      dirty.x = x;
      dirty.y = y;
      dirty.width = width;
      dirty.height = height;
      this._dirtyPending = true;
      this._dirtyConsumed = false;
      this._dirtyBaseVersion = this.version;
    } else if (!dirty.full) {
      // Union with the existing pending region, in place.
      const minX = Math.min(dirty.x, x);
      const minY = Math.min(dirty.y, y);
      const maxX = Math.max(dirty.x + dirty.width, x + width);
      const maxY = Math.max(dirty.y + dirty.height, y + height);

      dirty.x = minX;
      dirty.y = minY;
      dirty.width = maxX - minX;
      dirty.height = maxY - minY;
    }
    // Pending and already full: the region is subsumed, nothing to record.

    this._bumpVersion();

    return this;
  }

  /**
   * Internal: backend reads the pending dirty region and clears it. Returns
   * `null` when there is nothing pending. Backends call this once per sync
   * pass to plan their texSubImage2D / writeTexture operations.
   *
   * The returned object is the texture's own record and is rewritten by the
   * next {@link commit}/{@link commitRect} - read it within the sync pass, do
   * not store it.
   *
   * @internal
   */
  public _consumeDirtyRegion(syncedVersion?: number): DataTextureDirtyRegion | null {
    if (!this._dirtyPending) {
      return null;
    }

    if (syncedVersion !== undefined) {
      if (!this._dirty.full && syncedVersion !== this._dirtyBaseVersion) {
        return null;
      }

      this._dirtyConsumed = true;

      return this._dirty;
    }

    this._dirtyPending = false;
    this._dirtyConsumed = false;

    return this._dirty;
  }
}

const isFloatFormat = (format: DataTextureFormat): boolean => format === TextureFormat.R32F || format === TextureFormat.Rgba32F;
