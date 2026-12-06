import { checkedValue } from './checkedValue';
// Adapted from the Apache-2.0 Basis Universal ETC1S reference; see README.md.
import { bc7Alpha, bc7Single, bc7Solutions } from './etc1sBc7Tables';
import { endpointColor } from './etc1sBlock';
import { type Etc1sCodebooks } from './Etc1sCodebooks';
import { bestRgbMapping, selectorMappings, selectorRange, setBlockBits } from './targetHelpers';

export const writeBc7Color = (output: Uint8Array, offset: number, indices: number, books: Etc1sCodebooks): void => {
  const endpoint = (indices & 0xffff) * 4;
  const selector = (indices >>> 16) * 7;
  const colors = books.endpoints;
  const selectors = books.selectors;
  const intensity = checkedValue(colors[endpoint + 3]);
  const low = checkedValue(selectors[selector + 4]);
  const high = checkedValue(selectors[selector + 5]);
  const count = checkedValue(selectors[selector + 6]);
  output.fill(0, offset, offset + 16);
  output[offset] = 32;
  setBlockBits(output, offset, 50, 255, 8);
  setBlockBits(output, offset, 58, 255, 8);

  if (count === 1) {
    for (let channel = 0; channel < 3; channel++) {
      const pair = checkedValue(bc7Single[endpointColor(checkedValue(colors[endpoint + channel]), intensity, low)]);
      setBlockBits(output, offset, 8 + channel * 14, pair >>> 8, 7);
      setBlockBits(output, offset, 15 + channel * 14, pair & 255, 7);
    }

    setBlockBits(output, offset, 66, 0x2aaaaaab, 31);

    return;
  }

  let mapping = 0;
  const firstSelector = checkedValue(selectors[selector]) & 3;
  let invert: number;
  const range = selectorRange(low, high) * 10;

  if (count === 2) {
    invert = firstSelector === low ? 0 : 3;

    for (let channel = 0; channel < 3; channel++) {
      const base = checkedValue(colors[endpoint + channel]);
      setBlockBits(output, offset, 8 + channel * 14, endpointColor(base, intensity, invert === 0 ? low : high) >>> 1, 7);
      setBlockBits(output, offset, 15 + channel * 14, endpointColor(base, intensity, invert === 0 ? high : low) >>> 1, 7);
    }
  } else {
    const r = (intensity * 32 + checkedValue(colors[endpoint])) * 60 + range;
    const g = (intensity * 32 + checkedValue(colors[endpoint + 1])) * 60 + range;
    const b = (intensity * 32 + checkedValue(colors[endpoint + 2])) * 60 + range;
    mapping = bestRgbMapping(bc7Solutions, bc7Solutions, r, g, b);
    invert = (checkedValue(selectorMappings[mapping * 4 + firstSelector]) & 2) === 0 ? 0 : 3;

    for (let channel = 0; channel < 3; channel++) {
      const position = (intensity * 32 + checkedValue(colors[endpoint + channel])) * 60 + range;
      const pair = checkedValue(bc7Solutions[position + mapping]);
      const first = pair & 255;
      const second = (pair >>> 8) & 255;
      setBlockBits(output, offset, 8 + channel * 14, invert === 0 ? first : second, 7);
      setBlockBits(output, offset, 15 + channel * 14, invert === 0 ? second : first, 7);
    }
  }

  let bit = 66;

  for (let pixel = 0; pixel < 16; pixel++) {
    const value = (checkedValue(selectors[selector + (pixel >>> 2)]) >>> ((pixel & 3) * 2)) & 3;
    let weight = value === low ? 0 : 3;

    if (count !== 2) {
      weight = checkedValue(selectorMappings[mapping * 4 + value]);
    }

    weight ^= invert;
    const width = pixel === 0 ? 1 : 2;
    setBlockBits(output, offset, bit, weight, width);
    bit += width;
  }
};

export const writeBc7Alpha = (output: Uint8Array, offset: number, indices: number | undefined, books: Etc1sCodebooks): void => {
  if (indices === undefined) {
    return;
  }

  const endpoint = (indices & 0xffff) * 4;
  const selector = (indices >>> 16) * 7;
  const base = checkedValue(books.endpoints[endpoint]);
  const intensity = checkedValue(books.endpoints[endpoint + 3]);
  const low = checkedValue(books.selectors[selector + 4]);
  const high = checkedValue(books.selectors[selector + 5]);
  const count = checkedValue(books.selectors[selector + 6]);

  if (count === 1) {
    const alpha = endpointColor(base, intensity, low);
    setBlockBits(output, offset, 50, alpha, 8);
    setBlockBits(output, offset, 58, alpha, 8);

    return;
  }

  let first: number;
  let second: number;
  let mapping: number;

  if (count === 2) {
    first = endpointColor(checkedValue(books.endpoints[endpoint + 1]), intensity, low);
    second = endpointColor(checkedValue(books.endpoints[endpoint + 1]), intensity, high);
    mapping = 3 << (high * 2);
  } else {
    const pair = checkedValue(bc7Alpha[(intensity * 32 + base) * 6 + selectorRange(low, high)]);
    first = pair & 255;
    second = (pair >>> 8) & 255;
    mapping = pair >>> 16;
  }

  if (((mapping >>> ((checkedValue(books.selectors[selector]) & 3) * 2)) & 2) !== 0) {
    const previous = first;
    first = second;
    second = previous;
    mapping ^= 255;
  }

  setBlockBits(output, offset, 50, first, 8);
  setBlockBits(output, offset, 58, second, 8);
  let bit = 97;

  for (let pixel = 0; pixel < 16; pixel++) {
    const value = (checkedValue(books.selectors[selector + (pixel >>> 2)]) >>> ((pixel & 3) * 2)) & 3;
    const width = pixel === 0 ? 1 : 2;
    setBlockBits(output, offset, bit, (mapping >>> (value * 2)) & 3, width);
    bit += width;
  }
};
