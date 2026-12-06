import { readdirSync, readFileSync } from 'node:fs';
import { constants, zstdCompressSync, zstdDecompressSync } from 'node:zlib';

import { describe, expect, test } from 'vitest';

import { AssetDecodeError } from '#assets/AssetDecodeError';
import { NativeZstdDecoder } from '#assets/factories/basis/native/zstd/NativeZstdDecoder';
import { ZstdChecksum } from '#assets/factories/basis/native/zstd/ZstdChecksum';

const budget = 32 * 1024 * 1024;

const decode = (input: Uint8Array, size: number): Uint8Array => {
  const decoder = new NativeZstdDecoder(input, size, budget);
  let steps = 0;

  while (decoder.decodeNextBlock()) {
    if (++steps > input.length) {
      throw new Error('Zstandard decoder failed to make progress');
    }
  }

  return decoder.finish();
};

const compress = (input: Uint8Array, level = 3, checksum = true, contentSize = true): Uint8Array =>
  zstdCompressSync(input, {
    params: {
      [constants.ZSTD_c_compressionLevel]: level,
      [constants.ZSTD_c_checksumFlag]: Number(checksum),
      [constants.ZSTD_c_contentSizeFlag]: Number(contentSize),
    },
  });

const randomBytes = (size: number, seed = 0x1234_5678): Uint8Array => {
  const bytes = new Uint8Array(size);
  let state = seed;

  for (let index = 0; index < size; index++) {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    bytes[index] = state & 255;
  }

  return bytes;
};

const patternedBytes = (size: number): Uint8Array => {
  const bytes = randomBytes(size);

  for (let index = 0; index < size; index++) {
    bytes[index] = index % 129 < 97 ? ((index >>> 5) + index) & 31 : bytes[index]!;
  }

  return bytes;
};

const join = (...chunks: readonly Uint8Array[]): Uint8Array => {
  const output = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
  let offset = 0;

  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.length;
  }

  return output;
};

const compressedFrame = (body: readonly number[], outputSize = 64): Uint8Array => {
  const blockHeader = body.length * 8 + 5;

  return new Uint8Array([
    0x28,
    0xb5,
    0x2f,
    0xfd,
    0x20,
    outputSize,
    blockHeader & 255,
    (blockHeader >>> 8) & 255,
    blockHeader >>> 16,
    ...body,
  ]);
};

describe('native KTX2 Zstandard decoding', () => {
  test.each([0, 1, 15, 31, 32, 255, 256, 1024, 65536, 131072, 524289])('matches libzstd for %i bytes', size => {
    for (const input of [new Uint8Array(size).fill(17), randomBytes(size), patternedBytes(size)]) {
      const compressed = compress(input);
      expect(decode(compressed, input.length)).toEqual(input);
      expect(new Uint8Array(zstdDecompressSync(compressed))).toEqual(input);
    }
  });

  test.each([-5, 1, 6, 12, 19, 22])('decodes reference entropy choices at compression level %i', level => {
    const input = patternedBytes(262147);
    expect(decode(compress(input, level), input.length)).toEqual(input);
  });

  test.each([false, true])('supports absent content size and checksum=%s', checksum => {
    const input = patternedBytes(524287);
    expect(decode(compress(input, 3, checksum, false), input.length)).toEqual(input);
  });

  test('bounds each scheduling step to one decoded block', () => {
    const input = randomBytes(1048576);
    const decoder = new NativeZstdDecoder(compress(input), input.length, budget);
    expect(() => decoder.finish()).toThrow(AssetDecodeError);
    let blocks = 1;

    while (decoder.decodeNextBlock()) {
      blocks++;
    }

    expect(blocks).toBeGreaterThanOrEqual(8);
    expect(decoder.finish()).toEqual(input);
    expect(decoder.decodeNextBlock()).toBe(false);
  });

  test('validates checksums instead of accepting silent data corruption', () => {
    const input = randomBytes(2000);
    const compressed = compress(input);
    compressed[compressed.length - 1] = compressed[compressed.length - 1]! ^ 1;
    expect(() => decode(compressed, input.length)).toThrow(/checksum mismatch/);
  });

  test('matches libzstd XXH64 checksums across arbitrary incremental stripe boundaries', () => {
    for (let size = 0; size < 257; size++) {
      const input = randomBytes(size * 17, size + 1);
      const compressed = compress(input);
      const view = new DataView(compressed.buffer, compressed.byteOffset, compressed.byteLength);
      const expected = view.getUint32(compressed.byteLength - 4, true);
      const checksum = new ZstdChecksum();
      const stride = (size % 65) + 1;

      for (let offset = 0; offset < input.length; offset += stride) {
        checksum.update(input.subarray(offset, Math.min(offset + stride, input.length)));
      }

      expect(checksum.digest()).toBe(expected);
      expect(checksum.digest()).toBe(expected);
    }
  });

  test('rejects every truncation of a compressed checksum frame', () => {
    const input = patternedBytes(4096);
    const compressed = compress(input);

    for (let length = 0; length < compressed.length; length++) {
      expect(() => decode(compressed.subarray(0, length), input.length)).toThrow(AssetDecodeError);
    }
  });

  test('validates output size and declared allocation limits before decoding', () => {
    const input = patternedBytes(8192);
    const compressed = compress(input);
    expect(() => decode(compressed, input.length - 1)).toThrow(AssetDecodeError);
    expect(() => decode(compressed, input.length + 1)).toThrow(AssetDecodeError);
    expect(() => new NativeZstdDecoder(compressed, 8192, 4096)).toThrow(AssetDecodeError);
    expect(() => new NativeZstdDecoder(compressed, Number.NaN, budget)).toThrow(AssetDecodeError);
    expect(() => new NativeZstdDecoder(compressed, 2 ** 32, 2 ** 32)).toThrow(AssetDecodeError);
  });

  test('joins independent frames, skips metadata, and resets frame-local tables and checksums', () => {
    const first = patternedBytes(123456);
    const second = patternedBytes(234567);
    const metadata = new Uint8Array([0x5e, 0x2a, 0x4d, 0x18, 3, 0, 0, 0, 20, 30, 40]);
    const combined = join(metadata, compress(first), metadata, compress(new Uint8Array()), compress(second, 9, true, false), metadata);
    expect(decode(combined, first.length + second.length)).toEqual(join(first, second));
    expect(() => decode(metadata, 0)).toThrow(AssetDecodeError);
    expect(() => decode(join(compress(first), metadata.subarray(0, metadata.length - 1)), first.length)).toThrow(AssetDecodeError);
  });

  test('supports subarray input and interleaved decoder instances without shared state', () => {
    const first = patternedBytes(524288);
    const second = patternedBytes(700000);
    const compressed = compress(first);
    const padded = join(new Uint8Array(13), compressed, new Uint8Array(7));
    const a = new NativeZstdDecoder(padded.subarray(13, 13 + compressed.length), first.length, budget);
    const b = new NativeZstdDecoder(compress(second, 12), second.length, budget);
    let moreA = true;
    let moreB = true;

    while (moreA || moreB) {
      moreA = a.decodeNextBlock();
      moreB = b.decodeNextBlock();
    }

    expect(a.finish()).toEqual(first);
    expect(b.finish()).toEqual(second);
  });

  test('rejects oversized frame windows, content sizes, dictionaries and reserved fields', () => {
    const vectors = [
      new Uint8Array([0x28, 0xb5, 0x2f, 0xfd, 0, 255]),
      new Uint8Array([0x28, 0xb5, 0x2f, 0xfd, 0xe0, 0, 0, 0, 0, 1, 0, 0, 0]),
      new Uint8Array([0x28, 0xb5, 0x2f, 0xfd, 0x21, 1, 64]),
      new Uint8Array([0x28, 0xb5, 0x2f, 0xfd, 0x28, 64]),
      new Uint8Array([0x28, 0xb5, 0x2f, 0xfd, 0x20, 64, 7, 0, 0]),
    ];

    for (const vector of vectors) {
      expect(() => decode(vector, 64)).toThrow(AssetDecodeError);
    }
  });

  test('rejects corrupt entropy data and impossible match histories with bounded work', () => {
    const vectors = [
      compressedFrame([0, 1, 0x54, 255, 0, 0, 1]),
      compressedFrame([0, 1, 0x54, 0, 0, 255, 1]),
      compressedFrame([0, 1, 0x54, 0, 32, 0, 1]),
      compressedFrame([0, 1, 0x54, 0, 0, 0, 1]),
      compressedFrame([0, 1, 0xff, 1]),
      compressedFrame([0, 1, 0xa8, 255, 255, 255, 255]),
      compressedFrame([0, 255, 255, 255, 0]),
      compressedFrame([0, 1, 0, 0]),
      compressedFrame([3, 0, 0]),
      compressedFrame([0x12, 0, 1, 0, 0, 0, 0]),
    ];

    for (const vector of vectors) {
      expect(() => decode(vector, 64)).toThrow(AssetDecodeError);
    }
  });

  test('checks streamed output bounds without a frame content size', () => {
    const input = patternedBytes(524288);
    const compressed = compress(input, 3, false, false);
    expect(() => decode(compressed, 16)).toThrow(/output bound/);
    expect(() => decode(compressed, input.length - 1)).toThrow(/output bound/);
  });

  test('poisons only a failing decoder and leaves subsequent requests usable', () => {
    const broken = new NativeZstdDecoder(compressedFrame([0, 1, 0x54, 0, 0, 0, 1]), 64, budget);
    expect(() => broken.decodeNextBlock()).toThrow(AssetDecodeError);
    expect(() => broken.decodeNextBlock()).toThrow(/earlier error/);
    expect(() => broken.finish()).toThrow(AssetDecodeError);
    const input = patternedBytes(1024);
    expect(decode(compress(input), input.length)).toEqual(input);
  });

  test('deterministic malformed-input differential fuzzing never accepts incorrect pixels', () => {
    const input = patternedBytes(2048);
    const originals = [compress(input, 1, false), compress(input, 19, false)];
    const entropy = randomBytes(16000, 0x9e37_79b9);

    for (let iteration = 0; iteration < 4000; iteration++) {
      const original = originals[iteration & 1]!;
      const mutated = original.slice();
      const index = (entropy[iteration * 4]! | (entropy[iteration * 4 + 1]! << 8)) % mutated.length;
      mutated[index] = mutated[index]! ^ (1 << (entropy[iteration * 4 + 2]! & 7));
      let actual: Uint8Array;

      try {
        actual = decode(mutated, input.length);
      } catch (error) {
        expect(error).toBeInstanceOf(AssetDecodeError);
        continue;
      }

      const reference = zstdDecompressSync(mutated, { maxOutputLength: budget });
      expect(actual).toEqual(new Uint8Array(reference));
    }
  });

  test('matches libzstd on varied valid entropy distributions', () => {
    for (let iteration = 0; iteration < 128; iteration++) {
      const input = randomBytes(100 + iteration * 997, iteration + 1);
      const alphabet = 2 ** (iteration % 9);

      for (let index = 0; index < input.length; index++) {
        input[index] = input[index]! % alphabet;

        if (iteration & 1 && index % 257 > 193) {
          input[index] = input[index - 113]!;
        }
      }

      expect(decode(compress(input, (iteration % 19) + 1, (iteration & 2) === 0, (iteration & 4) === 0), input.length)).toEqual(input);
    }
  });

  test('inflates all authored levels in the original and expanded UASTC-Zstd corpus', () => {
    let files = 0;
    let levels = 0;

    for (const directory of ['basis/', 'basis-native/corpus/']) {
      const root = `test/fixtures/${directory}`;

      for (const filename of readdirSync(root).filter(name => name.endsWith('.ktx2'))) {
        const bytes = readFileSync(`${root}${filename}`);
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

        if (view.getUint32(44, true) !== 2) {
          continue;
        }

        files++;

        for (let level = 0; level < view.getUint32(40, true); level++) {
          const entry = 80 + level * 24;
          const offset = Number(view.getBigUint64(entry, true));
          const length = Number(view.getBigUint64(entry + 8, true));
          const expected = Number(view.getBigUint64(entry + 16, true));
          const compressed = bytes.subarray(offset, offset + length);
          expect(decode(compressed, expected)).toEqual(new Uint8Array(zstdDecompressSync(compressed)));
          levels++;
        }
      }
    }

    expect(files).toBeGreaterThanOrEqual(10);
    expect(levels).toBeGreaterThanOrEqual(42);
  });
});
