export const defaultImageFormats = Object.freeze(['png', 'jpg', 'jpeg', 'gif']);

// A 1x1 WebP decoded locally, using the same decoder as a loaded texture.
const webp = 'UklGRjwAAABXRUJQVlA4IDAAAADQAQCdASoBAAEAAgA0JaACdLoB+AADsAD+8MQL/yC5YXXI1/8gP+QH/ID/+PIAAAA=';
const jxl = '/woYkAEBtADzQxMAgAqVUcYNXs71fPmhw2LaxnWGttq2sISx2V4YJCScNNTl5pgju0GqkgQ=';

export const probeAssetImageFormats = async (): Promise<readonly string[]> => {
  if (typeof createImageBitmap !== 'function') {
    return defaultImageFormats;
  }

  const formats = await Promise.all(
    Object.entries({ webp, jxl }).map(async ([format, encoded]) => {
      try {
        const bytes = Uint8Array.from(atob(encoded), value => value.charCodeAt(0));
        const bitmap = await createImageBitmap(new Blob([bytes], { type: `image/${format}` }));
        const supported = bitmap.width > 0 && bitmap.height > 0;
        bitmap.close();

        return supported ? format : null;
      } catch {
        return null;
      }
    }),
  );

  return [...defaultImageFormats, ...formats.filter(format => format !== null)];
};
