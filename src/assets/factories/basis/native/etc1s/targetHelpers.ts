import { checkedValue } from './checkedValue';

// Adapted from the Apache-2.0 Basis Universal ETC1S reference; see README.md.
export const selectorMappings = new Uint8Array([
  0, 0, 1, 1, 0, 0, 1, 2, 0, 0, 1, 3, 0, 0, 2, 3, 0, 1, 1, 1, 0, 1, 2, 2, 0, 1, 2, 3, 0, 2, 3, 3, 1, 2, 2, 2, 1, 2, 3, 3,
]);
const selectorRanges = new Uint8Array([0, 5, 2, 0, 0, 0, 3, 1, 0, 0, 0, 4, 0, 0, 0, 0]);
export const selectorRange = (low: number, high: number): number => checkedValue(selectorRanges[low * 4 + high]);

export const bestRgbMapping = (tableR: Uint32Array, tableG: Uint32Array, r: number, g: number, b: number): number => {
  let best = 0;
  let error = Infinity;

  for (let mapping = 0; mapping < 10; mapping++) {
    const candidate =
      (checkedValue(tableR[r + mapping]) >>> 16) + (checkedValue(tableG[g + mapping]) >>> 16) + (checkedValue(tableR[b + mapping]) >>> 16);

    if (candidate < error) {
      error = candidate;
      best = mapping;
    }
  }

  return best;
};

/** Endian-independent bounded block writes, including overwrites by the BC7 chroma pass. */
export const setBlockBits = (output: Uint8Array, offset: number, bit: number, value: number, count: number): void => {
  while (count > 0) {
    const width = Math.min(count, 8 - (bit & 7));
    const mask = (1 << width) - 1;
    const index = offset + (bit >>> 3);
    output[index] = (checkedValue(output[index]) & ~(mask << (bit & 7))) | ((value & mask) << (bit & 7));
    value >>>= width;
    bit += width;
    count -= width;
  }
};

export const getBlockBits = (input: Uint8Array, offset: number, bit: number, count: number): number => {
  let value = 0;
  let shift = 0;

  while (count > 0) {
    const width = Math.min(count, 8 - (bit & 7));
    value |= ((checkedValue(input[offset + (bit >>> 3)]) >>> (bit & 7)) & ((1 << width) - 1)) << shift;
    shift += width;
    bit += width;
    count -= width;
  }

  return value >>> 0;
};
