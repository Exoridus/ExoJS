import { decodeImageBlob } from './factories/decodeImageBlob';
import { ObjectUrlPool } from './factories/ObjectUrlPool';

export const defaultImageFormats = Object.freeze(['png', 'jpg', 'jpeg', 'gif']);

// A 1x1 WebP decoded locally, using the same decoder as a loaded texture.
const webp = 'UklGRjwAAABXRUJQVlA4IDAAAADQAQCdASoBAAEAAgA0JaACdLoB+AADsAD+8MQL/yC5YXXI1/8gP+QH/ID/+PIAAAA=';
const jxl = '/woYkAEBtADzQxMAgAqVUcYNXs71fPmhw2LaxnWGttq2sISx2V4YJCScNNTl5pgju0GqkgQ=';

export const probeAssetImageFormats = async (): Promise<readonly string[]> => {
  const formats = await Promise.all(
    Object.entries({ webp, jxl }).map(async ([format, encoded]) => {
      try {
        const bytes = Uint8Array.from(atob(encoded), value => value.charCodeAt(0));
        const image = await decodeImageBlob(new Blob([bytes], { type: `image/${format}` }), new ObjectUrlPool());

        if ('close' in image) {
          image.close();
        }

        return format;
      } catch {
        return null;
      }
    }),
  );

  return [...defaultImageFormats, ...formats.filter(format => format !== null)];
};
