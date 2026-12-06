import { readFileSync } from 'node:fs';

import { describe, expect, test } from 'vitest';

import { UastcTranscoder } from '#assets/factories/basis/native/uastc/UastcTranscoder';

import { transcodeBasisReference } from './basis-reference';

// Independently declared format codes and field sizes; no native lookup table is used.
const codes = [
  [1, 4],
  [53, 6],
  [29, 5],
  [3, 5],
  [19, 5],
  [11, 5],
  [27, 5],
  [7, 5],
  [23, 5],
  [15, 5],
  [2, 3],
  [0, 2],
  [6, 3],
  [31, 5],
  [13, 5],
  [5, 7],
  [21, 6],
  [37, 6],
  [9, 4],
];
const hintLengths = [15, 15, 15, 15, 15, 15, 15, 15, 0, 23, 17, 17, 17, 23, 23, 23, 23, 23, 15];

const writeBits = (bytes: Uint8Array, bit: number, value: number, count: number): void => {
  for (let index = 0; index < count; index++) {
    const position = bit + index;
    const byte = position >>> 3;
    bytes[byte] = ((bytes[byte] ?? 0) & ~(1 << (position & 7))) | (((value >>> index) & 1) << (position & 7));
  }
};

const block = (mode: number, fill: number, variant: number): Uint8Array => {
  const bytes = new Uint8Array(16).fill(fill);
  const [code, length] = codes[mode];
  writeBits(bytes, 0, code, length);
  let partitions = 0;

  if (mode === 3) {
    partitions = 11;
  } else if (mode === 7) {
    partitions = 19;
  } else if ([2, 4, 9, 16].includes(mode)) {
    partitions = 30;
  }

  if (partitions > 0) {
    writeBits(bytes, length + hintLengths[mode], variant % partitions, mode === 3 ? 4 : 5);
  }

  return bytes;
};

const hintCorpus = (): Uint8Array => {
  const blocks: Uint8Array[] = [];

  for (let mode = 0; mode < 19; mode++) {
    const length = codes[mode][1];

    if (mode === 8) {
      // All possible byte values in each solid endpoint; other components alternate.
      for (let color = 0; color < 256; color++) {
        for (let channel = 0; channel < 4; channel++) {
          const bytes = block(mode, (color & 1) * 255, 0);
          writeBits(bytes, length + channel * 8, color, 8);
          blocks.push(bytes);
        }
      }

      continue;
    }

    const secondBcHint = ![10, 11, 12].includes(mode);
    const hasBias = secondBcHint;

    for (const fill of [0, 255, 85, 170]) {
      for (let hints = 0; hints < 4; hints++) {
        const bytes = block(mode, fill, hints);
        writeBits(bytes, length, hints, secondBcHint ? 2 : 1);
        blocks.push(bytes);
      }

      if (hasBias) {
        for (let bias = 0; bias < 32; bias++) {
          for (let orientation = 0; orientation < 4; orientation++) {
            const bytes = block(mode, fill, bias);
            writeBits(bytes, length + 2, orientation, 2);
            writeBits(bytes, length + 10, bias, 5);
            blocks.push(bytes);
          }
        }
      }
    }

    if (mode >= 9 && mode <= 17) {
      for (let alphaHint = 0; alphaHint < 256; alphaHint++) {
        // Alternating payloads create unequal alpha endpoints/weights as well as clamped extremes.
        const bytes = block(mode, alphaHint & 1 ? 170 : 85, alphaHint);
        writeBits(bytes, length + hintLengths[mode] - 8, alphaHint, 8);
        blocks.push(bytes);
      }
    }
  }

  const bytes = new Uint8Array(Math.ceil(blocks.length / 64) * 64 * 16);

  for (let index = 0; index < blocks.length; index++) {
    bytes.set(blocks[index], index * 16);
  }

  return bytes;
};

const container = (blocks: Uint8Array): Uint8Array => {
  const template = Uint8Array.from(readFileSync('test/fixtures/basis/uastc-alpha-linear.ktx2'));
  const header = new DataView(template.buffer);
  const dfd = template.subarray(header.getUint32(48, true), header.getUint32(48, true) + header.getUint32(52, true));
  const dataOffset = Math.ceil((104 + dfd.length) / 16) * 16;
  const bytes = new Uint8Array(dataOffset + blocks.length);
  bytes.set(template.subarray(0, 80));
  bytes.set(dfd, 104);
  bytes.set(blocks, dataOffset);
  const view = new DataView(bytes.buffer);

  for (const [offset, value] of [
    [20, 256],
    [24, blocks.length / 256],
    [40, 1],
    [44, 0],
    [48, 104],
    [56, 0],
    [60, 0],
    [64, 0],
    [68, 0],
    [72, 0],
    [76, 0],
    [80, dataOffset],
    [88, blocks.length],
    [96, blocks.length],
  ]) {
    view.setUint32(offset, value, true);
  }

  return bytes;
};

describe('independent UASTC boundary and hint review', () => {
  test.each([0, 1, 2, 3, 6, 10, 13])('target %i preserves extreme fields and every ETC bias/alpha hint', async target => {
    const blocks = hintCorpus();
    const expected = (await transcodeBasisReference(container(blocks), target))[0];
    const actual = new Uint8Array(expected.length);
    const scratch = new Uint8Array(64);
    const transcoder = new UastcTranscoder();
    const bytesPerBlock = target === 0 || target === 2 ? 8 : 16;

    for (let index = 0; index < blocks.length / 16; index++) {
      if (target === 13) {
        transcoder.transcodeBlock(blocks, index * 16, target, scratch, 0);

        for (let row = 0; row < 4; row++) {
          actual.set(scratch.subarray(row * 16, row * 16 + 16), ((Math.floor(index / 64) * 4 + row) * 256 + (index % 64) * 4) * 4);
        }
      } else {
        transcoder.transcodeBlock(blocks, index * 16, target, actual, index * bytesPerBlock);
      }
    }

    const difference = actual.findIndex((value, index) => value !== expected[index]);
    expect(difference, `target ${target}, first differing byte ${difference}`).toBe(-1);
  });

  test('input/output subviews, all invalid numeric offsets and unknown targets retain caller guards', () => {
    const transcoder = new UastcTranscoder();
    const encoded = block(8, 0, 0);
    writeBits(encoded, 5, 0x7f453123, 32);
    const storage = new Uint8Array(48).fill(0xa6);
    storage.set(encoded, 17);
    const source = storage.subarray(16, 34);
    const output = new Uint8Array(80).fill(0x5c);
    const expected = new Uint8Array(64);
    transcoder.transcodeBlock(encoded, 0, 13, expected, 0);
    transcoder.transcodeBlock(source, 1, 13, output.subarray(7, 73), 1);
    expect(output.subarray(8, 72)).toEqual(expected);
    expect(output.subarray(0, 8)).toEqual(new Uint8Array(8).fill(0x5c));
    expect(output.subarray(72)).toEqual(new Uint8Array(8).fill(0x5c));
    expect(storage.subarray(0, 17)).toEqual(new Uint8Array(17).fill(0xa6));
    expect(storage.subarray(33)).toEqual(new Uint8Array(15).fill(0xa6));

    for (const offset of [-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => transcoder.transcodeBlock(encoded, offset, 13, output, 0)).toThrow('Truncated');
      expect(() => transcoder.transcodeBlock(encoded, 0, 13, output, offset)).toThrow('too small');
    }

    for (const target of [-1, 4, 5, 7, 8, 9, 11, 12, 14, NaN, Infinity]) {
      expect(() => transcoder.transcodeBlock(encoded, 0, target, output, 0)).toThrow('Unsupported native UASTC target');
    }
  });

  test('reserved partitions in every family reject and recover before writing output', () => {
    const transcoder = new UastcTranscoder();

    for (const [mode, firstInvalid, count] of [
      [2, 30, 32],
      [4, 30, 32],
      [9, 30, 32],
      [16, 30, 32],
      [3, 11, 16],
      [7, 19, 32],
    ]) {
      for (let partition = firstInvalid; partition < count; partition++) {
        const encoded = block(mode, 170, 0);
        writeBits(encoded, codes[mode][1] + hintLengths[mode], partition, mode === 3 ? 4 : 5);

        for (const target of [0, 1, 2, 3, 6, 10, 13]) {
          const output = new Uint8Array(64).fill(0x6d);
          expect(() => transcoder.transcodeBlock(encoded, 0, target, output, 0)).toThrow('partition');
          expect(output).toEqual(new Uint8Array(64).fill(0x6d));
          transcoder.transcodeBlock(block(8, 0, 0), 0, target, output, 0);
        }
      }
    }
  });
});
