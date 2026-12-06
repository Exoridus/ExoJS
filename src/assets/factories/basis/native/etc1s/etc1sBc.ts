import { checkedValue } from './checkedValue';
import { bc1Nearest5, bc1Nearest6, bc1Single5, bc1Single6, bc1Solutions5, bc1Solutions6, bc3Alpha } from './etc1sBcTables';
// Adapted from the Apache-2.0 Basis Universal ETC1S reference; see README.md.
import { endpointColor } from './etc1sBlock';
import { type Etc1sCodebooks } from './Etc1sCodebooks';
import { bestRgbMapping, selectorMappings, selectorRange } from './targetHelpers';

const rawBc1Selectors = new Uint8Array([0, 2, 3, 1]);

const writeColors = (output: Uint8Array, offset: number, first: number, second: number): void => {
  output[offset] = first;
  output[offset + 1] = first >>> 8;
  output[offset + 2] = second;
  output[offset + 3] = second >>> 8;
};

const writeSolid = (
  output: Uint8Array,
  offset: number,
  r: number,
  g: number,
  b: number,
  intensity: number,
  low: number,
  threeColor: boolean,
): void => {
  const red = checkedValue(bc1Single5[endpointColor(r, intensity, low)]);
  const green = checkedValue(bc1Single6[endpointColor(g, intensity, low)]);
  const blue = checkedValue(bc1Single5[endpointColor(b, intensity, low)]);
  let first = ((red & 255) << 11) | ((green & 255) << 5) | (blue & 255);
  let second = ((red >>> 8) << 11) | ((green >>> 8) << 5) | (blue >>> 8);
  let mask = 0xaa;

  if (!threeColor && first === second) {
    mask = 0;

    if (second > 0) {
      second--;
    } else {
      first = 1;
      mask = 0x55;
    }
  }

  if (first < second) {
    const previous = first;
    first = second;
    second = previous;
    mask ^= 0x55;
  }

  writeColors(output, offset, first, second);
  output.fill(mask, offset + 4, offset + 8);
};

export const writeBc1Block = (output: Uint8Array, offset: number, indices: number, books: Etc1sCodebooks, threeColor: boolean): void => {
  const endpoint = (indices & 0xffff) * 4;
  const selector = (indices >>> 16) * 7;
  const colors = books.endpoints;
  const selectors = books.selectors;
  const r = checkedValue(colors[endpoint]);
  const g = checkedValue(colors[endpoint + 1]);
  const b = checkedValue(colors[endpoint + 2]);
  const intensity = checkedValue(colors[endpoint + 3]);
  const low = checkedValue(selectors[selector + 4]);
  const high = checkedValue(selectors[selector + 5]);

  if (low === high) {
    writeSolid(output, offset, r, g, b, intensity, low, threeColor);

    return;
  }

  if (intensity === 7 && checkedValue(selectors[selector + 6]) === 2 && low === 0 && high === 3) {
    let first =
      (checkedValue(bc1Nearest5[endpointColor(r, intensity, 0)]) << 11) |
      (checkedValue(bc1Nearest6[endpointColor(g, intensity, 0)]) << 5) |
      checkedValue(bc1Nearest5[endpointColor(b, intensity, 0)]);
    let second =
      (checkedValue(bc1Nearest5[endpointColor(r, intensity, 3)]) << 11) |
      (checkedValue(bc1Nearest6[endpointColor(g, intensity, 3)]) << 5) |
      checkedValue(bc1Nearest5[endpointColor(b, intensity, 3)]);
    let lowOutput = 0;
    let highOutput = 1;

    if (first === second) {
      if (second > 0) {
        second--;
        highOutput = 0;
      } else {
        first = 1;
        lowOutput = 1;
      }
    }

    if (first < second) {
      const previous = first;
      first = second;
      second = previous;
      lowOutput = 1;
      highOutput = 0;
    }

    writeColors(output, offset, first, second);

    for (let row = 0; row < 4; row++) {
      let bits = 0;

      for (let column = 0; column < 4; column++) {
        const value = (checkedValue(selectors[selector + row]) >>> (column * 2)) & 3;
        bits |= (value === 3 ? highOutput : lowOutput) << (column * 2);
      }

      output[offset + 4 + row] = bits;
    }

    return;
  }

  const range = selectorRange(low, high) * 10;
  const redOffset = (intensity * 32 + r) * 60 + range;
  const greenOffset = (intensity * 32 + g) * 60 + range;
  const blueOffset = (intensity * 32 + b) * 60 + range;
  const solutions5 = bc1Solutions5();
  const solutions6 = bc1Solutions6();
  const mapping = bestRgbMapping(solutions5, solutions6, redOffset, greenOffset, blueOffset);
  const red = checkedValue(solutions5[redOffset + mapping]);
  const green = checkedValue(solutions6[greenOffset + mapping]);
  const blue = checkedValue(solutions5[blueOffset + mapping]);
  let first = ((red & 255) << 11) | ((green & 255) << 5) | (blue & 255);
  let second = (((red >>> 8) & 255) << 11) | (((green >>> 8) & 255) << 5) | ((blue >>> 8) & 255);
  let invert = 0;

  if (first < second) {
    const previous = first;
    first = second;
    second = previous;
    invert = 1;
  }

  if (first === second) {
    let mask = 0;

    if (!threeColor) {
      if (second > 0) {
        second--;
      } else {
        first = 1;
        mask = 0x55;
      }
    }

    writeColors(output, offset, first, second);
    output.fill(mask, offset + 4, offset + 8);

    return;
  }

  writeColors(output, offset, first, second);
  writeMappedSelectors(output, offset, selectors, selector, mapping, invert);
};

/** Translates each ETC1S selector through one BC1 selector mapping, four pixels per output byte. */
const writeMappedSelectors = (
  output: Uint8Array,
  offset: number,
  selectors: Uint8Array,
  selector: number,
  mapping: number,
  invert: number,
): void => {
  const map = mapping * 4;
  const map0 = checkedValue(rawBc1Selectors[checkedValue(selectorMappings[map])]) ^ invert;
  const map1 = checkedValue(rawBc1Selectors[checkedValue(selectorMappings[map + 1])]) ^ invert;
  const map2 = checkedValue(rawBc1Selectors[checkedValue(selectorMappings[map + 2])]) ^ invert;
  const map3 = checkedValue(rawBc1Selectors[checkedValue(selectorMappings[map + 3])]) ^ invert;

  for (let row = 0; row < 4; row++) {
    const values = checkedValue(selectors[selector + row]);
    let bits = 0;

    for (let column = 0; column < 4; column++) {
      const value = (values >>> (column * 2)) & 3;
      let mapped = map3;

      if (value === 0) {
        mapped = map0;
      } else if (value === 1) {
        mapped = map1;
      } else if (value === 2) {
        mapped = map2;
      }

      bits |= mapped << (column * 2);
    }

    output[offset + 4 + row] = bits;
  }
};

export const writeBc3Alpha = (output: Uint8Array, offset: number, indices: number | undefined, books: Etc1sCodebooks): void => {
  if (indices === undefined) {
    output[offset] = 255;
    output[offset + 1] = 255;

    return;
  }

  const endpoint = (indices & 0xffff) * 4;
  const selector = (indices >>> 16) * 7;
  const colors = books.endpoints;
  const selectors = books.selectors;
  const base = checkedValue(colors[endpoint]);
  const intensity = checkedValue(colors[endpoint + 3]);
  const low = checkedValue(selectors[selector + 4]);
  const high = checkedValue(selectors[selector + 5]);
  let mapping: number;

  if (low === high) {
    const value = endpointColor(base, intensity, low);
    output[offset] = value;
    output[offset + 1] = value;

    return;
  }

  if (checkedValue(selectors[selector + 6]) === 2) {
    output[offset] = endpointColor(base, intensity, low);
    output[offset + 1] = endpointColor(base, intensity, high);
    mapping = 1 << (high * 3);
  } else {
    const entry = checkedValue(bc3Alpha[(intensity * 32 + base) * 4 + Math.min(selectorRange(low, high), 3)]);
    output[offset] = entry & 255;
    output[offset + 1] = (entry >>> 8) & 255;
    mapping = entry >>> 16;
  }

  // Sixteen 3-bit selectors, least significant first, in row-major pixel order:
  // pixels 0-7 form bytes 2-4 and pixels 8-15 bytes 5-7.
  let first = 0;
  let second = 0;

  for (let pixel = 0; pixel < 16; pixel++) {
    const value = (mapping >>> (((checkedValue(selectors[selector + (pixel >>> 2)]) >>> ((pixel & 3) * 2)) & 3) * 3)) & 7;

    if (pixel < 8) {
      first |= value << (pixel * 3);
    } else {
      second |= value << ((pixel - 8) * 3);
    }
  }

  output[offset + 2] = first;
  output[offset + 3] = first >>> 8;
  output[offset + 4] = first >>> 16;
  output[offset + 5] = second;
  output[offset + 6] = second >>> 8;
  output[offset + 7] = second >>> 16;
};
