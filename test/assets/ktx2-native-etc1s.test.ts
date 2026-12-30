import { readFileSync } from 'node:fs';

import { describe, expect, test } from 'vitest';

import { Etc1sTranscoder } from '#assets/factories/basis/native/etc1s/Etc1sTranscoder';
import { NativeBasisTranscoder } from '#assets/factories/basis/native/NativeBasisTranscoder';
import { parseKtx2Descriptor } from '#assets/factories/ktx2Descriptor';

import { transcodeBasisReference } from './basis-reference';

const files = ['etc1s-opaque-srgb', 'etc1s-opaque-linear', 'etc1s-alpha-srgb', 'etc1s-alpha-linear', 'etc1s-alpha-srgb-odd'];
const corpus = ['gradient', 'detail', 'pixel-art', 'atlas', 'normal', 'transparent'].flatMap(pattern => {
  const bytes = Uint8Array.from(readFileSync(`test/fixtures/basis-native/corpus/${pattern}-64x64-etc1s.ktx2`));
  const descriptor = parseKtx2Descriptor(bytes.buffer, pattern);
  const targets = descriptor.dfd.hasAlpha ? [1, 3, 6, 10, 13] : [0, 1, 2, 3, 6, 10, 13];

  return targets.map(target => ({ pattern, target }));
});

describe('native ETC1S differential conformance', () => {
  test('uses the indexed Red and Green slice offsets when their file order is reversed', async () => {
    const bytes = Uint8Array.from(readFileSync('test/fixtures/basis-channels/etc1s-rg.ktx2'));
    const reference = await new NativeBasisTranscoder(bytes.buffer).transcode(13);
    const header = new DataView(bytes.buffer);
    const level = header.getUint32(80, true);
    const imageDesc = header.getUint32(64, true) + 20;
    const red = header.getUint32(imageDesc + 4, true);
    const redLength = header.getUint32(imageDesc + 8, true);
    const green = header.getUint32(imageDesc + 12, true);
    const greenLength = header.getUint32(imageDesc + 16, true);
    const redBytes = bytes.slice(level + red, level + red + redLength);
    const greenBytes = bytes.slice(level + green, level + green + greenLength);
    bytes.set(greenBytes, level);
    bytes.set(redBytes, level + greenLength);
    header.setUint32(imageDesc + 4, greenLength, true);
    header.setUint32(imageDesc + 12, 0, true);

    expect(await new NativeBasisTranscoder(bytes.buffer).transcode(13)).toEqual(reference);
  });

  test.each(corpus)('$pattern corpus target $target is byte-exact', async ({ pattern, target }) => {
    const bytes = Uint8Array.from(readFileSync(`test/fixtures/basis-native/corpus/${pattern}-64x64-etc1s.ktx2`));
    const descriptor = parseKtx2Descriptor(bytes.buffer, pattern);

    const native = new Etc1sTranscoder(bytes, descriptor);

    while (!native.initializeBatch(3)) {
      /* Exercise resumable codebooks. */
    }

    const expected = await transcodeBasisReference(bytes, target);

    for (let level = 0; level < descriptor.levelCount; level++) {
      const result = native.startLevel(level, target);

      while (!result.nextBatch(1)) {
        /* Exercise row and prediction boundaries. */
      }

      expect(Buffer.from(result.data).equals(Buffer.from(expected[level])), `${pattern} level ${level} differs`).toBe(true);
    }
  });

  test.each(files.flatMap(name => (name.includes('opaque') ? [1, 2, 3, 6, 10] : [1, 3, 6, 10]).map(target => ({ name, target }))))(
    '$name target $target is byte-exact',
    async ({ name, target }) => {
      const bytes = Uint8Array.from(readFileSync(`test/fixtures/basis/${name}.ktx2`));
      const descriptor = parseKtx2Descriptor(bytes.buffer, name);
      const native = new Etc1sTranscoder(bytes, descriptor);

      while (!native.initializeBatch(3)) {
        /* Exercise resumable codebooks. */
      }

      const expected = await transcodeBasisReference(bytes, target);

      for (let level = 0; level < descriptor.levelCount; level++) {
        const result = native.startLevel(level, target);

        while (!result.nextBatch(1)) {
          /* Exercise row and prediction boundaries. */
        }

        expect(Buffer.from(result.data).equals(Buffer.from(expected[level])), `${name} level ${level} differs`).toBe(true);
      }
    },
  );
  test.each(files)('%s retains all authored RGBA pixels and mips', async name => {
    const bytes = Uint8Array.from(readFileSync(`test/fixtures/basis/${name}.ktx2`));
    const descriptor = parseKtx2Descriptor(bytes.buffer, name);
    const native = new Etc1sTranscoder(bytes, descriptor);

    while (!native.initializeBatch(3)) {
      /* Exercise resumable codebooks. */
    }

    const expected = await transcodeBasisReference(bytes, 13);

    for (let level = 0; level < descriptor.levelCount; level++) {
      const result = native.startLevel(level, 13);

      while (!result.nextBatch(1)) {
        /* Exercise row and prediction boundaries. */
      }

      expect(Buffer.from(result.data).equals(Buffer.from(expected[level])), `${name} level ${level} differs`).toBe(true);
    }
  });

  test.each(files.filter(name => name.includes('opaque')))('%s retains exact ETC1 blocks', async name => {
    const bytes = Uint8Array.from(readFileSync(`test/fixtures/basis/${name}.ktx2`));
    const descriptor = parseKtx2Descriptor(bytes.buffer, name);
    const native = new Etc1sTranscoder(bytes, descriptor);

    while (!native.initializeBatch()) {
      /* Finish codebooks. */
    }

    const expected = await transcodeBasisReference(bytes, 0);

    for (let level = 0; level < descriptor.levelCount; level++) {
      const result = native.startLevel(level, 0);

      while (!result.nextBatch(7)) {
        /* Finish blocks. */
      }

      expect(Buffer.from(result.data).equals(Buffer.from(expected[level])), `${name} level ${level} differs`).toBe(true);
    }
  });
});

// Independent ETC1 differential block decoding, without native codec helpers or lookup data.
const decodeEtc1 = (bytes: Uint8Array, width: number, height: number, stride: number): Uint8Array => {
  const output = new Uint8Array(width * height * 4);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const modifiers = [
    [2, 8],
    [5, 17],
    [9, 29],
    [13, 42],
    [18, 60],
    [24, 80],
    [33, 106],
    [47, 183],
  ];
  const blocksX = Math.ceil(width / 4);

  for (let block = 0; block < blocksX * Math.ceil(height / 4); block++) {
    const offset = block * stride + stride - 8;
    const endpoints = view.getUint32(offset, false);
    const indices = view.getUint32(offset + 4, false);
    expect(endpoints & 2).toBe(2);

    for (let y = 0; y < 4; y++) {
      for (let x = 0; x < 4; x++) {
        const imageX = (block % blocksX) * 4 + x;
        const imageY = Math.floor(block / blocksX) * 4 + y;

        if (imageX >= width || imageY >= height) {
          continue;
        }

        const second = (endpoints & 1) === 0 ? x >= 2 : y >= 2;
        const table = (endpoints >>> (second ? 2 : 5)) & 7;
        const index = x * 4 + y;
        const large = (indices >>> index) & 1;
        const negative = (indices >>> (index + 16)) & 1;
        const modifier = modifiers[table][large] * (negative === 0 ? 1 : -1);
        const pixel = (imageY * width + imageX) * 4;

        for (let channel = 0; channel < 3; channel++) {
          let component = (endpoints >>> (27 - channel * 8)) & 31;

          if (second) {
            const delta = (endpoints >>> (24 - channel * 8)) & 7;
            component += delta < 4 ? delta : delta - 8;
          }

          output[pixel + channel] = Math.min(255, Math.max(0, ((component << 3) | (component >>> 2)) + modifier));
        }

        output[pixel + 3] = 255;
      }
    }
  }

  return output;
};

describe('native ETC1S independent pixels and state ownership', () => {
  test.each([
    ...files.map(name => `test/fixtures/basis/${name}.ktx2`),
    ...['gradient', 'detail', 'pixel-art', 'atlas', 'normal', 'transparent'].map(
      pattern => `test/fixtures/basis-native/corpus/${pattern}-64x64-etc1s.ktx2`,
    ),
  ])('%s independently decodes ETC color blocks to the RGBA reference', path => {
    const bytes = Uint8Array.from(readFileSync(path));
    const descriptor = parseKtx2Descriptor(bytes.buffer, path);
    const native = new Etc1sTranscoder(bytes, descriptor);

    while (!native.initializeBatch(5)) {
      /* Bound palette processing. */
    }

    for (let level = 0; level < descriptor.levelCount; level++) {
      const compressed = native.startLevel(level, 1);
      const rgba = native.startLevel(level, 13);

      while (!compressed.nextBatch(3)) {
        /* Finish compressed blocks. */
      }

      while (!rgba.nextBatch(2)) {
        /* Finish independent output. */
      }

      const width = Math.max(1, descriptor.pixelWidth >>> level);
      const height = Math.max(1, descriptor.pixelHeight >>> level);
      const expected = rgba.data.slice();

      for (let alpha = 3; alpha < expected.length; alpha += 4) {
        expected[alpha] = 255;
      }

      expect(decodeEtc1(compressed.data, width, height, 16)).toEqual(expected);
    }
  });

  test('interleaves files and simultaneous authored-mip jobs without sharing mutable state', async () => {
    const inputs = files.map(name => {
      const bytes = Uint8Array.from(readFileSync(`test/fixtures/basis/${name}.ktx2`));
      const descriptor = parseKtx2Descriptor(bytes.buffer, name);

      return { bytes, descriptor, native: new Etc1sTranscoder(bytes, descriptor) };
    });
    const initializing = [...inputs];
    let iterations = 0;

    while (initializing.length > 0) {
      const input = initializing.shift();

      if (input === undefined) {
        throw new Error('Missing interleaved fixture.');
      }

      if (!input.native.initializeBatch(1)) {
        initializing.push(input);
      }

      expect(++iterations).toBeLessThan(10000);
    }

    const jobs = [];

    for (const input of inputs) {
      for (const target of [6, 10, 13]) {
        const reference = await transcodeBasisReference(input.bytes, target);

        for (let level = 0; level < input.descriptor.levelCount; level++) {
          jobs.push({ level: input.native.startLevel(level, target), reference: reference[level] });
        }
      }
    }

    const pending = [...jobs];
    iterations = 0;

    while (pending.length > 0) {
      const job = pending.shift();

      if (job === undefined) {
        throw new Error('Missing interleaved job.');
      }

      if (!job.level.nextBatch(1)) {
        pending.push(job);
      }

      expect(++iterations).toBeLessThan(10000);
    }

    for (const job of jobs) {
      expect(job.level.data).toEqual(job.reference);
      expect(job.level.nextBatch(1)).toBe(true);
    }
  });

  test('requires initialization, compatible alpha targets and bounded positive batch sizes', () => {
    const bytes = Uint8Array.from(readFileSync('test/fixtures/basis/etc1s-alpha-srgb-odd.ktx2'));
    const native = new Etc1sTranscoder(bytes, parseKtx2Descriptor(bytes.buffer, 'alpha contract'));
    expect(() => native.startLevel(0, 13)).toThrow('initialized');

    for (const count of [0, -1, 0.5, 65537, Infinity, NaN]) {
      expect(() => native.initializeBatch(count)).toThrow('batch size');
    }

    while (!native.initializeBatch(1)) {
      /* Finish codebooks. */
    }

    for (const target of [0, 2]) {
      expect(() => native.startLevel(0, target)).toThrow('alpha-capable');
    }

    for (const level of [-1, 100, 0.5, NaN]) {
      expect(() => native.startLevel(level, 13)).toThrow('valid mip');
    }

    expect(() => native.startLevel(0, 99)).toThrow('not implemented');
    const job = native.startLevel(0, 13);

    for (const count of [0, -1, 0.5, 65537, Infinity, NaN]) {
      expect(() => job.nextBatch(count)).toThrow('batch size');
    }
  });
});
