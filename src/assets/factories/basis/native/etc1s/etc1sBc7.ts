// Adapted from the Apache-2.0 Basis Universal ETC1S reference; see README.md.
import { bc7Alpha, bc7Single, bc7Solutions } from './etc1sBc7Tables';
import { endpointColor } from './etc1sBlock';
import { type Etc1sCodebooks } from './Etc1sCodebooks';
import { bestRgbMapping, selectorMappings, selectorRange } from './targetHelpers';

/** Little-endian 32-bit block word; BC7 fields are assembled in four words and stored once. */
export const readBlockWord = (input: Uint8Array, offset: number): number =>
  input[offset]! | (input[offset + 1]! << 8) | (input[offset + 2]! << 16) | (input[offset + 3]! << 24);

export const writeBlockWord = (output: Uint8Array, offset: number, word: number): void => {
  output[offset] = word;
  output[offset + 1] = word >>> 8;
  output[offset + 2] = word >>> 16;
  output[offset + 3] = word >>> 24;
};

/**
 * Packs sixteen two-bit weights in BC7 index order: the anchor pixel keeps one
 * bit at position 0 and pixel p > 0 occupies bits 2p - 1 and 2p.
 */
const packWeights = (rows: number, map0: number, map1: number, map2: number, map3: number): number => {
  let packed = 0;

  for (let pixel = 0; pixel < 16; pixel++) {
    const value = (rows >>> (pixel * 2)) & 3;
    let weight = map3;

    if (value === 0) {
      weight = map0;
    } else if (value === 1) {
      weight = map1;
    } else if (value === 2) {
      weight = map2;
    }

    packed |= pixel === 0 ? weight & 1 : (weight & 3) << (pixel * 2 - 1);
  }

  return packed;
};

const selectorRows = (selectors: Uint8Array, selector: number): number =>
  selectors[selector]! | (selectors[selector + 1]! << 8) | (selectors[selector + 2]! << 16) | (selectors[selector + 3]! << 24);

/**
 * Writes one complete BC7 mode 5 block (rotation 0). Bit layout, least
 * significant first: mode 0-7, RGB endpoints 8-49, alpha endpoints 50-65,
 * color weights 66-96 and alpha weights 97-127.
 */
export const writeBc7Block = (output: Uint8Array, offset: number, rgb: number, alpha: number | undefined, books: Etc1sCodebooks): void => {
  writeBc7Color(output, offset, rgb, books);

  if (alpha !== undefined) {
    writeBc7Alpha(output, offset, alpha, books);
  }
};

/** Writes the mode, RGB endpoints and color weights, with opaque alpha endpoints and zero alpha weights. */
const writeBc7Color = (output: Uint8Array, offset: number, rgb: number, books: Etc1sCodebooks): void => {
  const colors = books.endpoints;
  const selectors = books.selectors;
  const endpoint = (rgb & 0xffff) * 4;
  const selector = (rgb >>> 16) * 7;
  const intensity = colors[endpoint + 3]!;
  const low = selectors[selector + 4]!;
  const high = selectors[selector + 5]!;
  const count = selectors[selector + 6]!;
  let r0: number;
  let r1: number;
  let g0: number;
  let g1: number;
  let b0: number;
  let b1: number;
  let weights: number;

  if (count === 1) {
    const red = bc7Single[endpointColor(colors[endpoint]!, intensity, low)]!;
    const green = bc7Single[endpointColor(colors[endpoint + 1]!, intensity, low)]!;
    const blue = bc7Single[endpointColor(colors[endpoint + 2]!, intensity, low)]!;
    r0 = red >>> 8;
    r1 = red;
    g0 = green >>> 8;
    g1 = green;
    b0 = blue >>> 8;
    b1 = blue;
    weights = 0x2aaaaaab;
  } else {
    const rows = selectorRows(selectors, selector);
    const firstSelector = rows & 3;

    if (count === 2) {
      const invert = firstSelector === low ? 0 : 3;
      const first = invert === 0 ? low : high;
      const second = invert === 0 ? high : low;
      r0 = endpointColor(colors[endpoint]!, intensity, first) >>> 1;
      r1 = endpointColor(colors[endpoint]!, intensity, second) >>> 1;
      g0 = endpointColor(colors[endpoint + 1]!, intensity, first) >>> 1;
      g1 = endpointColor(colors[endpoint + 1]!, intensity, second) >>> 1;
      b0 = endpointColor(colors[endpoint + 2]!, intensity, first) >>> 1;
      b1 = endpointColor(colors[endpoint + 2]!, intensity, second) >>> 1;
      const lowWeight = invert;
      const highWeight = 3 ^ invert;
      weights = packWeights(
        rows,
        low === 0 ? lowWeight : highWeight,
        low === 1 ? lowWeight : highWeight,
        low === 2 ? lowWeight : highWeight,
        low === 3 ? lowWeight : highWeight,
      );
    } else {
      const range = selectorRange(low, high) * 10;
      const r = (intensity * 32 + colors[endpoint]!) * 60 + range;
      const g = (intensity * 32 + colors[endpoint + 1]!) * 60 + range;
      const b = (intensity * 32 + colors[endpoint + 2]!) * 60 + range;
      const solutions = bc7Solutions();
      const mapping = bestRgbMapping(solutions, solutions, r, g, b);
      const map = mapping * 4;
      const invert = (selectorMappings[map + firstSelector]! & 2) === 0 ? 0 : 3;
      const red = solutions[r + mapping]!;
      const green = solutions[g + mapping]!;
      const blue = solutions[b + mapping]!;
      r0 = invert === 0 ? red : red >>> 8;
      r1 = invert === 0 ? red >>> 8 : red;
      g0 = invert === 0 ? green : green >>> 8;
      g1 = invert === 0 ? green >>> 8 : green;
      b0 = invert === 0 ? blue : blue >>> 8;
      b1 = invert === 0 ? blue >>> 8 : blue;
      weights = packWeights(
        rows,
        selectorMappings[map]! ^ invert,
        selectorMappings[map + 1]! ^ invert,
        selectorMappings[map + 2]! ^ invert,
        selectorMappings[map + 3]! ^ invert,
      );
    }
  }

  r0 &= 127;
  r1 &= 127;
  g0 &= 127;
  g1 &= 127;
  b0 &= 127;
  b1 &= 127;
  writeBlockWord(output, offset, 32 | (r0 << 8) | (r1 << 15) | (g0 << 22) | (g1 << 29));
  writeBlockWord(output, offset + 4, (g1 >>> 3) | (b0 << 4) | (b1 << 11) | (255 << 18) | (255 << 26));
  writeBlockWord(output, offset + 8, (255 >>> 6) | (weights << 2));
  writeBlockWord(output, offset + 12, weights >>> 30);
};

/** Overwrites the alpha endpoints (bits 50-65) and alpha weights (bits 97-127). */
const writeBc7Alpha = (output: Uint8Array, offset: number, alpha: number, books: Etc1sCodebooks): void => {
  const colors = books.endpoints;
  const selectors = books.selectors;
  const alphaEndpoint = (alpha & 0xffff) * 4;
  const alphaSelector = (alpha >>> 16) * 7;
  const base = colors[alphaEndpoint]!;
  const alphaIntensity = colors[alphaEndpoint + 3]!;
  const alphaLow = selectors[alphaSelector + 4]!;
  const alphaHigh = selectors[alphaSelector + 5]!;
  const alphaCount = selectors[alphaSelector + 6]!;
  let a0: number;
  let a1: number;
  let alphaWeights = 0;

  if (alphaCount === 1) {
    a0 = endpointColor(base, alphaIntensity, alphaLow);
    a1 = a0;
  } else {
    let mapping: number;

    if (alphaCount === 2) {
      a0 = endpointColor(colors[alphaEndpoint + 1]!, alphaIntensity, alphaLow);
      a1 = endpointColor(colors[alphaEndpoint + 1]!, alphaIntensity, alphaHigh);
      mapping = 3 << (alphaHigh * 2);
    } else {
      const pair = bc7Alpha[(alphaIntensity * 32 + base) * 6 + selectorRange(alphaLow, alphaHigh)]!;
      a0 = pair & 255;
      a1 = (pair >>> 8) & 255;
      mapping = pair >>> 16;
    }

    const rows = selectorRows(selectors, alphaSelector);

    if (((mapping >>> ((rows & 3) * 2)) & 2) !== 0) {
      const previous = a0;
      a0 = a1;
      a1 = previous;
      mapping ^= 255;
    }

    alphaWeights = packWeights(rows, mapping & 3, (mapping >>> 2) & 3, (mapping >>> 4) & 3, (mapping >>> 6) & 3);
  }

  a0 &= 255;
  a1 &= 255;
  writeBlockWord(output, offset + 4, (readBlockWord(output, offset + 4) & 0x3ffff) | (a0 << 18) | (a1 << 26));
  writeBlockWord(output, offset + 8, (readBlockWord(output, offset + 8) & ~3) | (a1 >>> 6));
  writeBlockWord(output, offset + 12, (readBlockWord(output, offset + 12) & 1) | (alphaWeights << 1));
};
