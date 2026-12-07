import { readFileSync } from 'node:fs';

import { describe, expect, test } from 'vitest';

import { loadBasisReference, transcodeBasisReference } from './basis-reference';

describe('Basis differential oracle', () => {
  test('initializes once and decodes all authored mips through the shipped reference', async () => {
    expect(await loadBasisReference()).toBe(await loadBasisReference());
    const input = readFileSync('test/fixtures/basis/uastc-alpha-linear.ktx2');
    const levels = await transcodeBasisReference(input, 13);
    expect(levels.map(level => level.length)).toEqual([28 * 12 * 4, 14 * 6 * 4, 7 * 3 * 4, 3 * 4, 4]);
    expect(Array.from(levels[0]!.subarray(0, 4))).toEqual([128, 64, 32, 128]);
  });

  test.each([0, 1, 2, 3, 6, 10, 13])('preserves target %i output across independent files', async target => {
    const input = readFileSync('test/fixtures/basis/etc1s-alpha-linear.ktx2');
    const first = await transcodeBasisReference(input, target);
    const second = await transcodeBasisReference(input, target);
    expect(first).toEqual(second);
    expect(first[0]!.buffer).not.toBe(second[0]!.buffer);
  });
});
