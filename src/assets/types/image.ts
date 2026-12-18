import { type AssetConstructor } from '#assets/AssetConstructor';
import { type AssetFactory } from '#assets/AssetFactory';
import { type AssetSourceCodec, binarySourceCodec, textSourceCodec } from '#assets/AssetSourceCodec';
import { type AssetRequest, AssetType } from '#assets/AssetType';
import { type DecodedImage, type ImageAssetOptions, ImageFactory } from '#assets/factories/ImageFactory';
import { type SvgAssetOptions, SvgFactory } from '#assets/factories/SvgFactory';
import { type TextureAssetOptions, TextureFactory } from '#assets/factories/TextureFactory';
import { textureSeamlessAdapter } from '#assets/seamless';
import { ImageAsset, SvgAsset } from '#assets/tokens';
import { Texture } from '#rendering/texture/Texture';

/**
 * Raster images decoded without a {@link Texture} wrapper - an `ImageBitmap`
 * where the environment has one.
 *
 * It claims no file suffixes: those belong to `texture`, which is what a bare
 * image path should resolve to. Name an image asset explicitly to get the
 * undecorated bitmap instead.
 */
export class ImageAssetType extends AssetType<ArrayBuffer, DecodedImage, ImageAssetOptions> {
  public readonly id = 'image';
  public override readonly leaf = 'none';
  public override readonly _token: AssetConstructor = ImageAsset;
  public override readonly codec: AssetSourceCodec<ArrayBuffer> = binarySourceCodec;

  public override resourceIdentity({ options }: AssetRequest<ImageAssetOptions>): string {
    const identity: string[] = [];

    if (options?.mimeType !== undefined) {
      identity.push(`mimeType=${options.mimeType}`);
    }

    if (options?.colorSpace === 'none') {
      identity.push('colorSpace=none');
    }

    return identity.join('&');
  }

  public createFactory(): AssetFactory<ArrayBuffer, DecodedImage, ImageAssetOptions> {
    return new ImageFactory();
  }
}

/** SVG markup rasterised into an `HTMLImageElement`. */
export class SvgAssetType extends AssetType<string, HTMLImageElement, SvgAssetOptions> {
  public readonly id = 'svg';
  public override readonly leaf = 'none';
  public override readonly _token: AssetConstructor = SvgAsset;
  public override readonly codec: AssetSourceCodec<string> = textSourceCodec;

  /** The requested size is rasterised into the bitmap, so two sizes are two resources over one download. */
  public override resourceIdentity({ options }: AssetRequest<SvgAssetOptions>): string {
    const { width, height } = options ?? {};

    return width === undefined && height === undefined ? '' : `size=${width ?? ''}x${height ?? ''}`;
  }

  public createFactory(): AssetFactory<string, HTMLImageElement, SvgAssetOptions> {
    return new SvgFactory();
  }
}

/** The built-in `image` asset type. */
export const imageType = new ImageAssetType();
/** The built-in `svg` asset type. */
export const svgType = new SvgAssetType();

/**
 * GPU-ready {@link Texture}s decoded from PNG, APNG, JPG, WebP, AVIF, GIF, BMP,
 * ICO and JPEG XL bytes, or from a KTX2 container holding a hardware-compressed payload.
 *
 * One type covers both because the payload kind is a property of the bytes, not
 * of the asset: an {@link AssetVariantSet} rule may resolve one logical source to
 * a compressed container where the device supports the format and to an image
 * elsewhere, and a caller holding the handle sees a `Texture` either way.
 *
 * Animated sources (APNG, animated WebP or GIF, and AVIF sequences) use the
 * texture's frame-source lifecycle. Explicit asset reload currently accepts
 * static payloads only; an active frame source must be reconstructed explicitly.
 * JPEG XL uses the browser's native static raster decode. Use an asset variant
 * for browsers without JPEG XL decoding. Numeric data requires ImageBitmap.
 *
 * An `.ico` file may hold several resolutions of one image. Which of them the
 * decode yields is the browser's choice and is not specified anywhere, so an
 * icon whose exact size matters should be shipped as the single image it is
 * meant to be rather than as a multi-resolution container.
 *
 * Releasing the last claim retires the decoded texture payload and its GPU
 * storage. A `source` read from a loaded texture is valid only while held.
 */
export class TextureAssetType extends AssetType<ArrayBuffer, Texture, TextureAssetOptions> {
  public readonly id = 'texture';
  public override readonly extensions = [
    'png',
    'apng',
    'jpg',
    'jpeg',
    'jpe',
    'jfif',
    'webp',
    'avif',
    'avifs',
    'jxl',
    'gif',
    'bmp',
    'ico',
    'ktx2',
  ];
  public override readonly leaf = textureSeamlessAdapter;
  public override readonly _token: AssetConstructor = Texture;
  public override readonly codec: AssetSourceCodec<ArrayBuffer> = binarySourceCodec;

  /**
   * MIME type and no-conversion data decoding are identity. Sampler and upload
   * state belong to the individual handle - two handles for one image share a
   * single decode and keep independent samplers - so folding them in would
   * decode the same bytes twice.
   */
  public override resourceIdentity({ options }: AssetRequest<TextureAssetOptions>): string {
    const identity: string[] = [];

    if (options?.mimeType !== undefined) {
      identity.push(`mimeType=${options.mimeType}`);
    }

    if (options?.textureOptions?.colorSpace === 'none') {
      identity.push('colorSpace=none');
    } else if (options?.colorSpaceConversion === 'none') {
      identity.push('colorSpaceConversion=none');
    }

    return identity.join('&');
  }

  public override persistedOptions(
    resource: Texture | undefined,
    options: Readonly<Record<string, unknown>> | undefined,
    donor?: Texture,
  ): Readonly<Record<string, unknown>> | undefined {
    const { textureOptions, ...request } = options ?? {};
    const nested = textureOptions !== null && typeof textureOptions === 'object' && !Array.isArray(textureOptions) ? textureOptions : {};
    const { scaleMode: _scaleMode, wrapMode: _wrapMode, ...texture } = nested as Record<string, unknown>;
    const defaults = Texture.defaultOptions;

    if (
      resource !== undefined &&
      (resource.scaleMode !== defaults.scaleMode ||
        resource.wrapMode !== defaults.wrapMode ||
        (donor !== undefined && (resource.scaleMode !== donor.scaleMode || resource.wrapMode !== donor.wrapMode)))
    ) {
      texture.scaleMode = resource.scaleMode;
      texture.wrapMode = resource.wrapMode;
    }

    if (Object.keys(texture).length > 0) {
      return { ...request, textureOptions: texture };
    }

    return Object.keys(request).length === 0 ? undefined : request;
  }

  public createFactory(): AssetFactory<ArrayBuffer, Texture, TextureAssetOptions> {
    return new TextureFactory();
  }
}

/** The built-in `texture` asset type. */
export const textureType = new TextureAssetType();
