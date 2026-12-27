/**
 * Reads a picture and decodes it off the main thread. An image element would wait with the decoding
 * until its first use, and the frame that uses it would wait as well.
 */
export const picture = async (url: string): Promise<ImageBitmap> => {
  const response = await fetch(url);

  if (!response.ok) {
    throw new Error(`${url} answered ${response.status}.`);
  }

  return createImageBitmap(await response.blob(), {
    premultiplyAlpha: 'none',
    colorSpaceConversion: 'none',
  });
};
