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

  for (let x = 0; x < 4; x++) {
    for (let y = 0; y < 4; y++) {
      const selectorValue = (checkedValue(books.selectors[selector + y]) >>> (x * 2)) & 3;
      const value = (mapping >>> (selectorValue * 3)) & 7;
      const firstBit = (x * 4 + y) * 3;

      for (let bit = 0; bit < 3; bit++) {
        const position = firstBit + bit;
        const index = offset + 2 + (position >>> 3);
        output[index] = checkedValue(output[index]) | (((value >>> (2 - bit)) & 1) << (7 - (position & 7)));
      }
    }
  }
};
