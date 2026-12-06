import { describe, expect, test } from 'vitest';

import { sourceMipChain } from '../qualification/native-basis/sourceMipChain';

describe('native lab original source mip reference', () => {
  test('averages sRGB colors in linear light and alpha linearly', () => {
    const data = new Uint8Array([0, 0, 0, 0, 255, 255, 255, 255]);
    const levels = sourceMipChain(data, 2, 1, true);
    expect(levels[0].data).toBe(data);
    expect([...levels[1].data]).toEqual([188, 188, 188, 128]);
  });
  test('keeps numeric channels linear', () => {
    const levels = sourceMipChain(new Uint8Array([0, 0, 0, 0, 255, 255, 255, 255]), 2, 1, false);
    expect([...levels[1].data]).toEqual([128, 128, 128, 128]);
  });
  test('includes all samples at odd edges without generating an extra level', () => {
    const data = new Uint8Array(7 * 3 * 4).fill(100);
    const levels = sourceMipChain(data, 7, 3, false);
    expect(levels.map(({ width, height }) => [width, height])).toEqual([
      [7, 3],
      [3, 1],
      [1, 1],
    ]);
    expect(levels.every(level => level.data.every(value => value === 100))).toBe(true);
  });
  test('rejects contradictory pixel extents before allocation', () => {
    expect(() => sourceMipChain(new Uint8Array(4), 2, 2, true)).toThrow(/dimensions/);
    expect(() => sourceMipChain(new Uint8Array(4), 1.5, 1, true)).toThrow(/dimensions/);
  });
});
