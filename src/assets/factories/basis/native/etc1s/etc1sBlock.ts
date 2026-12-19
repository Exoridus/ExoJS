import { checkedValue } from './checkedValue';
// Adapted from the Apache-2.0 Basis Universal ETC1S reference; see README.md.
import { type Etc1sCodebooks } from './Etc1sCodebooks';

export const intensityModifiers = new Int16Array([
  -8, -2, 2, 8, -17, -5, 5, 17, -29, -9, 9, 29, -42, -13, 13, 42, -60, -18, 18, 60, -80, -24, 24, 80, -106, -33, 33, 106, -183, -47, 47,
  183,
]);
export const endpointColor = (value: number, intensity: number, selector: number): number =>
  Math.max(0, Math.min(255, ((value << 3) | (value >>> 2)) + checkedValue(intensityModifiers[intensity * 4 + selector])));

export const writeEtc1Block = (output: Uint8Array, offset: number, indices: number, books: Etc1sCodebooks): void => {
  const endpoint = (indices & 0xffff) * 4;
  const colors = books.endpoints;
  output[offset] = checkedValue(colors[endpoint]) << 3;
  output[offset + 1] = checkedValue(colors[endpoint + 1]) << 3;
  output[offset + 2] = checkedValue(colors[endpoint + 2]) << 3;
  output[offset + 3] = (checkedValue(colors[endpoint + 3]) << 5) | (checkedValue(colors[endpoint + 3]) << 2) | 2;
  const words = checkedValue(books.etc1Selectors()[indices >>> 16]);
  output[offset + 4] = words >>> 24;
  output[offset + 5] = words >>> 16;
  output[offset + 6] = words >>> 8;
  output[offset + 7] = words;
};

export const writeRgbaBlock = (
  output: Uint8Array,
  width: number,
  height: number,
  block: number,
  rgb: number,
  alpha: number | undefined,
  books: Etc1sCodebooks,
  palette: Uint8Array,
  greenSlice = false,
): void => {
  const blockWidth = Math.ceil(width / 4);
  const x = (block % blockWidth) * 4;
  const y = Math.floor(block / blockWidth) * 4;
  const endpoint = (rgb & 0xffff) * 4;
  const selector = (rgb >>> 16) * 7;
  const alphaEndpoint = alpha === undefined ? 0 : (alpha & 0xffff) * 4;
  const alphaSelector = alpha === undefined ? 0 : (alpha >>> 16) * 7;
  const colors = books.endpoints;
  const intensity = checkedValue(colors[endpoint + 3]);

  // `palette` is caller-owned 16-byte scratch: four RGB selector colors, then four alpha values.
  for (let value = 0; value < 4; value++) {
    palette[value * 3] = endpointColor(checkedValue(colors[endpoint]), intensity, value);
    palette[value * 3 + 1] = endpointColor(checkedValue(colors[endpoint + 1]), intensity, value);
    palette[value * 3 + 2] = endpointColor(checkedValue(colors[endpoint + 2]), intensity, value);
  }

  if (alpha !== undefined) {
    for (let value = 0; value < 4; value++) {
      palette[12 + value] = endpointColor(checkedValue(colors[alphaEndpoint]), checkedValue(colors[alphaEndpoint + 3]), value);
    }
  }

  const rows = Math.min(4, height - y);
  const columns = Math.min(4, width - x);

  for (let row = 0; row < rows; row++) {
    const values = checkedValue(books.selectors[selector + row]);
    const alphaValues = alpha === undefined ? 0 : checkedValue(books.selectors[alphaSelector + row]);
    let offset = ((y + row) * width + x) * 4;

    for (let column = 0; column < columns; column++) {
      const color = ((values >>> (column * 2)) & 3) * 3;
      const second = alpha === undefined ? 255 : checkedValue(palette[12 + ((alphaValues >>> (column * 2)) & 3)]);
      output[offset] = checkedValue(palette[color]);
      output[offset + 1] = greenSlice ? second : checkedValue(palette[color + 1]);
      output[offset + 2] = greenSlice ? 0 : checkedValue(palette[color + 2]);
      output[offset + 3] = greenSlice ? 255 : second;
      offset += 4;
    }
  }
};
