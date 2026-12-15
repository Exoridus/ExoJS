import { fail, GLTF_LIMITS } from './gltfData';

export interface GltfImagePayload {
  readonly bytes: ArrayBuffer;
  readonly mimeType: 'image/png' | 'image/jpeg';
  readonly width: number;
  readonly height: number;
  /** RGBA8 decoder output plus the complete mip chain, counted before invoking the browser decoder. */
  readonly decodedBytes: number;
}

const pngSignature = [137, 80, 78, 71, 13, 10, 26, 10] as const;
const jpegFrameMarkers = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);

const pngDimensions = (view: DataView, path: string): readonly [number, number] => {
  if (view.getUint32(8) !== 13 || view.getUint32(12) !== 0x49484452) {
    return fail(path, 'PNG requires its complete IHDR chunk first.');
  }

  return [view.getUint32(16), view.getUint32(20)];
};

const jpegDimensions = (bytes: Uint8Array, view: DataView, path: string): readonly [number, number] => {
  let offset = 2;

  while (offset < bytes.length) {
    if (bytes[offset++] !== 0xff) {
      return fail(path, 'JPEG has an invalid marker before its frame header.');
    }

    while (offset < bytes.length && bytes[offset] === 0xff) {
      offset++;
    }

    const marker = bytes[offset++];

    if (marker === undefined || [0xda, 0xd9, 0x00, 0xd8].includes(marker)) {
      return fail(path, 'JPEG is missing a bounded frame header before image data.');
    }

    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      continue;
    }

    if (offset + 2 > bytes.length) {
      return fail(path, 'JPEG has a truncated marker length.');
    }

    const length = view.getUint16(offset);

    if (length < 2 || length > bytes.length - offset) {
      return fail(path, 'JPEG marker length exceeds the encoded image.');
    }

    if (jpegFrameMarkers.has(marker)) {
      if (length < 8) {
        return fail(path, 'JPEG has a truncated frame header.');
      }

      return [view.getUint16(offset + 5), view.getUint16(offset + 3)];
    }

    offset += length;
  }

  return fail(path, 'JPEG is missing a bounded frame header before image data.');
};

const imageByteSize = (width: number, height: number, path: string): number => {
  if (width < 1 || height < 1 || width > GLTF_LIMITS.imageDimension || height > GLTF_LIMITS.imageDimension) {
    return fail(path, `image dimensions are zero, absent or exceed ${GLTF_LIMITS.imageDimension}.`, 'limit');
  }

  let decodedBytes = 0;

  for (let mipWidth = width, mipHeight = height; ; mipWidth = Math.max(1, mipWidth >> 1), mipHeight = Math.max(1, mipHeight >> 1)) {
    decodedBytes += mipWidth * mipHeight * 4;

    if (decodedBytes > GLTF_LIMITS.decodedBytes) {
      return fail(path, 'decoded image and mip chain exceed the model byte budget.', 'limit');
    }

    if (mipWidth === 1 && mipHeight === 1) {
      return decodedBytes;
    }
  }
};

/** Header preflight bounds browser image expansion. The browser remains responsible for complete raster decoding. */
export const readGltfImage = (source: ArrayBuffer, path: string, declaredMime?: string): GltfImagePayload => {
  const bytes = new Uint8Array(source);
  const view = new DataView(source);
  let mimeType: GltfImagePayload['mimeType'];
  let dimensions: readonly [number, number];

  if (bytes.length >= 33 && pngSignature.every((value, index) => bytes[index] === value)) {
    mimeType = 'image/png';
    dimensions = pngDimensions(view, path);
  } else if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    mimeType = 'image/jpeg';
    dimensions = jpegDimensions(bytes, view, path);
  } else {
    return fail(path, 'core glTF images must contain PNG or JPEG bytes.', 'unsupported');
  }

  if (declaredMime !== undefined && declaredMime !== mimeType) {
    return fail(path, 'declared image MIME type does not match the encoded bytes.');
  }

  const [width, height] = dimensions;

  return { bytes: source, mimeType, width, height, decodedBytes: imageByteSize(width, height, path) };
};
