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
  const selector = (indices >>> 16) * 7;
  const colors = books.endpoints;
  output[offset] = checkedValue(colors[endpoint]) << 3;
  output[offset + 1] = checkedValue(colors[endpoint + 1]) << 3;
  output[offset + 2] = checkedValue(colors[endpoint + 2]) << 3;
  output[offset + 3] = (checkedValue(colors[endpoint + 3]) << 5) | (checkedValue(colors[endpoint + 3]) << 2) | 2;
  let low = 0;
  let high = 0;

  for (let y = 0; y < 4; y++) {
    const row = checkedValue(books.selectors[selector + y]);

    for (let x = 0; x < 4; x++) {
      const value = (row >>> (x * 2)) & 3;
      const encoded = value < 2 ? 3 - value : value - 2;
      low |= (encoded & 1) << (x * 4 + y);
      high |= (encoded >>> 1) << (x * 4 + y);
    }
  }

  output[offset + 4] = high >>> 8;
  output[offset + 5] = high;
  output[offset + 6] = low >>> 8;
  output[offset + 7] = low;
};

export const writeRgbaBlock = (
  output: Uint8Array,
  width: number,
  height: number,
  block: number,
  rgb: number,
  alpha: number | undefined,
  books: Etc1sCodebooks,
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

  for (let row = 0; row < Math.min(4, height - y); row++) {
    for (let column = 0; column < Math.min(4, width - x); column++) {
      const value = (checkedValue(books.selectors[selector + row]) >>> (column * 2)) & 3;
      const offset = ((y + row) * width + x + column) * 4;
      output[offset] = endpointColor(checkedValue(colors[endpoint]), intensity, value);
      output[offset + 1] = endpointColor(checkedValue(colors[endpoint + 1]), intensity, value);
      output[offset + 2] = endpointColor(checkedValue(colors[endpoint + 2]), intensity, value);
      output[offset + 3] =
        alpha === undefined
          ? 255
          : endpointColor(
              checkedValue(colors[alphaEndpoint + 1]),
              checkedValue(colors[alphaEndpoint + 3]),
              (checkedValue(books.selectors[alphaSelector + row]) >>> (column * 2)) & 3,
            );
    }
  }
};
