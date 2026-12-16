import { _readMeta, _stampMeta, type CatalogResourceLeaf } from '#assets/assetMeta';
import type { AssetReloadTransaction } from '#assets/AssetReload';
import type { Color } from '#core/Color';
import { LoadState, type LoadStateValue } from '#core/LoadState';
import { Signal } from '#core/Signal';
import type { TextureSource } from '#core/types';
import { getTextureSourceSize } from '#core/utils';
import { Size } from '#math/Size';
import { isPowerOfTwo } from '#math/utils';
import { ScaleModes, TextureFormat, WrapModes } from '#rendering/types';
import { createCanvas, createCheckerCanvas } from '#rendering/utils';

import type { CompressedTexturePayload } from './compressedPayload';
import { validateCompressedPayload } from './compressedPayload';
import type { CompressedTextureFormat } from './CompressedTextureFormat';
import type { FrameSource } from './FrameSource';
import type { Rgba8TexturePayload } from './pixelPayload';
import { validateRgba8Payload } from './pixelPayload';
import { resolveTextureFormat } from './textureFormatInfo';
import type { TextureAlphaMode, TextureColorSpace, TextureOptions } from './TextureOptions';

/** Resolved source interpretation retained while a texture handle changes payloads. */
export interface ResolvedTextureMetadata {
  readonly storageFormat: TextureFormat | CompressedTextureFormat | null;
  readonly colorSpace: TextureColorSpace;
  readonly alphaMode: TextureAlphaMode;
  readonly mipLevelCount: number;
}

type DecodedImageMetadata = Readonly<{ colorSpace: TextureColorSpace; alphaMode: TextureAlphaMode }>;

interface TexturePayloadSnapshot {
  readonly source: TextureSource;
  readonly assetBitmap: ImageBitmap | null;
  readonly sourceMetadata: DecodedImageMetadata | null;
  readonly pixels: Rgba8TexturePayload | null;
  readonly compressed: CompressedTexturePayload | null;
  readonly metadata: ResolvedTextureMetadata;
  readonly premultiplyAlpha: boolean;
  readonly width: number;
  readonly height: number;
}

const browserImageMetadata: DecodedImageMetadata = Object.freeze({ colorSpace: 'srgb', alphaMode: 'straight' });

/**
 * A static GPU texture sourced from an image, canvas, or video element.
 *
 * Holds the pixel source, its sampling state ({@link ScaleModes}, {@link WrapModes})
 * and its upload state (mip generation, alpha premultiplication). A `version`
 * counter is incremented on every mutation that invalidates the GPU copy, so
 * backends detect stale uploads without polling.
 *
 * Static helpers {@link Texture.black}, {@link Texture.white}, and {@link Texture.empty}
 * provide ready-made placeholder textures. Default sampler options are configurable via
 * {@link Texture.defaultOptions}.
 *
 * # Colour and alpha
 *
 * Image, canvas and video sources are colour by default: RGB is sRGB-encoded,
 * stored in an sRGB format and decoded to linear light when sampled, while
 * alpha stays linear coverage. Declare `colorSpace: 'none'` for numeric data
 * so it is never decoded, and `'linear-srgb'` for colour already in linear
 * light. A straight-alpha colour source is premultiplied once at upload, in
 * linear light and before filtering, unless `premultiplyAlpha` is `false` or
 * `alphaMode` says it already is. A borrowed canvas or `ImageBitmap` may have
 * lost low-alpha precision before the engine sees it.
 *
 * Compressed KTX2 blocks are never recompressed. A straight-alpha compressed
 * source is filtered straight and premultiplied in the draw shader, so it does
 * not have the edge guarantee of premultiplied storage; use premultiplied
 * compressed assets or dilated edges for quality-sensitive transparency.
 * @stable
 */
export class Texture {
  private static _black: Texture | null = null;
  private static _white: Texture | null = null;
  private static _missing: Texture | null = null;

  public static defaultOptions: TextureOptions = {
    scaleMode: ScaleModes.Linear,
    wrapMode: WrapModes.ClampToEdge,
    premultiplyAlpha: true,
    generateMipMap: true,
    flipY: false,
  };

  /** Shared empty texture. Like every built-in texture it ignores {@link destroy}. */
  public static readonly empty = Texture._builtInTexture(new Texture(null));

  /**
   * Create a texture from RGBA8 bytes without converting through a browser
   * image source. The payload declares the meaning and alpha association of
   * its bytes; supplied handle metadata must agree with it.
   */
  public static fromPixels(payload: Rgba8TexturePayload, options?: Partial<TextureOptions>): Texture {
    const texture = new Texture(null, options);

    texture.setPixels(payload);

    return texture;
  }

  /** A color producer: a browser-rasterized canvas, interpreted exactly like any other decoded image source. */
  public static get black(): Texture {
    if (Texture._black === null) {
      Texture._black = Texture._builtInTexture(Texture.fromColor('#000', 10));
    }

    return Texture._black;
  }

  /** A color producer: a browser-rasterized canvas, interpreted exactly like any other decoded image source. */
  public static get white(): Texture {
    if (Texture._white === null) {
      Texture._white = Texture._builtInTexture(Texture.fromColor('#fff', 10));
    }

    return Texture._white;
  }

  /**
   * Create a solid-colour texture of the given square size (default `1`×`1`).
   * Accepts a {@link Color} instance or any CSS colour string; a Color with
   * alpha below 1 is rendered with that alpha. Generalizes the fixed
   * {@link Texture.black}/{@link Texture.white} helpers.
   *
   * A color producer by default, not a numeric placeholder: the fill goes
   * through an ordinary `HTMLCanvasElement`, so it gets the same browser sRGB,
   * straight-alpha interpretation as any loaded image and matches a genuinely
   * loaded color asset of the same value. A solid texture standing for numeric
   * data instead - a flat normal map, a constant mask - declares that in
   * `options`.
   */
  public static fromColor(color: Color | string, size = 1, options?: Partial<TextureOptions>): Texture {
    let fillStyle: string;

    if (typeof color === 'string') {
      fillStyle = color;
    } else if (color.a < 1) {
      fillStyle = `rgba(${color.r}, ${color.g}, ${color.b}, ${color.a})`;
    } else {
      fillStyle = color.toString();
    }

    return new Texture(createCanvas({ fillStyle, width: size, height: size }), options);
  }

  /**
   * Shared 8×8 magenta/black checkerboard shown in place of assets that failed
   * to load - a visible error beats an invisible hole, in production too.
   * Lazily created; every access returns the same instance.
   *
   * A color producer, like {@link Texture.fromColor}: the checker pattern is
   * drawn on a canvas and resolved the same way a loaded color asset is.
   */
  public static get missing(): Texture {
    if (Texture._missing === null) {
      Texture._missing = Texture._builtInTexture(new Texture(createCheckerCanvas()));
    }

    return Texture._missing;
  }

  private static _builtInTexture(texture: Texture): Texture {
    texture._builtIn = true;

    return texture;
  }

  private _version = 0;
  private _source: TextureSource = null;
  private _frameProvider: FrameSource | null = null;
  private _ownsFrameProvider = false;
  private _seenFrameRevision = Number.NaN;
  private readonly _onProviderFrame = (): void => {
    this._syncFrameProvider();
  };
  private _assetBitmap: ImageBitmap | null = null;
  private _sourceMetadata: DecodedImageMetadata | null = null;
  private _pixels: Rgba8TexturePayload | null = null;
  private _compressed: CompressedTexturePayload | null = null;
  private _size: Size = new Size(0, 0);
  private _isDestroyed = false;
  private _isDestroying = false;
  /** Process-wide built-ins are shared by every Application, so no consumer may end their lifetime. */
  private _builtIn = false;
  private readonly _destroyListeners: Set<() => void> = new Set<() => void>();
  private readonly _releaseListeners: Set<() => void> = new Set<() => void>();
  private _updates: Signal<[texture: Texture, pixelsOnly: boolean]> | null = null;
  /** @internal - load lifecycle, driven by the Loader's seamless pipeline. */
  public readonly _loadState = new LoadState<Texture>();
  private _scaleMode: ScaleModes;
  private _wrapMode: WrapModes;
  private _premultiplyAlpha = false;
  private _premultiplyAlphaExplicit = false;
  private _generateMipMap = false;
  private _flipY = false;
  private _requestedColorSpace: TextureColorSpace | undefined;
  private _requestedAlphaMode: TextureAlphaMode | undefined;
  private _resolvedMetadata: ResolvedTextureMetadata = Object.freeze({
    storageFormat: null,
    colorSpace: 'srgb',
    alphaMode: 'straight',
    mipLevelCount: 0,
  });

  /** A path stays idle until a scene uses this texture or a loader claims it. */
  public constructor(source: TextureSource | string = null, options?: Partial<TextureOptions>) {
    const { scaleMode, wrapMode, premultiplyAlpha, generateMipMap, flipY } = {
      ...Texture.defaultOptions,
      ...options,
    };

    this._scaleMode = scaleMode;
    this._wrapMode = wrapMode;
    this._premultiplyAlpha = premultiplyAlpha;
    this._premultiplyAlphaExplicit = options?.premultiplyAlpha !== undefined;
    this._generateMipMap = generateMipMap;
    this._flipY = flipY;
    this._requestedColorSpace = options?.colorSpace;
    this._requestedAlphaMode = options?.alphaMode;
    this._applyResolvedMetadata(this._resolveMetadata(null, null, null), false);

    if (typeof source === 'string') {
      this._loadState.markIdle();
      _stampMeta(this, {
        kind: 'texture',
        src: source,
        live: true,
        opts: options === undefined ? undefined : { textureOptions: { ...options } },
      });
    } else if (source !== null) {
      this.setSource(source);
    }
  }

  /** @internal */
  public _pathAsset(): CatalogResourceLeaf<Texture> | null {
    return _readMeta(this)?.live === true ? (this as unknown as CatalogResourceLeaf<Texture>) : null;
  }

  /** The chosen asset's pixels per logical unit. Does not affect upload dimensions. @internal */
  public _assetResolution = 1;

  public get source(): TextureSource {
    return this._source;
  }

  public set source(source: TextureSource) {
    this.setSource(source);
  }

  /** Immutable bitmap owned by the asset decoder and shared by its handles. @internal */
  public get _decodedAssetBitmap(): ImageBitmap | null {
    return this._assetBitmap;
  }

  /** RGBA8 payload this texture uploads instead of a browser source, or `null`. */
  public get pixels(): Rgba8TexturePayload | null {
    return this._pixels;
  }

  /**
   * Hardware-compressed payload this texture uploads instead of a pixel source,
   * or `null` for the ordinary case.
   *
   * Mutually exclusive with {@link source} and {@link pixels}: installing one
   * clears the others, so a texture is never ambiguous about what it uploads.
   * A handle that arrives empty from the loader can become either, which is what
   * lets an asset variant swap a PNG for a KTX2 file without changing what a
   * caller holds.
   */
  public get compressed(): CompressedTexturePayload | null {
    return this._compressed;
  }

  /** Resolved interpretation for the active payload. The record is immutable. */
  public get resolvedMetadata(): ResolvedTextureMetadata {
    return this._resolvedMetadata;
  }

  /** Meaning of the active texture samples. */
  public get colorSpace(): TextureColorSpace {
    return this._resolvedMetadata.colorSpace;
  }

  public set colorSpace(colorSpace: TextureColorSpace | undefined) {
    this.setColorSpace(colorSpace);
  }

  /** Source association of RGB with alpha for the active payload. */
  public get alphaMode(): TextureAlphaMode {
    return this._resolvedMetadata.alphaMode;
  }

  public set alphaMode(alphaMode: TextureAlphaMode | undefined) {
    this.setAlphaMode(alphaMode);
  }

  /** Number of supplied levels; browser sources report one until realized. */
  public get mipLevelCount(): number {
    return this._resolvedMetadata.mipLevelCount;
  }

  /**
   * Install a compressed payload, replacing any browser or raw pixel source,
   * and resize to its base level.
   *
   * Pass `null` to drop it. Bumps {@link version}, so backends re-create their
   * GPU texture - a format change cannot be patched into an existing one.
   * @throws Error - the payload has no levels, a base level that is not a whole
   *   number of blocks, or a level whose byte length does not match its extent.
   */
  public setCompressed(payload: CompressedTexturePayload | null): this {
    if (payload === null) {
      if (this._compressed !== null) {
        const metadata = this._resolveMetadata(null, null, null);

        this._validateResolvedMetadata(metadata);

        this.releaseGpu();
        this._compressed = null;
        this._applyResolvedMetadata(metadata);
        this.setSize(0, 0);
        this._touch();
      }

      return this;
    }

    const base = validateCompressedPayload(payload);
    const compressed = freezeCompressedPayload(payload);
    const metadata = this._resolveMetadata(null, null, compressed);

    this._validateResolvedMetadata(metadata);

    this.releaseGpu();
    this._compressed = compressed;
    this._source = null;
    this._assetBitmap = null;
    this._sourceMetadata = null;
    this._pixels = null;
    this._applyResolvedMetadata(metadata);
    this.setSize(base.width, base.height);
    this._touch();

    return this;
  }

  public get size(): Size {
    return this._size;
  }

  public set size(size: Size) {
    this.setSize(size.width, size.height);
  }

  public get width(): number {
    return this._size.width;
  }

  public set width(width: number) {
    this.setSize(width, this.height);
  }

  public get height(): number {
    return this._size.height;
  }

  public set height(height: number) {
    this.setSize(this.width, height);
  }

  /** Width in logical units, after accounting for the density of a selected asset variant. */
  public get logicalWidth(): number {
    return this.width / this._assetResolution;
  }

  /** Height in logical units, after accounting for the density of a selected asset variant. */
  public get logicalHeight(): number {
    return this.height / this._assetResolution;
  }

  public get scaleMode(): ScaleModes {
    return this._scaleMode;
  }

  public set scaleMode(scaleMode: ScaleModes) {
    this.setScaleMode(scaleMode);
  }

  public get wrapMode(): WrapModes {
    return this._wrapMode;
  }

  public set wrapMode(wrapMode: WrapModes) {
    this.setWrapMode(wrapMode);
  }

  public get premultiplyAlpha(): boolean {
    return this._premultiplyAlpha;
  }

  public set premultiplyAlpha(premultiplyAlpha: boolean) {
    this.setPremultiplyAlpha(premultiplyAlpha);
  }

  public get generateMipMap(): boolean {
    return this._generateMipMap;
  }

  public set generateMipMap(generateMipMap: boolean) {
    this.setGenerateMipMap(generateMipMap);
  }

  public get flipY(): boolean {
    return this._flipY;
  }

  public set flipY(flipY: boolean) {
    this._flipY = flipY;
  }

  /**
   * Whether both dimensions are powers of two.
   * Non-power-of-two textures may have limited wrap-mode support on some hardware.
   */
  public get powerOfTwo(): boolean {
    return isPowerOfTwo(this.width) && isPowerOfTwo(this.height);
  }

  /**
   * Monotonically increasing version counter.
   * Incremented by any mutation that requires a GPU re-upload: a source, size,
   * or upload-parameter change. Filter and wrap changes do not bump it -
   * backends resolve sampling state separately, so changing it costs no upload.
   */
  public get version(): number {
    this._syncFrameProvider();

    return this._version;
  }

  /**
   * Load lifecycle of this texture. Directly constructed textures are
   * `'ready'`; deferred handles returned by `loader.get('hero.png')` /
   * `loader.get({ type: 'texture', source: src })` start `'loading'` and become `'ready'` once
   * the payload fills in, or `'failed'` (showing the {@link Texture.missing}
   * checker) when the load errors.
   */
  public get loadState(): LoadStateValue {
    return this._loadState.value;
  }

  /** Load lifecycle: `'idle' | 'loading' | 'ready' | 'failed'`. */
  public get state(): LoadStateValue {
    return this._loadState.value;
  }

  /** `true` exactly when {@link state} is `'ready'`. */
  public get ready(): boolean {
    return this._loadState.value === 'ready';
  }

  /** The error the last load failed with, or `null` outside `'failed'`. */
  public get error(): Error | null {
    return this._loadState.error;
  }

  /**
   * Promise that settles with this texture once its payload has loaded -
   * resolved immediately for `'ready'` textures, rejected with the load error
   * for `'failed'` ones. Re-materialized when a failed load is retried, so
   * read it fresh from this getter rather than caching it across load cycles.
   */
  public get loaded(): Promise<this> {
    return this._loadState.loaded(this) as Promise<this>;
  }

  /**
   * Increment the version counter so backends re-upload on the next frame.
   * @internal - for subclasses (e.g. {@link DataTexture}) that mutate texture
   * data through paths the base setters don't cover.
   */
  protected _bumpVersion(): void {
    this._touch();
  }

  /** Observe upload changes; `pixelsOnly` preserves dimensions, source identity and interpretation. @internal */
  public _addUpdateListener(listener: (texture: Texture, pixelsOnly: boolean) => void): void {
    if (!this._isDestroyed) {
      (this._updates ??= Signal._createIndexed<[texture: Texture, pixelsOnly: boolean]>()).add(listener);
    }
  }

  /** Stop observing upload-affecting changes. @internal */
  public _removeUpdateListener(listener: (texture: Texture, pixelsOnly: boolean) => void): void {
    this._updates?.remove(listener);
  }

  /**
   * Register a callback to be invoked just before this texture is destroyed.
   * Useful for backends to release their GPU-side texture objects.
   */
  public addDestroyListener(listener: () => void): this {
    this._destroyListeners.add(listener);

    return this;
  }

  public removeDestroyListener(listener: () => void): this {
    this._destroyListeners.delete(listener);

    return this;
  }

  /**
   * Register a callback fired when {@link releaseGpu} runs. Distinct from
   * {@link addDestroyListener}: the handle stays alive and bindable
   * afterwards, ready for a later {@link setSource} to re-upload - used by
   * seamless asset eviction, which drops the payload but keeps the handle's
   * identity so a later fill can heal every consumer in place.
   * @internal
   */
  public addReleaseListener(listener: () => void): this {
    this._releaseListeners.add(listener);

    return this;
  }

  /** @internal */
  public removeReleaseListener(listener: () => void): this {
    this._releaseListeners.delete(listener);

    return this;
  }

  public setScaleMode(scaleMode: ScaleModes): this {
    this._scaleMode = scaleMode;

    return this;
  }

  public setWrapMode(wrapMode: WrapModes): this {
    this._wrapMode = wrapMode;

    return this;
  }

  public setGenerateMipMap(generateMipMap: boolean): this {
    if (this._generateMipMap !== generateMipMap) {
      this._generateMipMap = generateMipMap;
      this._touch();
    }

    return this;
  }

  public setPremultiplyAlpha(premultiplyAlpha: boolean): this {
    if (premultiplyAlpha && this.colorSpace === 'none') {
      throw new TypeError('Premultiply-alpha normalization is not valid for numeric texture data.');
    }

    this._premultiplyAlphaExplicit = true;

    if (this._premultiplyAlpha !== premultiplyAlpha) {
      this._premultiplyAlpha = premultiplyAlpha;
      this._touch();
    }

    return this;
  }

  /**
   * Installs a browser-managed image source. Direct sources use the browser's
   * sRGB, straight-alpha interpretation.
   */
  public setSource(source: TextureSource): this {
    this._detachFrameProvider();

    return this._setSource(source, browserImageMetadata);
  }

  /** A frame provider makes the existing Texture a live image without another GPU texture type. @internal */
  public _attachFrameSource(source: FrameSource | null, ownsSource = false): this {
    if (source === this._frameProvider) {
      return this;
    }

    this._detachFrameProvider();
    this._frameProvider = source;
    this._ownsFrameProvider = ownsSource;
    this._seenFrameRevision = Number.NaN;

    if (source !== null) {
      const provider = source as FrameSource & { onFrame?: Signal };

      provider.onFrame?.add(this._onProviderFrame);
      this._syncFrameProvider();
    }

    return this;
  }

  /** The attached source, if this Texture is receiving changing frames. @internal */
  public _getFrameSource(): FrameSource | null {
    return this._frameProvider;
  }

  private _detachFrameProvider(): void {
    const source = this._frameProvider;

    if (source === null) {
      return;
    }

    (source as FrameSource & { onFrame?: Signal }).onFrame?.remove(this._onProviderFrame);
    this._frameProvider = null;
    this._seenFrameRevision = Number.NaN;

    if (this._ownsFrameProvider) {
      source.destroy();
    }

    this._ownsFrameProvider = false;
  }

  private _syncFrameProvider(): void {
    const source = this._frameProvider;

    if (source === null || this._isDestroyed) {
      return;
    }

    const revision = source.revision;

    if (revision === this._seenFrameRevision) {
      return;
    }

    this._seenFrameRevision = revision;
    const image = source.image;

    if (image !== this._source) {
      this._setSource(image, browserImageMetadata);
    } else if (image !== null) {
      this.updateSource();
    }
  }

  /** Installs a factory-decoded source whose conversion and alpha behavior were selected before decoding. @internal */
  public _setDecodedImageSource(source: TextureSource, colorSpace: TextureColorSpace): this {
    const bitmap = typeof ImageBitmap !== 'undefined' && source instanceof ImageBitmap ? source : null;

    return this._setSource(source, { colorSpace, alphaMode: 'straight' }, bitmap);
  }

  /** Installs a visible failure source without changing the handle's declared interpretation. @internal */
  public _setFailureSource(source: TextureSource): this {
    return this._setSource(source, { colorSpace: this._requestedColorSpace ?? 'srgb', alphaMode: this._requestedAlphaMode ?? 'straight' });
  }

  /** Clear a managed payload after GPU release and factory disposal. Keeps the handle alive. @internal */
  public _retireAssetPayload(error: Error): void {
    const frameProvider = this._frameProvider;

    // The factory owns and disposes the decoder. Surviving handles must drop
    // their borrowed references even when a release or update observer throws.
    this._frameProvider = null;
    this._ownsFrameProvider = false;
    this._seenFrameRevision = Number.NaN;
    this._applyReloadPayload({
      source: null,
      assetBitmap: null,
      sourceMetadata: null,
      pixels: null,
      compressed: null,
      metadata: this._resolveMetadata(null, null, null),
      premultiplyAlpha: this._premultiplyAlpha,
      width: 0,
      height: 0,
    });
    this._loadState.begin();
    this._loadState.fail(error);

    try {
      if (frameProvider !== null) {
        (frameProvider as FrameSource & { onFrame?: Signal }).onFrame?.remove(this._onProviderFrame);
      }
    } finally {
      this._notifyUpdateIsolated();
    }
  }

  /** Copies only payload data and source interpretation. Handle-local options remain unchanged. @internal */
  public _copyPayloadFrom(donor: Texture): this {
    // Borrow the residency-owned decoder from the shared donor. Only its
    // factory closes it after the last claim is released; handles never do.
    this._attachFrameSource(donor._getFrameSource());

    if (donor.pixels !== null) {
      return this.setPixels(donor.pixels);
    }

    if (donor.compressed !== null) {
      return this.setCompressed(donor.compressed);
    }

    return this._setSource(donor.source, donor._sourceMetadata ?? browserImageMetadata, donor._assetBitmap);
  }

  /** Prepare a dimension-preserving static payload swap without changing any handle. @internal */
  public static _prepareReload(resources: readonly Texture[], candidate: Texture): Pick<AssetReloadTransaction, 'commit' | 'rollback'> {
    Texture._assertReloadable(candidate);
    const targets = [...new Set(resources)];

    if (targets.length === 0 || targets.includes(candidate)) {
      throw new Error('Texture reload needs existing handles and a distinct candidate.');
    }

    const payload = candidate._captureReloadPayload();
    const candidateVersion = candidate._version;
    const records = targets.map(texture => {
      Texture._assertReloadable(texture);

      if (texture.width !== payload.width || texture.height !== payload.height) {
        throw new Error('Texture reload requires matching dimensions; rebuild dependent frames and regions to resize an asset.');
      }

      const metadata = texture._resolveMetadata(
        payload.source,
        payload.pixels,
        payload.compressed,
        payload.sourceMetadata ?? browserImageMetadata,
      );

      texture._validateResolvedMetadata(metadata);

      return {
        texture,
        version: texture._version,
        previous: texture._captureReloadPayload(),
        next: {
          ...payload,
          metadata,
          premultiplyAlpha: texture._premultiplyAlphaExplicit ? texture._premultiplyAlpha : metadata.colorSpace !== 'none',
        },
      };
    });
    let published = false;
    let rolledBack = false;

    const assertUnchanged = (): void => {
      Texture._assertReloadable(candidate);

      if (candidate._version !== candidateVersion || candidate.width !== payload.width || candidate.height !== payload.height) {
        throw new Error('Texture reload candidate changed after preparation.');
      }

      for (const { texture, version, previous } of records) {
        Texture._assertReloadable(texture);

        if (texture._version !== version || texture.width !== previous.width || texture.height !== previous.height) {
          throw new Error('Texture reload handle changed after preparation.');
        }
      }
    };

    // Each phase visits every handle even if an observer throws. In particular,
    // rollback restores all payloads before any restoration is announced.
    const visit = (action: (texture: Texture) => void): { error: unknown } | undefined => {
      let failure: { error: unknown } | undefined;

      for (const texture of targets) {
        if (texture._isDestroyed || texture._isDestroying) {
          continue;
        }

        try {
          action(texture);
        } catch (error) {
          failure ??= { error };
        }
      }

      return failure;
    };

    return {
      commit(): void {
        if (published || rolledBack) {
          throw new Error('Texture reload transaction has already been applied.');
        }

        assertUnchanged();
        const releaseFailure = visit(texture => texture.releaseGpu());

        if (releaseFailure !== undefined) {
          throw releaseFailure.error;
        }

        assertUnchanged();
        published = true;

        for (const { texture, next } of records) {
          texture._applyReloadPayload(next);
        }

        const notificationFailure = visit(texture => texture._notifyUpdateIsolated());

        if (notificationFailure !== undefined) {
          throw notificationFailure.error;
        }
      },
      rollback(): void {
        if (rolledBack) {
          return;
        }

        rolledBack = true;

        if (!published) {
          return;
        }

        const releaseFailure = visit(texture => texture.releaseGpu());

        for (const { texture, previous } of records) {
          if (!texture._isDestroyed && !texture._isDestroying) {
            texture._applyReloadPayload(previous);
          }
        }

        const notificationFailure = visit(texture => texture._notifyUpdateIsolated());
        const failure = releaseFailure ?? notificationFailure;

        if (failure !== undefined) {
          throw failure.error;
        }
      },
    };
  }

  private static _assertReloadable(texture: Texture): void {
    if (texture._isDestroyed || texture._isDestroying) {
      throw new Error('Cannot reload a destroyed texture.');
    }

    if (texture._frameProvider !== null) {
      throw new Error('Texture reload does not support frame sources.');
    }

    if (
      (texture._source === null && texture._pixels === null && texture._compressed === null) ||
      texture.width <= 0 ||
      texture.height <= 0
    ) {
      throw new Error('Cannot reload an empty texture.');
    }
  }

  private _captureReloadPayload(): TexturePayloadSnapshot {
    return {
      source: this._source,
      assetBitmap: this._assetBitmap,
      sourceMetadata: this._sourceMetadata,
      pixels: this._pixels,
      compressed: this._compressed,
      metadata: this._resolvedMetadata,
      premultiplyAlpha: this._premultiplyAlpha,
      width: this.width,
      height: this.height,
    };
  }

  private _applyReloadPayload(payload: TexturePayloadSnapshot): void {
    this._source = payload.source;
    this._assetBitmap = payload.assetBitmap;
    this._sourceMetadata = payload.sourceMetadata;
    this._pixels = payload.pixels;
    this._compressed = payload.compressed;
    this._resolvedMetadata = payload.metadata;
    this._premultiplyAlpha = payload.premultiplyAlpha;
    this._size.set(payload.width, payload.height);
    this._version++;
  }

  private _notifyUpdateIsolated(): void {
    let failure: { error: unknown } | undefined;

    this._updates?.dispatchIsolated(
      error => {
        failure ??= { error };
      },
      this,
      false,
    );

    if (failure !== undefined) {
      throw failure.error;
    }
  }

  private _setSource(source: TextureSource, sourceMetadata: DecodedImageMetadata, assetBitmap: ImageBitmap | null = null): this {
    if (this._source !== source || this._assetBitmap !== assetBitmap || this._pixels !== null || this._compressed !== null) {
      const metadata = this._resolveMetadata(source, null, null, sourceMetadata);

      this._validateResolvedMetadata(metadata);

      this.releaseGpu();
      this._source = source;
      this._assetBitmap = assetBitmap;
      this._sourceMetadata = source === null ? null : sourceMetadata;
      // A pixel source and a compressed payload are two answers to the same
      // question, and the backends pick the compressed one - so leaving a stale
      // payload in place would make this call silently do nothing.
      this._pixels = null;
      this._compressed = null;
      this._applyResolvedMetadata(metadata);
      this._refreshSource(false);
    }

    return this;
  }

  /**
   * Refresh the size from the current source and bump the version.
   * Call after mutating the source's pixel data in place (e.g. drawing to a canvas)
   * to notify backends that a re-upload is needed.
   */
  public updateSource(): this {
    return this._refreshSource(true);
  }

  private _refreshSource(pixelsOnly: boolean): this {
    // A compressed payload has no source to measure; its size is the one it was given.
    if (this._compressed !== null) {
      this._touch();

      return this;
    }

    const { width, height } = getTextureSourceSize(this._source);
    const sameDimensions = width === this.width && height === this.height;

    this.setSize(width, height);
    this._touch(true, pixelsOnly && sameDimensions);

    return this;
  }

  public setSize(width: number, height: number): this {
    if (!this._size.equals({ width, height })) {
      this._size.set(width, height);
      this._touch();
    }

    return this;
  }

  /** `true` once {@link destroy} has run - a destroyed texture must not be bound. */
  public get destroyed(): boolean {
    return this._isDestroyed;
  }

  public destroy(): void {
    // Idempotent by contract. Without this guard a second call would take
    // `_size` through a second `destroy()` and re-fire any listener registered
    // after the first call, against GPU state that is already released.
    if (this._isDestroyed || this._isDestroying || this._builtIn) {
      return;
    }

    this._isDestroying = true;
    const errors: unknown[] = [];

    // Every backend must finish queued draws before the resource becomes unbindable,
    // even when an earlier observer failed. Preserve the first failure after cleanup.
    try {
      for (const listener of [...this._destroyListeners]) {
        try {
          listener();
        } catch (error) {
          errors.push(error);
        }
      }
    } finally {
      this._isDestroyed = true;
      this._isDestroying = false;
      this._destroyListeners.clear();
      this._releaseListeners.clear();
      this._updates?.destroy();
      this._updates = null;

      try {
        this._detachFrameProvider();
      } catch (error) {
        errors.push(error);
      }

      this._ownsFrameProvider = false;
      this._size.destroy();
      this._source = null;
      this._assetBitmap = null;
      this._sourceMetadata = null;
      this._pixels = null;
      this._compressed = null;
    }

    if (errors.length > 0) {
      throw errors[0];
    }
  }

  /**
   * Free this texture's GPU-side payload right now instead of waiting for a
   * backend to notice on its next bind. `setSource(null)` alone only bumps
   * {@link version} - a backend re-uploads (and so frees the old payload)
   * only when it next binds this exact handle, which may never happen for a
   * texture nothing is currently drawing. Call this immediately after
   * dropping the source to reclaim the memory without depending on a future
   * bind. The handle itself is unaffected: it stays bindable, and a later
   * {@link setSource} re-uploads normally.
   * Every listener is attempted before the first failure is rethrown.
   * @internal
   */
  public releaseGpu(): void {
    const errors: unknown[] = [];

    for (const listener of [...this._releaseListeners]) {
      try {
        listener();
      } catch (error) {
        errors.push(error);
      }
    }

    if (errors.length > 0) {
      throw errors[0];
    }
  }

  private _touch(notify = true, pixelsOnly = false): void {
    this._version++;

    if (notify && this._updates !== null && this._updates.count > 0) {
      this._updates.dispatch(this, pixelsOnly);
    }
  }

  /** Install RGBA8 bytes, replacing a browser or compressed source. */
  public setPixels(payload: Rgba8TexturePayload | null): this {
    if (payload === null) {
      if (this._pixels !== null) {
        const metadata = this._resolveMetadata(null, null, null);

        this._validateResolvedMetadata(metadata);

        this.releaseGpu();
        this._pixels = null;
        this._applyResolvedMetadata(metadata);
        this.setSize(0, 0);
        this._touch();
      }

      return this;
    }

    const base = validateRgba8Payload(payload);
    const pixels = freezeRgba8Payload(payload);
    const metadata = this._resolveMetadata(null, pixels, null);

    this._validateResolvedMetadata(metadata);

    this.releaseGpu();
    this._source = null;
    this._assetBitmap = null;
    this._sourceMetadata = null;
    this._pixels = pixels;
    this._compressed = null;
    this._applyResolvedMetadata(metadata);
    this.setSize(base.width, base.height);
    this._touch();

    return this;
  }

  /** Change the caller-selected interpretation where the active payload permits it. */
  public setColorSpace(colorSpace: TextureColorSpace | undefined): this {
    if (this._requestedColorSpace === colorSpace) {
      return this;
    }

    const previous = this._requestedColorSpace;
    this._requestedColorSpace = colorSpace;

    let metadata: ResolvedTextureMetadata;

    try {
      metadata = this._resolveMetadata(this._source, this._pixels, this._compressed, this._sourceMetadata ?? browserImageMetadata);
      this._validateResolvedMetadata(metadata);
    } catch (error) {
      this._requestedColorSpace = previous;

      throw error;
    }

    this.releaseGpu();
    this._applyResolvedMetadata(metadata);
    this._touch();

    return this;
  }

  /** Change the caller-selected alpha association where the active payload permits it. */
  public setAlphaMode(alphaMode: TextureAlphaMode | undefined): this {
    if (this._requestedAlphaMode === alphaMode) {
      return this;
    }

    const previous = this._requestedAlphaMode;
    this._requestedAlphaMode = alphaMode;

    let metadata: ResolvedTextureMetadata;

    try {
      metadata = this._resolveMetadata(this._source, this._pixels, this._compressed, this._sourceMetadata ?? browserImageMetadata);
      this._validateResolvedMetadata(metadata);
    } catch (error) {
      this._requestedAlphaMode = previous;

      throw error;
    }

    this.releaseGpu();
    this._applyResolvedMetadata(metadata);
    this._touch();

    return this;
  }

  private _resolveMetadata(
    source: TextureSource | null,
    pixels: Rgba8TexturePayload | null,
    compressed: CompressedTexturePayload | null,
    sourceMetadata: DecodedImageMetadata = browserImageMetadata,
  ): ResolvedTextureMetadata {
    if (source !== null) {
      // A decoded image's own colour space is a fact about how the browser
      // decoded it, not a contract the caller has to agree with: an explicitly
      // requested interpretation replaces it, and the storage format follows
      // whichever interpretation won - sRGB storage being what decodes the
      // sample on every read and encodes it on every write. The payload routes
      // below are the opposite case, where a raw payload's declared meaning
      // and the caller's options have to agree.
      const colorSpace = this._requestedColorSpace ?? sourceMetadata.colorSpace;
      const resolved = resolveTextureFormat(colorSpace === 'srgb' ? TextureFormat.Rgba8Srgb : TextureFormat.Rgba8, {
        ...(this._requestedColorSpace === undefined ? {} : { colorSpace: this._requestedColorSpace }),
        ...(this._requestedAlphaMode === undefined ? {} : { alphaMode: this._requestedAlphaMode }),
        colorSpace,
        payloadAlphaMode: sourceMetadata.alphaMode,
      });

      return Object.freeze({
        storageFormat: resolved.storageFormat,
        colorSpace: resolved.colorSpace,
        alphaMode: resolved.alphaMode,
        mipLevelCount: 1,
      });
    }

    if (pixels !== null) {
      const resolved = resolveTextureFormat(TextureFormat.Rgba8, {
        ...(this._requestedColorSpace === undefined ? {} : { colorSpace: this._requestedColorSpace }),
        ...(this._requestedAlphaMode === undefined ? {} : { alphaMode: this._requestedAlphaMode }),
        payloadColorSpace: pixels.colorSpace,
        payloadAlphaMode: pixels.alphaMode,
      });

      return Object.freeze({
        storageFormat: resolved.storageFormat,
        colorSpace: resolved.colorSpace,
        alphaMode: resolved.alphaMode,
        mipLevelCount: pixels.levels.length,
      });
    }

    if (compressed !== null) {
      const resolved = resolveTextureFormat(compressed.format, {
        ...(this._requestedColorSpace === undefined ? {} : { colorSpace: this._requestedColorSpace }),
        ...(this._requestedAlphaMode === undefined ? {} : { alphaMode: this._requestedAlphaMode }),
        ...(compressed.colorSpace === undefined ? {} : { payloadColorSpace: compressed.colorSpace }),
        ...(compressed.alphaMode === undefined ? {} : { payloadAlphaMode: compressed.alphaMode }),
      });

      return Object.freeze({
        storageFormat: resolved.storageFormat,
        colorSpace: resolved.colorSpace,
        alphaMode: resolved.alphaMode,
        mipLevelCount: compressed.levels.length,
      });
    }

    return Object.freeze({
      storageFormat: null,
      colorSpace: this._requestedColorSpace ?? 'srgb',
      alphaMode: this._requestedAlphaMode ?? 'straight',
      mipLevelCount: 0,
    });
  }

  private _applyResolvedMetadata(metadata: ResolvedTextureMetadata, touch = true): void {
    this._validateResolvedMetadata(metadata);

    const nextPremultiplyAlpha = this._premultiplyAlphaExplicit ? this._premultiplyAlpha : metadata.colorSpace !== 'none';
    const metadataChanged =
      this._resolvedMetadata.colorSpace !== metadata.colorSpace ||
      this._resolvedMetadata.alphaMode !== metadata.alphaMode ||
      this._resolvedMetadata.storageFormat !== metadata.storageFormat ||
      this._resolvedMetadata.mipLevelCount !== metadata.mipLevelCount;
    const premultiplyChanged = this._premultiplyAlpha !== nextPremultiplyAlpha;

    this._resolvedMetadata = metadata;
    this._premultiplyAlpha = nextPremultiplyAlpha;

    if (touch && (metadataChanged || premultiplyChanged)) {
      // Payload setters still have dimensions to install. Their final touch
      // notifies consumers only after all of the new payload is observable.
      this._touch(false);
    }
  }

  private _validateResolvedMetadata(metadata: ResolvedTextureMetadata): void {
    if (metadata.colorSpace === 'none' && this._premultiplyAlphaExplicit && this._premultiplyAlpha) {
      throw new TypeError('Premultiply-alpha normalization is not valid for numeric texture data.');
    }
  }
}

const freezeRgba8Payload = (payload: Rgba8TexturePayload): Rgba8TexturePayload =>
  Object.freeze({ levels: Object.freeze([...payload.levels]), colorSpace: payload.colorSpace, alphaMode: payload.alphaMode });

const freezeCompressedPayload = (payload: CompressedTexturePayload): CompressedTexturePayload =>
  Object.freeze({
    format: payload.format,
    levels: Object.freeze([...payload.levels]),
    ...(payload.colorSpace === undefined ? {} : { colorSpace: payload.colorSpace }),
    ...(payload.alphaMode === undefined ? {} : { alphaMode: payload.alphaMode }),
  });
