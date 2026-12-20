import { AssetDecodeError } from '#assets/AssetDecodeError';
import type { AssetFactory, AssetFactoryContext } from '#assets/AssetFactory';
import type { AssetReload, AssetReloadTransaction } from '#assets/AssetReload';
import { animatedImageMime } from '#rendering/texture/animatedImageMime';
import { CompressedTexture } from '#rendering/texture/CompressedTexture';
import { ImageSequenceSource } from '#rendering/texture/ImageSequenceSource';
import { Texture } from '#rendering/texture/Texture';
import type { SamplerOptions, TextureAlphaMode, TextureColorSpace, TextureOptions } from '#rendering/texture/TextureOptions';

import { BasisKtx2Runtime } from './BasisKtx2Runtime';
import { decodeImageBlob, encodedImageBlob } from './decodeImageBlob';
import { decodeKtx2 } from './decodeKtx2';
import { isKtx2 } from './ktx2';
import { ObjectUrlPool } from './ObjectUrlPool';

/** Options accepted by an asset of the built-in `texture` type. */
export interface TextureAssetOptions {
  /** MIME type for the intermediate blob. Inferred from the magic bytes when omitted. Ignored for a KTX2 payload. */
  mimeType?: string;
  /**
   * Ignore embedded PNG/JPEG color profiles while retaining the texture's declared
   * color interpretation. Requires ImageBitmap support and a static image. Useful
   * for formats such as glTF whose material, rather than the image profile,
   * defines the transfer function. Source bytes and their cache remain shared.
   */
  colorSpaceConversion?: 'none';
  /**
   * Sampling and upload state forwarded to the {@link Texture} constructor; any
   * subset. A KTX2 payload keeps the transfer and alpha meaning its descriptor
   * declares: a request that contradicts it is refused, except that a LINEAR
   * payload may be declared `colorSpace: 'none'` to use it as numeric data. Upload
   * options that cannot apply to block-compressed data (`premultiplyAlpha`,
   * `generateMipMap`) or to any KTX2 payload (`flipY`) are refused rather than ignored.
   */
  textureOptions?: Partial<TextureOptions>;
}

const validateColorSpaceConversion = (value: unknown): void => {
  if (value !== undefined && value !== 'none') {
    throw new TypeError("Texture colorSpaceConversion must be 'none' when provided.");
  }
};

/**
 * Decodes texture bytes into a GPU-ready {@link Texture}: raster image formats
 * (PNG, JPG, WebP, AVIF, GIF) through the browser's image decoder, and KTX2
 * containers into a compressed payload the GPU samples directly.
 *
 * The two are distinguished by the payload's magic bytes rather than by the file
 * suffix, so an asset variant is free to resolve one logical source to a
 * container on a device that supports the format and to an image elsewhere.
 * @internal
 */
export class TextureFactory implements AssetFactory<ArrayBuffer, Texture, TextureAssetOptions> {
  private readonly _objectUrls = new ObjectUrlPool();
  // Only a bitmap this factory decoded may be closed: a texture's source can be
  // replaced by one its owner still draws from elsewhere.
  private readonly _decoded = new WeakSet<ImageBitmap>();
  private readonly _textures = new WeakSet<Texture>();
  private _basis: BasisKtx2Runtime | undefined;

  public _supportsBasisKtx2(signal?: AbortSignal): Promise<boolean> {
    this._basis ??= new BasisKtx2Runtime();

    return this._basis.supportsTranscoding(signal);
  }

  public readonly reload: AssetReload<Texture> = {
    prepare: (resources, candidate): AssetReloadTransaction => {
      const targets = [...new Set(resources)];
      const replacement = Texture._prepareReload(targets, candidate);
      const retired = new Set(targets.map(texture => texture.source));
      let committed = false;
      let disposed = false;

      return {
        commit(): void {
          replacement.commit();
          committed = true;
        },
        rollback(): void {
          committed = false;
          replacement.rollback();
        },
        dispose: (): void => {
          if (disposed) {
            return;
          }

          disposed = true;
          const liveSources = new Set(targets.map(texture => texture.source));

          if (committed) {
            for (const source of retired) {
              if (!liveSources.has(source) && source !== candidate.source) {
                this._closeDecodedBitmap(source);
              }
            }
          } else if (!liveSources.has(candidate.source)) {
            this.dispose(candidate);
          }
        },
      };
    },
  };

  public async create(source: ArrayBuffer, context: AssetFactoryContext<TextureAssetOptions>): Promise<Texture> {
    const { mimeType, textureOptions, colorSpaceConversion } = context.options ?? {};

    validateColorSpaceConversion(colorSpaceConversion);

    if (isKtx2(new Uint8Array(source)) && mimeType?.toLowerCase() !== 'image/jxl') {
      const texture = await this._createFromKtx2(source, context, textureOptions);
      this._textures.add(texture);

      return texture;
    }

    // Detect animation from bytes: .webp and .png can be either static or
    // animated, and a file extension or MIME alone never settles that.
    const animated = animatedImageMime(source);

    if (animated !== null && mimeType?.toLowerCase() !== 'image/jxl') {
      if (colorSpaceConversion === 'none') {
        throw new TypeError("Texture colorSpaceConversion: 'none' requires a static raster image.");
      }

      if (textureOptions?.colorSpace === 'none') {
        throw new TypeError('Animated images are colour images; numeric decoding cannot preserve animation.');
      }

      let sequence: ImageSequenceSource;

      try {
        sequence = await ImageSequenceSource.open(source, context.signal);
      } catch (error) {
        if (context.signal?.aborted === true) {
          throw error;
        }

        throw new AssetDecodeError({
          message: `Animated ${animated} image could not be decoded: ${error instanceof Error ? error.message : String(error)}`,
          assetType: 'texture',
          cause: error,
        });
      }

      const texture = new Texture(null, textureOptions);

      texture._attachFrameSource(sequence, true);
      this._textures.add(texture);

      return texture;
    }

    return this._createRaster(source, context.options);
  }

  private async _createRaster(source: ArrayBuffer, options?: TextureAssetOptions): Promise<Texture> {
    const { mimeType, textureOptions, colorSpaceConversion } = options ?? {};
    const blob = encodedImageBlob(source, mimeType);

    const numeric = textureOptions?.colorSpace === 'none';
    const mode = numeric || colorSpaceConversion === 'none' ? 'data' : 'color';

    if (colorSpaceConversion === 'none' && typeof createImageBitmap !== 'function') {
      throw new TypeError("Texture colorSpaceConversion: 'none' requires createImageBitmap() to preserve the encoded color values.");
    }

    const image = await decodeImageBlob(blob, this._objectUrls, mode);
    const texture = new Texture(null, textureOptions);

    if (typeof ImageBitmap !== 'undefined' && image instanceof ImageBitmap) {
      this._decoded.add(image);
    }

    texture._setDecodedImageSource(image, numeric ? 'none' : 'srgb');
    this._textures.add(texture);

    return texture;
  }

  /** Whether this factory created the texture rather than borrowing it. @internal */
  public _ownsTexture(texture: Texture): boolean {
    return this._textures.has(texture);
  }

  /** Whether this factory still owns the bitmap's disposal. @internal */
  public _ownsDecodedBitmap(source: ImageBitmap): boolean {
    return this._decoded.has(source);
  }

  /**
   * Closes the bitmap behind a released texture. Every handle sharing the decode
   * is evicted together with it, so none is left drawing from a closed source.
   */
  public dispose(texture: Texture): void {
    const source = texture.source;
    const frames = texture._getFrameSource();

    // Residency may have filled several existing handles from one decoder and
    // kept a handle (not the factory donor) as its canonical stored resource.
    // The factory's eviction is the one authoritative lifetime boundary:
    // borrowed handles must not individually destroy this shared decoder.
    texture._attachFrameSource(null);
    frames?.destroy();

    this._closeDecodedBitmap(source);
  }

  public destroy(): void {
    this._objectUrls.revokeAll();
    this._basis?.destroy();
  }

  private _closeDecodedBitmap(source: Texture['source']): void {
    if (this._decoded.delete(source as ImageBitmap)) {
      (source as ImageBitmap).close();
    }
  }

  private async _createFromKtx2(
    source: ArrayBuffer,
    context: AssetFactoryContext<TextureAssetOptions>,
    textureOptions: Partial<TextureOptions> | undefined,
  ): Promise<Texture> {
    const name = context.source;
    const payload = await decodeKtx2(
      source,
      name,
      context.textureFormats,
      (buffer, descriptor, target, signal) => {
        this._basis ??= new BasisKtx2Runtime();

        return this._basis.transcode(buffer, descriptor, target, signal);
      },
      context.signal,
    );

    const requested = textureOptions ?? {};
    const colorSpace = resolveKtx2ColorSpace(name, payload.colorSpace, requested.colorSpace);
    const alphaMode = resolveKtx2AlphaMode(name, payload.alphaMode, requested.alphaMode);

    if (requested.flipY === true) {
      throw ktx2OptionError(name, 'flipY cannot re-orient a KTX2 payload; author it top-down instead.');
    }

    // Copied key by key rather than picked with a destructure: a key present
    // with an `undefined` value still wins a spread, so it would erase the
    // texture defaults instead of falling through to them.
    const samplerOptions: Partial<SamplerOptions> = {};

    if (requested.scaleMode !== undefined) {
      samplerOptions.scaleMode = requested.scaleMode;
    }

    if (requested.wrapMode !== undefined) {
      samplerOptions.wrapMode = requested.wrapMode;
    }

    if (payload.kind === 'compressed') {
      if (requested.premultiplyAlpha === true) {
        throw ktx2OptionError(name, 'premultiplyAlpha cannot apply to block-compressed data.');
      }

      if (requested.generateMipMap === true) {
        throw ktx2OptionError(name, 'generateMipMap cannot apply to block-compressed data; author the mip chain in the file.');
      }

      return new CompressedTexture({ format: payload.format, levels: payload.levels, colorSpace, alphaMode, samplerOptions });
    }

    // Raw texels take the upload half of the options too.
    const uploadOptions: Partial<TextureOptions> = { ...samplerOptions };

    if (requested.premultiplyAlpha !== undefined) {
      uploadOptions.premultiplyAlpha = requested.premultiplyAlpha;
    }

    if (requested.generateMipMap !== undefined) {
      uploadOptions.generateMipMap = requested.generateMipMap;
    }

    return Texture.fromPixels({ levels: payload.levels, colorSpace, alphaMode }, uploadOptions);
  }
}

const ktx2OptionError = (source: string, message: string): AssetDecodeError =>
  new AssetDecodeError({ message: `KTX2 file "${source}": ${message}`, assetType: 'ktx2' });

/**
 * The colour space a KTX2 payload is loaded with. The file's own transfer is a fact about its
 * bytes, so an explicit request may not contradict it - with one exception: a LINEAR payload may
 * be declared numeric (`'none'`), which is how a normal map or lookup table stored in a linear
 * container is used. An sRGB payload cannot be relabelled, because its bytes are colour.
 */
const resolveKtx2ColorSpace = (source: string, payload: TextureColorSpace, requested: TextureColorSpace | undefined): TextureColorSpace => {
  if (requested === undefined || requested === payload) {
    return payload;
  }

  if (requested === 'none' && payload === 'linear-srgb') {
    return 'none';
  }

  throw ktx2OptionError(source, `textureOptions.colorSpace '${requested}' contradicts the file's ${payload} transfer.`);
};

const resolveKtx2AlphaMode = (source: string, payload: TextureAlphaMode, requested: TextureAlphaMode | undefined): TextureAlphaMode => {
  if (requested !== undefined && requested !== payload) {
    throw ktx2OptionError(source, `textureOptions.alphaMode '${requested}' contradicts the file's ${payload} alpha.`);
  }

  return payload;
};
