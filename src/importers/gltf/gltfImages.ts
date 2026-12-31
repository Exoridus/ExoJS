import { isKtx2, type Ktx2Descriptor, parseKtx2Descriptor } from '#assets/factories/ktx2Descriptor';

import { avifDimensions } from './gltfAvif';
import { fail, GLTF_LIMITS } from './gltfData';

export type GltfImageMime = 'image/png' | 'image/jpeg' | 'image/webp' | 'image/ktx2' | 'image/avif';

export interface GltfImagePayload {
  readonly bytes: ArrayBuffer;
  readonly mimeType: GltfImageMime;
  readonly ktx2: Ktx2Descriptor | undefined;
  readonly width: number;
  readonly height: number;
  /** RGBA8 decoder output plus the complete mip chain, counted before invoking the browser decoder. */
  readonly decodedBytes: number;
}

const pngSignature = [137, 80, 78, 71, 13, 10, 26, 10] as const;
const jpegFrameMarkers = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);

const rasterProbes = {
  webp: 'UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=',
  avif: 'AAAAHGZ0eXBhdmlmAAAAAGF2aWZtaWYxbWlhZgAAANZtZXRhAAAAAAAAACFoZGxyAAAAAAAAAABwaWN0AAAAAAAAAAAAAAAAAAAAAA5waXRtAAAAAAABAAAAImlsb2MAAAAAREAAAQABAAAAAAD6AAEAAAAAAAAAHgAAACNpaW5mAAAAAAABAAAAFWluZmUCAAAAAAEAAGF2MDEAAAAAVmlwcnAAAAA4aXBjbwAAAAxhdjFDgQAMAAAAABRpc3BlAAAAAAAAAAQAAAAEAAAAEHBpeGkAAAAAAwgICAAAABZpcG1hAAAAAAAAAAEAAQOBAgMAAAAmbWRhdBIACggYBH2CAhoNCDIQEAAAAAfIJStHAzeaiQ2e7w==',
};
const rasterSupport = new WeakMap<typeof createImageBitmap, Map<string, Promise<boolean>>>();

export const supportsGltfRaster = (mimeType: 'image/webp' | 'image/avif'): Promise<boolean> => {
  if (typeof createImageBitmap !== 'function') {
    return Promise.resolve(false);
  }

  const decoder = createImageBitmap;
  const formats = rasterSupport.get(decoder) ?? new Map<string, Promise<boolean>>();
  const cached = formats.get(mimeType);

  if (cached !== undefined) {
    return cached;
  }

  const bytes = Uint8Array.from(atob(mimeType === 'image/webp' ? rasterProbes.webp : rasterProbes.avif), char => char.charCodeAt(0));
  const result = Promise.resolve()
    .then(() => decoder(new Blob([bytes], { type: mimeType }), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' }))
    .then(
      bitmap => {
        bitmap.close();

        return true;
      },
      () => false,
    );
  formats.set(mimeType, result);
  rasterSupport.set(decoder, formats);

  return result;
};

const webpFrameDimensions = (view: DataView, start: number, length: number, lossless: boolean, path: string): readonly [number, number] => {
  if (lossless && length >= 5 && view.getUint8(start) === 0x2f) {
    const packed = view.getUint32(start + 1, true);

    return [(packed & 0x3fff) + 1, ((packed >>> 14) & 0x3fff) + 1];
  }

  if (!lossless && length >= 10 && (view.getUint32(start + 2) & 0xffffff) === 0x9d012a) {
    return [view.getUint16(start + 6, true) & 0x3fff, view.getUint16(start + 8, true) & 0x3fff];
  }

  return fail(path, 'WebP has an invalid frame header.');
};

const webpDimensions = (view: DataView, path: string): readonly [number, number] => {
  if (view.getUint32(4, true) !== view.byteLength - 8) {
    return fail(path, 'WebP RIFF length does not match the encoded image.');
  }

  let canvas: readonly [number, number] | undefined;
  let frame: readonly [number, number] | undefined;

  for (let offset = 12; offset < view.byteLength;) {
    if (view.byteLength - offset < 8) {
      return fail(path, 'WebP has a truncated chunk header.');
    }

    const tag = view.getUint32(offset);
    const length = view.getUint32(offset + 4, true);
    const start = offset + 8;
    const end = start + length + (length % 2);

    if (end > view.byteLength) {
      return fail(path, 'WebP chunk exceeds the encoded image.');
    }

    if (tag === 0x56503858) {
      // VP8X
      if (length !== 10 || offset !== 12 || (view.getUint8(start) & 2) !== 0) {
        return fail(path, 'glTF WebP requires a static VP8X canvas as the first chunk.');
      }

      canvas = [(view.getUint32(start + 3, true) >>> 8) + 1, (view.getUint32(start + 6, true) >>> 8) + 1];
    } else if (tag === 0x56503820 || tag === 0x5650384c) {
      // VP8 or VP8L
      if (frame !== undefined) {
        return fail(path, 'glTF WebP requires one image frame.');
      }

      frame = webpFrameDimensions(view, start, length, tag === 0x5650384c, path);
    } else if (tag === 0x414e494d || tag === 0x414e4d46) {
      // ANIM or ANMF
      return fail(path, 'animated WebP is unsupported for glTF material textures.', 'unsupported');
    }

    offset = end;
  }

  if (frame === undefined || (canvas !== undefined && (canvas[0] !== frame[0] || canvas[1] !== frame[1]))) {
    return fail(path, 'WebP frame dimensions must match its canvas.');
  }

  return frame;
};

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
  let ktx2: Ktx2Descriptor | undefined;

  if (bytes.length >= 33 && pngSignature.every((value, index) => bytes[index] === value)) {
    mimeType = 'image/png';
    dimensions = pngDimensions(view, path);
  } else if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    mimeType = 'image/jpeg';
    dimensions = jpegDimensions(bytes, view, path);
  } else if (bytes.length >= 20 && view.getUint32(0) === 0x52494646 && view.getUint32(8) === 0x57454250) {
    mimeType = 'image/webp';
    dimensions = webpDimensions(view, path);
  } else if (bytes.length >= 16 && view.getUint32(4) === 0x66747970) {
    mimeType = 'image/avif';
    dimensions = avifDimensions(view, path);
  } else if (isKtx2(bytes)) {
    mimeType = 'image/ktx2';
    ktx2 = parseKtx2Descriptor(source, path);
    dimensions = [ktx2.pixelWidth, ktx2.pixelHeight];

    if (ktx2.universal === undefined || ktx2.pixelWidth % 4 !== 0 || ktx2.pixelHeight % 4 !== 0 || ktx2.dfd.flags !== 0) {
      return fail(path, 'KHR_texture_basisu requires straight-alpha Basis data with dimensions divisible by four.');
    }
  } else {
    return fail(path, 'image bytes must contain PNG, JPEG, WebP, AVIF or Basis KTX2.', 'unsupported');
  }

  if (declaredMime !== undefined && declaredMime !== mimeType) {
    return fail(path, 'declared image MIME type does not match the encoded bytes.');
  }

  const [width, height] = dimensions;

  return { bytes: source, mimeType, ktx2, width, height, decodedBytes: imageByteSize(width, height, path) };
};
