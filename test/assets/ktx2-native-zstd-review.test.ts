import { zstdDecompressSync } from 'node:zlib';

import { describe, expect, test } from 'vitest';

import { AssetDecodeError } from '#assets/AssetDecodeError';
import { NativeZstdDecoder } from '#assets/factories/basis/native/zstd/NativeZstdDecoder';

const join = (...chunks: readonly Uint8Array[]): Uint8Array => {
  const output = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
  let offset = 0;

  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.length;
  }

  return output;
};

// Independently authored RFC 8878 frames, without runtime codec tables or an encoder.
const block = (body: Uint8Array, compressed: boolean, last: boolean): Uint8Array => {
  const header = body.length * 8 + (compressed ? 4 : 0) + Number(last);

  return join(new Uint8Array([header & 255, (header >>> 8) & 255, header >>> 16]), body);
};

const frame = (size: number, ...blocks: readonly Uint8Array[]): Uint8Array => {
  const header = new Uint8Array([0x28, 0xb5, 0x2f, 0xfd, 0xa0, size & 255, (size >>> 8) & 255, (size >>> 16) & 255, size >>> 24]);

  return join(header, ...blocks);
};

const sequence = (literals: Uint8Array, offsetValue: number, matchCode: number, matchExtra = 0, matchBits = 0): Uint8Array => {
  const offsetBits = Math.floor(Math.log2(offsetValue));
  const offsetExtra = offsetValue - 2 ** offsetBits;
  const bitCount = offsetBits + matchBits;
  const stream = new Uint8Array(Math.ceil((bitCount + 1) / 8));

  // The decoder consumes the offset before the match, from the end of the stream.
  for (let bit = 0; bit < bitCount; bit++) {
    const value = bit < matchBits ? Math.floor(matchExtra / 2 ** bit) : Math.floor(offsetExtra / 2 ** (bit - matchBits));
    stream[bit >>> 3] = stream[bit >>> 3]! | ((value & 1) << (bit & 7));
  }

  stream[bitCount >>> 3] = stream[bitCount >>> 3]! | (1 << (bitCount & 7));

  return join(new Uint8Array([literals.length * 8]), literals, new Uint8Array([1, 0x54, literals.length, offsetBits, matchCode]), stream);
};

const decode = (input: Uint8Array, expected: number): Uint8Array => {
  const decoder = new NativeZstdDecoder(input, expected, 256 * 1024 * 1024);
  let steps = 0;

  while (decoder.decodeNextBlock()) {
    if (++steps > input.length) {
      throw new Error('Zstandard review vector did not make input progress.');
    }
  }

  return decoder.finish();
};

const assertBoth = (compressed: Uint8Array, expected: Uint8Array): void => {
  expect(new Uint8Array(zstdDecompressSync(compressed))).toEqual(expected);
  expect(decode(compressed, expected.length)).toEqual(expected);
};

describe('independent Zstandard format review vectors', () => {
  test('copies a non-power-of-two overlapping match across the raw/compressed block boundary', () => {
    const history = new Uint8Array([65, 66, 67]);
    const encoded = frame(35, block(history, false, false), block(sequence(new Uint8Array(), 6, 29), true, true));
    const expected = Uint8Array.from({ length: 35 }, (_, index) => history[index % 3]!);
    assertBoth(encoded, expected);
  });

  test('copies overlapping matches across the short and long copy-length boundary', () => {
    const history = Uint8Array.from({ length: 40 }, (_, index) => 65 + ((index * 7) % 26));

    for (let distance = 1; distance <= 40; distance++) {
      // Match codes 28..31 encode lengths 31..34 without extra bits.
      for (let matchCode = 28; matchCode <= 31; matchCode++) {
        const length = matchCode + 3;
        const literals = new Uint8Array([90, 91, 92]);
        const encoded = frame(
          history.length + literals.length + length,
          block(history, false, false),
          block(sequence(literals, distance + 3, matchCode), true, true),
        );
        const expected = new Uint8Array(history.length + literals.length + length);
        expected.set(history);
        expected.set(literals, history.length);

        for (let index = history.length + literals.length; index < expected.length; index++) {
          expected[index] = expected[index - distance]!;
        }

        assertBoth(encoded, expected);
      }
    }
  });

  test('expands one legal maximum-size block with a distance-one overlapping match', () => {
    // Match code 52 has baseline 65539 and 16 extra bits, giving a 131071-byte match.
    const encoded = frame(131072, block(sequence(new Uint8Array([0x6d]), 1, 52, 65532, 16), true, true));
    assertBoth(encoded, new Uint8Array(131072).fill(0x6d));
  });

  test('applies the zero-literal repeat-offset shift and rotation across compressed blocks', () => {
    const history = new Uint8Array([65, 66, 67, 68, 69, 70, 71, 72]);
    const encoded = frame(
      32,
      block(history, false, false),
      block(sequence(new Uint8Array(), 1, 9), true, false),
      block(sequence(new Uint8Array(), 3, 9), true, true),
    );
    const expected = Uint8Array.from(new TextEncoder().encode('ABCDEFGHEFGHEFGHEFGHFGHFGHFGHFGH'));
    assertBoth(encoded, expected);
  });

  test('cannot read an earlier concatenated frame as match history', () => {
    const first = frame(3, block(new Uint8Array([65, 66, 67]), false, true));
    const second = frame(32, block(sequence(new Uint8Array(), 6, 29), true, true));
    const encoded = join(first, second);
    // Node's one-shot decoder can stop after the first frame of a concatenation.
    // Use it on the invalid frame directly and test the full sequence in our decoder.
    expect(() => zstdDecompressSync(second)).toThrow();
    expect(decode(join(first, first), 6)).toEqual(new Uint8Array([65, 66, 67, 65, 66, 67]));
    expect(() => decode(encoded, 35)).toThrow(/frame history/);
  });

  test('rejects full-width offset values without signed 32-bit wrapping', () => {
    for (const offset of [2 ** 28, 2 ** 31, 2 ** 32 - 1]) {
      const encoded = frame(64, block(sequence(new Uint8Array([77]), offset, 0), true, true));
      expect(() => zstdDecompressSync(encoded)).toThrow();
      expect(() => decode(encoded, 64)).toThrow(/frame history/);
    }
  });

  test('rejects a block beyond its declared frame content size before continuing to another block', () => {
    // A non-single-segment frame may declare a one-byte content size with a 128 KiB
    // window. Its first, non-final RLE block contradicts that frame declaration.
    const encoded = new Uint8Array([0x28, 0xb5, 0x2f, 0xfd, 0x80, 0x38, 1, 0, 0, 0, 2, 0, 0x10, 77, 1, 0, 0]);
    expect(() => zstdDecompressSync(encoded)).toThrow();
    const decoder = new NativeZstdDecoder(encoded, 131072, 131072);
    expect(() => decoder.decodeNextBlock()).toThrow(AssetDecodeError);
    expect(() => decoder.finish()).toThrow(AssetDecodeError);
  });

  test('independently decodes a two-symbol Huffman table and rejects stream underflow or excess bits', () => {
    // One explicit weight 1 implies a second weight 1: the codes are simply 0 and 1.
    const stream = new Uint8Array([0x69, 0x3c, 0x5a, 0xc3, 0x96, 0xa5, 0x87, 0x1e, 1]);
    const compressedSize = stream.length + 2;
    const literalHeader = 2 + 64 * 16 + compressedSize * 16384;
    const body = join(
      new Uint8Array([literalHeader & 255, (literalHeader >>> 8) & 255, literalHeader >>> 16, 128, 16]),
      stream,
      new Uint8Array([0]),
    );
    const expected = Uint8Array.from({ length: 64 }, (_, index) => (stream[(63 - index) >>> 3]! >>> ((63 - index) & 7)) & 1);
    assertBoth(frame(64, block(body, true, true)), expected);

    for (const endMarker of [0, 2, 128]) {
      const corrupt = body.slice();
      corrupt[corrupt.length - 2] = endMarker;
      const encoded = frame(64, block(corrupt, true, true));
      expect(() => zstdDecompressSync(encoded)).toThrow();
      expect(() => decode(encoded, 64)).toThrow(AssetDecodeError);
    }
  });
});
