import { readFileSync } from 'node:fs';

import { describe, expect, test } from 'vitest';

import { AssetDecodeError } from '#assets/AssetDecodeError';
import { UastcTranscoder } from '#assets/factories/basis/native/uastc/UastcTranscoder';
import { parseKtx2Descriptor } from '#assets/factories/ktx2Descriptor';

import { transcodeBasisReference } from './basis-reference';

// Published UASTC mode code/length and hint lengths, deliberately independent of
// runtime tables. Random payloads exercise endpoints, weights and every partition.
const modes = [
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
const hints = [15, 15, 15, 15, 15, 15, 15, 15, 0, 23, 17, 17, 17, 23, 23, 23, 23, 23, 15];

const writeBits = (bytes: Uint8Array, offset: number, bit: number, value: number, count: number): void => {
  for (let index = 0; index < count; index++) {
    const position = bit + index;
    const byte = offset + (position >>> 3);
    const mask = 1 << (position & 7);
    bytes[byte] = (bytes[byte]! & ~mask) | (((value >>> index) & 1) << (position & 7));
  }
};

const blockCorpus = (): Uint8Array => {
  const bytes = new Uint8Array(19 * 128 * 16);
  let state = 0x13579bdf;

  for (let index = 0; index < bytes.length; index++) {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    bytes[index] = state >>> 24;
  }

  for (let mode = 0; mode < 19; mode++) {
    for (let variant = 0; variant < 128; variant++) {
      const offset = (mode * 128 + variant) * 16;
      const code = modes[mode]!;
      writeBits(bytes, offset, 0, code[0]!, code[1]!);
      const partitions = mode === 3 ? 11 : mode === 7 ? 19 : mode === 2 || mode === 4 || mode === 9 || mode === 16 ? 30 : 0;

      if (partitions > 0) {
        writeBits(bytes, offset, code[1]! + hints[mode]!, variant % partitions, mode === 3 ? 4 : 5);
      }
    }
  }

  return bytes;
};

const containerFor = (blocks: Uint8Array): Uint8Array => {
  const template = Uint8Array.from(readFileSync('test/fixtures/basis/uastc-alpha-linear.ktx2'));
  const original = new DataView(template.buffer);
  const dfdOffset = original.getUint32(48, true);
  const dfdSize = original.getUint32(52, true);
  const dataOffset = Math.ceil((104 + dfdSize) / 16) * 16;
  const bytes = new Uint8Array(dataOffset + blocks.length);
  const view = new DataView(bytes.buffer);
  bytes.set(template.subarray(0, 80));
  view.setUint32(20, 256, true);
  view.setUint32(24, (blocks.length / 16 / 64) * 4, true);
  view.setUint32(40, 1, true);
  view.setUint32(44, 0, true);
  view.setUint32(48, 104, true);
  view.setUint32(56, 0, true);
  view.setUint32(60, 0, true);
  view.setUint32(64, 0, true);
  view.setUint32(68, 0, true);
  view.setUint32(72, 0, true);
  view.setUint32(76, 0, true);
  view.setUint32(80, dataOffset, true);
  view.setUint32(88, blocks.length, true);
  view.setUint32(96, blocks.length, true);
  bytes.set(template.subarray(dfdOffset, dfdOffset + dfdSize), 104);
  bytes.set(blocks, dataOffset);

  return bytes;
};

const transcodeLevel = (blocks: Uint8Array, width: number, height: number, target: number): Uint8Array => {
  const transcoder = new UastcTranscoder();
  const blockBytes = target === 13 ? 64 : target === 0 || target === 2 ? 8 : 16;
  const output = new Uint8Array(target === 13 ? width * height * 4 : (blocks.length / 16) * blockBytes);
  const scratch = new Uint8Array(64);
  const blocksX = Math.ceil(width / 4);

  for (let block = 0; block < blocks.length / 16; block++) {
    if (target !== 13) {
      transcoder.transcodeBlock(blocks, block * 16, target, output, block * blockBytes);
      continue;
    }

    transcoder.transcodeBlock(blocks, block * 16, target, scratch, 0);
    const x = (block % blocksX) * 4;
    const y = Math.floor(block / blocksX) * 4;

    for (let row = 0; row < Math.min(4, height - y); row++) {
      output.set(scratch.subarray(row * 16, row * 16 + Math.min(4, width - x) * 4), ((y + row) * width + x) * 4);
    }
  }

  return output;
};

describe('native UASTC block conformance', () => {
  test.each([13, 10, 6, 0, 1, 2, 3])('all 19 modes and partitions match official target %i bytes', async target => {
    const blocks = blockCorpus();
    const container = containerFor(blocks);
    const expected = (await transcodeBasisReference(container, target))[0]!;
    const actual = transcodeLevel(blocks, 256, 152, target);

    for (let index = 0; index < actual.length; index++) {
      expect(actual[index], `target ${target}, output byte ${index}`).toBe(expected[index]);
    }
  });

  test.each(['gradient', 'detail', 'pixel-art', 'atlas', 'normal', 'transparent'])(
    '%s matches all target formats through every authored mip',
    async pattern => {
      const bytes = Uint8Array.from(readFileSync(`test/fixtures/basis-native/corpus/${pattern}-64x64-uastc.ktx2`));
      const descriptor = parseKtx2Descriptor(bytes.buffer, pattern);

      for (const target of [0, 1, 2, 3, 6, 10, 13]) {
        const expected = await transcodeBasisReference(bytes, target);

        for (let level = 0; level < descriptor.levelCount; level++) {
          const range = descriptor.levels[level]!;
          const blocks = bytes.subarray(range.offset, range.offset + range.length);
          const width = Math.max(1, descriptor.pixelWidth >>> level);
          const height = Math.max(1, descriptor.pixelHeight >>> level);
          expect(transcodeLevel(blocks, width, height, target), `${pattern}, target ${target}, mip ${level}`).toEqual(expected[level]);
        }
      }
    },
  );

  test.each(['uastc-opaque-linear', 'uastc-opaque-srgb', 'uastc-alpha-linear', 'uastc-alpha-srgb', 'uastc-alpha-srgb-odd'])(
    '%s keeps mip pixels and padding',
    async name => {
      const bytes = Uint8Array.from(readFileSync(`test/fixtures/basis/${name}.ktx2`));
      const descriptor = parseKtx2Descriptor(bytes.buffer, name);
      const expected = await transcodeBasisReference(bytes, 13);

      for (let level = 0; level < descriptor.levelCount; level++) {
        const range = descriptor.levels[level]!;
        const blocks = bytes.subarray(range.offset, range.offset + range.length);
        const width = Math.max(1, descriptor.pixelWidth >>> level);
        const height = Math.max(1, descriptor.pixelHeight >>> level);
        expect(transcodeLevel(blocks, width, height, 13)).toEqual(expected[level]);
      }
    },
  );

  test('rejects invalid mode, partition, source and destination ranges', () => {
    const transcoder = new UastcTranscoder();
    const bytes = new Uint8Array(16);
    const output = new Uint8Array(64);
    bytes[0] = 0x45;
    expect(() => transcoder.transcodeBlock(bytes, 0, 13, output, 0)).toThrow('mode');
    bytes[0] = 29;
    writeBits(bytes, 0, 20, 31, 5);
    expect(() => transcoder.transcodeBlock(bytes, 0, 13, output, 0)).toThrow('partition');
    expect(() => transcoder.transcodeBlock(bytes, -1, 13, output, 0)).toThrow('Truncated');
    expect(() => transcoder.transcodeBlock(bytes, 1, 13, output, 0)).toThrow('Truncated');
    expect(() => transcoder.transcodeBlock(bytes, 0, 13, output, 1)).toThrow('too small');
  });

  test('bounded deterministic fuzzing preserves destination guards and decoder recovery', () => {
    const transcoder = new UastcTranscoder();
    const source = new Uint8Array(16);
    const output = new Uint8Array(80).fill(0xa7);
    const valid = blockCorpus();
    const expected = new Uint8Array(64);
    transcoder.transcodeBlock(valid, 0, 13, expected, 0);
    let seed = 0xfedcba98;
    let rejected = 0;

    for (let iteration = 0; iteration < 4096; iteration++) {
      for (let index = 0; index < source.length; index++) {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        source[index] = seed >>> 24;
      }

      for (const target of [0, 1, 2, 3, 6, 10, 13]) {
        output.fill(0xa7);

        try {
          transcoder.transcodeBlock(source, 0, target, output, 8);
        } catch (error) {
          expect(error).toBeInstanceOf(AssetDecodeError);
          expect((error as Error).message).toMatch(/mode|partition/);
          rejected++;
        }

        const bytes = target === 13 ? 64 : target === 0 || target === 2 ? 8 : 16;
        expect(output.subarray(0, 8)).toEqual(new Uint8Array(8).fill(0xa7));
        expect(output.subarray(8 + bytes)).toEqual(new Uint8Array(72 - bytes).fill(0xa7));
      }
    }

    expect(rejected).toBeGreaterThan(0);
    transcoder.transcodeBlock(valid, 0, 13, output, 8);
    expect(output.subarray(8, 72)).toEqual(expected);
  });
});

describe('native UASTC strided RGBA8 output', () => {
  test('writes every mode straight into a row-major image exactly like contiguous block output', () => {
    const blocks = blockCorpus();
    const contiguous = new UastcTranscoder();
    const strided = new UastcTranscoder();
    const block = new Uint8Array(64);
    const rowStride = 7 * 4 * 4;
    const image = new Uint8Array(rowStride * 4);
    let compared = 0;

    for (let offset = 0; offset < blocks.length; offset += 16) {
      let expectedError: unknown;

      try {
        contiguous.transcodeBlock(blocks, offset, 13, block, 0);
      } catch (error) {
        expectedError = error;
      }

      image.fill(0xa5);
      const destination = 3 * 16;

      if (expectedError !== undefined) {
        expect(() => strided.transcodeBlock(blocks, offset, 13, image, destination, rowStride)).toThrow(AssetDecodeError);
        continue;
      }

      strided.transcodeBlock(blocks, offset, 13, image, destination, rowStride);

      for (let row = 0; row < 4; row++) {
        expect(image.subarray(row * rowStride + destination, row * rowStride + destination + 16)).toEqual(
          block.subarray(row * 16, row * 16 + 16),
        );
        expect(image.subarray(row * rowStride, row * rowStride + destination).every(value => value === 0xa5)).toBe(true);
      }

      compared++;
    }

    expect(compared).toBeGreaterThan(19 * 64);
  });

  test('rejects row strides narrower than a block and images too small for the last row', () => {
    const blocks = blockCorpus();
    const transcoder = new UastcTranscoder();
    expect(() => transcoder.transcodeBlock(blocks, 0, 13, new Uint8Array(256), 0, 12)).toThrow(AssetDecodeError);
    expect(() => transcoder.transcodeBlock(blocks, 0, 13, new Uint8Array(32 * 3 + 15), 0, 32)).toThrow(AssetDecodeError);
    expect(() => transcoder.transcodeBlock(blocks, 0, 13, new Uint8Array(32 * 3 + 16), 0, 32)).not.toThrow();
  });
});
