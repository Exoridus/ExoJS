import { checkedValue } from './checkedValue';
// Adapted from the Apache-2.0 Basis Universal ETC1S reference; see README.md.
import { endpointColor } from './etc1sBlock';
import { type Etc1sCodebooks } from './Etc1sCodebooks';
import { eacAlpha } from './etc1sEacTables';
import { selectorRange } from './targetHelpers';

const constantSelectors = new Uint8Array([0x92, 0x49, 0x24, 0x92, 0x49, 0x24]);

export const writeEacAlpha = (output: Uint8Array, offset: number, indices: number | undefined, books: Etc1sCodebooks): void => {
  if (indices === undefined) {
    output[offset] = 255;
    output[offset + 1] = 0x1d;
    output.set(constantSelectors, offset + 2);

    return;
  }

  const endpoint = (indices & 0xffff) * 4;
  const selector = (indices >>> 16) * 7;
  const base = checkedValue(books.endpoints[endpoint]);
  const intensity = checkedValue(books.endpoints[endpoint + 3]);
  const low = checkedValue(books.selectors[selector + 4]);
  const high = checkedValue(books.selectors[selector + 5]);

  if (low === high) {
    output[offset] = endpointColor(base, intensity, low);
    output[offset + 1] = 0x1d;
    output.set(constantSelectors, offset + 2);

    return;
  }

  const range = selectorRange(low, high);
  const entry = checkedValue(eacAlpha[(intensity * 32 + base) * 4 + (range < 4 ? range : 0)]);
  const tableMultiplier = (entry >>> 8) & 255;
  const mapping = entry >>> 16;
  output[offset] = entry & 255;
  output[offset + 1] = (tableMultiplier >>> 4) | ((tableMultiplier & 15) << 4);

  // Sixteen 3-bit selectors, most significant first, in column-major pixel
  // order x * 4 + y: pixels 0-7 form the first 24 bits and 8-15 the second.
  let first = 0;
  let second = 0;

  for (let y = 0; y < 4; y++) {
    const row = checkedValue(books.selectors[selector + y]);

    for (let x = 0; x < 4; x++) {
      const value = (mapping >>> (((row >>> (x * 2)) & 3) * 3)) & 7;
      const pixel = x * 4 + y;

      if (pixel < 8) {
        first |= value << (21 - pixel * 3);
      } else {
        second |= value << (45 - pixel * 3);
      }
    }
  }

  output[offset + 2] = first >>> 16;
  output[offset + 3] = first >>> 8;
  output[offset + 4] = first;
  output[offset + 5] = second >>> 16;
  output[offset + 6] = second >>> 8;
  output[offset + 7] = second;
};
