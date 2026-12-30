import { AssetDecodeError } from '#assets/AssetDecodeError';
import { determineMimeType } from '#assets/utils';

import type { ObjectUrlPool } from './ObjectUrlPool';

/** Interpretation required from the browser decoder. @internal */
export type ImageDecodeMode = 'color' | 'data';

const colorDecodeOptions: ImageBitmapOptions = Object.freeze({ colorSpaceConversion: 'default', premultiplyAlpha: 'none' });
const dataDecodeOptions: ImageBitmapOptions = Object.freeze({ colorSpaceConversion: 'none', premultiplyAlpha: 'none' });

/** Prepare encoded raster bytes for the platform decoder. @internal */
export const encodedImageBlob = (bytes: ArrayBuffer, mimeType?: string): Blob => {
  const actual = bytes.byteLength === 0 && mimeType !== undefined ? '' : determineMimeType(bytes);

  if (mimeType !== undefined && (mimeType.toLowerCase() === 'image/jxl') !== (actual === 'image/jxl')) {
    throw new AssetDecodeError({ message: 'JPEG XL image/jxl MIME type does not match the encoded signature.', assetType: 'image' });
  }

  return new Blob([bytes], { type: mimeType ?? actual });
};

const validateDecodedImage = (image: ImageBitmap | HTMLImageElement, mimeType: string): ImageBitmap | HTMLImageElement => {
  if (mimeType === 'image/jxl' && (image.width === 0 || image.height === 0)) {
    // Some native decoders accept an incomplete codestream and return an empty surface.
    if ('close' in image) {
      image.close();
    }

    throw new Error('The native JPEG XL decoder returned an empty image.');
  }

  return image;
};

/**
 * Decodes an image blob, preferring `createImageBitmap` for its zero-copy
 * GPU-upload path and falling back to an `<img>` element where the environment
 * has none.
 *
 * The fallback's object URL is revoked as soon as the element settles either
 * way: the decoded image no longer needs it, and an unrevoked URL pins the blob
 * for the lifetime of the document.
 * @internal
 */
export const decodeImageBlob = async (
  blob: Blob,
  objectUrls: ObjectUrlPool,
  mode: ImageDecodeMode = 'color',
): Promise<ImageBitmap | HTMLImageElement> => {
  try {
    if (typeof createImageBitmap === 'function') {
      try {
        return validateDecodedImage(await createImageBitmap(blob, mode === 'color' ? colorDecodeOptions : dataDecodeOptions), blob.type);
      } catch (error) {
        if (blob.type !== 'image/jxl' || mode === 'data' || typeof Image !== 'function') {
          throw error;
        }
      }
    }

    if (mode === 'data') {
      throw new TypeError(
        "Numeric image decoding requires createImageBitmap() with colorSpaceConversion: 'none' and premultiplyAlpha: 'none'. Use Texture.fromPixels() or KTX2 bytes instead.",
      );
    }

    return validateDecodedImage(await decodeImageElement(blob, objectUrls), blob.type);
  } catch (error) {
    if (blob.type === 'image/jxl') {
      throw new AssetDecodeError({
        message: 'JPEG XL decoding failed: this browser decoding API does not support JPEG XL or the image is invalid.',
        assetType: 'image',
        cause: error,
      });
    }

    throw error;
  }
};

const decodeImageElement = (blob: Blob, objectUrls: ObjectUrlPool): Promise<HTMLImageElement> => {
  if (typeof Image !== 'function') {
    return Promise.reject(new Error('No native image-element decoder is available.'));
  }

  const objectUrl = objectUrls.create(blob);

  return new Promise((resolve, reject) => {
    const image = new Image();

    const settle = (finish: () => void): void => {
      objectUrls.revoke(objectUrl);
      finish();
    };

    image.addEventListener('load', () => settle(() => resolve(image)), { once: true });
    image.addEventListener(
      'error',
      () =>
        settle(() =>
          reject(
            new Error(
              'Failed to decode image source - the bytes may be corrupted, an unsupported format, or (if loaded as the wrong asset type) not an image at all.',
            ),
          ),
        ),
      { once: true },
    );
    image.addEventListener('abort', () => settle(() => reject(new Error('Image loading was canceled.'))), { once: true });

    image.src = objectUrl;
  });
};
