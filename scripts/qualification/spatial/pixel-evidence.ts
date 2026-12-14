/** Decode the lossless RGB/RGBA screenshots emitted by Chromium, without a native image dependency. */
import assert from 'node:assert/strict';
import { inflateSync } from 'node:zlib';

export interface ScreenshotPixels {
  readonly width: number;
  readonly height: number;
  readonly rgb: Uint8Array;
}
export interface PixelComparison {
  readonly width: number;
  readonly height: number;
  readonly totalPixels: number;
  readonly differentPixels: number;
  readonly differentPixelsOverTwo: number;
  readonly maxChannelDifference: number;
  readonly rgbRootMeanSquareError: number;
  readonly fractionOverTwo: number;
}

const paeth = (left: number, above: number, upperLeft: number): number => {
  const predictor = left + above - upperLeft;
  const a = Math.abs(predictor - left);
  const b = Math.abs(predictor - above);
  const c = Math.abs(predictor - upperLeft);

  return a <= b && a <= c ? left : b <= c ? above : upperLeft;
};

export const decodeScreenshot = (png: Buffer): ScreenshotPixels => {
  assert(png.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])), 'Not a PNG screenshot.');
  let width = 0;
  let height = 0;
  let channels = 0;
  let ended = false;
  const parts: Buffer[] = [];

  for (let cursor = 8; cursor < png.length;) {
    assert(cursor + 12 <= png.length, 'Truncated PNG chunk.');
    const length = png.readUInt32BE(cursor);
    const name = png.toString('ascii', cursor + 4, cursor + 8);
    assert(cursor + length + 12 <= png.length, 'Truncated PNG payload.');
    const data = png.subarray(cursor + 8, cursor + 8 + length);
    cursor += length + 12;

    if (name === 'IHDR') {
      assert(
        length === 13 && data[8] === 8 && (data[9] === 2 || data[9] === 6) && data[10] === 0 && data[11] === 0 && data[12] === 0,
        'Screenshot must be non-interlaced, eight-bit RGB or RGBA.',
      );
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      channels = data[9] === 2 ? 3 : 4;
      assert(width > 0 && height > 0 && width * height <= 7680 * 4320, 'Invalid screenshot dimensions.');
    } else if (name === 'IDAT') {
      parts.push(data);
    } else if (name === 'IEND') {
      ended = true;
      break;
    }
  }

  assert(ended && channels !== 0 && parts.length > 0, 'Incomplete screenshot.');
  const stride = width * channels;
  const encoded = inflateSync(Buffer.concat(parts), { maxOutputLength: (stride + 1) * height });
  assert(encoded.length === (stride + 1) * height, 'Screenshot scanline length mismatch.');
  const rows = new Uint8Array(stride * height);

  for (let y = 0; y < height; y++) {
    const filter = encoded[y * (stride + 1)];
    assert(filter <= 4, 'Invalid PNG scanline filter.');

    for (let x = 0; x < stride; x++) {
      const left = x < channels ? 0 : rows[y * stride + x - channels];
      const above = y === 0 ? 0 : rows[(y - 1) * stride + x];
      const upperLeft = y === 0 || x < channels ? 0 : rows[(y - 1) * stride + x - channels];
      const value = encoded[y * (stride + 1) + x + 1];
      const predicted =
        filter === 0
          ? 0
          : filter === 1
            ? left
            : filter === 2
              ? above
              : filter === 3
                ? Math.floor((left + above) / 2)
                : paeth(left, above, upperLeft);
      rows[y * stride + x] = (value + predicted) & 255;
    }
  }

  const rgb = new Uint8Array(width * height * 3);

  for (let pixel = 0; pixel < width * height; pixel++) {
    for (let channel = 0; channel < 3; channel++) {
      rgb[pixel * 3 + channel] = rows[pixel * channels + channel];
    }

    if (channels === 4) {
      assert(rows[pixel * channels + 3] === 255, 'Qualification screenshots must be opaque.');
    }
  }

  return { width, height, rgb };
};

export const comparePixels = (a: ScreenshotPixels, b: ScreenshotPixels): PixelComparison => {
  assert(a.width === b.width && a.height === b.height, 'Image dimensions differ.');
  let differentPixels = 0;
  let differentPixelsOverTwo = 0;
  let maxChannelDifference = 0;
  let sumSquares = 0;

  for (let pixel = 0; pixel < a.width * a.height; pixel++) {
    let maximum = 0;

    for (let channel = 0; channel < 3; channel++) {
      const difference = Math.abs(a.rgb[pixel * 3 + channel] - b.rgb[pixel * 3 + channel]);
      maximum = Math.max(maximum, difference);
      sumSquares += difference * difference;
    }

    if (maximum > 0) {
      differentPixels++;
    }

    if (maximum > 2) {
      differentPixelsOverTwo++;
    }

    maxChannelDifference = Math.max(maxChannelDifference, maximum);
  }

  const totalPixels = a.width * a.height;

  return {
    width: a.width,
    height: a.height,
    totalPixels,
    differentPixels,
    differentPixelsOverTwo,
    maxChannelDifference,
    rgbRootMeanSquareError: Math.sqrt(sumSquares / (totalPixels * 3)),
    fractionOverTwo: differentPixelsOverTwo / totalPixels,
  };
};
