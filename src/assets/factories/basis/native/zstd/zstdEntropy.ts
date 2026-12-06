/*
 * FSE and Huffman algorithms adapted from fzstd, Copyright (c) 2020 Arjun Barrett (MIT).
 * See LICENSE-fzstd.txt and README.md. Changes include checked bit consumption,
 * bounded entropy-table construction and validation of every decoded symbol.
 */
import { failZstd, readZstdBits, readZstdEntry, requireZstdBytes, ZstdReverseBits } from './zstdBits';

export interface ZstdFseTable {
  readonly accuracy: number;
  readonly symbols: Uint8Array;
  readonly bits: Uint8Array;
  readonly next: Uint16Array;
}

/** Each entry packs `symbol << 4 | codeLength`; a zero code length marks an invalid state. */
export interface ZstdHuffmanTable {
  readonly accuracy: number;
  readonly entries: Uint16Array;
}

export const readZstdFseTable = (
  data: Uint8Array,
  offset: number,
  maxAccuracy: number,
  maxSymbol: number,
): { offset: number; table: ZstdFseTable } => {
  requireZstdBytes(data, offset, 1);
  const accuracy = (readZstdEntry(data, offset) & 15) + 5;

  if (accuracy > maxAccuracy) {
    return failZstd('FSE accuracy exceeds the format limit');
  }

  const size = 1 << accuracy;
  const frequencies = new Int16Array(maxSymbol + 1);
  const symbols = new Uint8Array(size);
  const bits = new Uint8Array(size);
  const next = new Uint16Array(size);
  const states = new Uint16Array(maxSymbol + 1);
  let position = offset * 8 + 4;
  let remaining = size;
  let symbol = -1;
  let highThreshold = size;

  const read = (count: number): number => {
    if (position + count > data.length * 8) {
      return failZstd('truncated FSE distribution');
    }

    const value = readZstdBits(data, position, count);
    position += count;

    return value;
  };

  while (symbol < maxSymbol && remaining > 0) {
    const width = 31 - Math.clz32(remaining + 1);
    const threshold = 2 ** (width + 1) - remaining - 2;
    let value = read(width);

    if (value >= threshold) {
      value += read(1) * 2 ** width;

      if (value >= 2 ** width) {
        value -= threshold;
      }
    }

    value--;
    frequencies[++symbol] = value;

    if (value === -1) {
      remaining--;
      symbols[--highThreshold] = symbol;
    } else {
      remaining -= value;
    }

    if (remaining < 0) {
      return failZstd('oversubscribed FSE distribution');
    }

    if (value === 0) {
      let repeat: number;

      do {
        repeat = read(2);
        symbol += repeat;

        if (symbol > maxSymbol) {
          return failZstd('FSE zero run exceeds the alphabet');
        }
      } while (repeat === 3);
    }
  }

  if (remaining !== 0) {
    return failZstd('incomplete FSE distribution');
  }

  const step = (size >>> 1) + (size >>> 3) + 3;
  const mask = size - 1;
  let spread = 0;

  for (let current = 0; current <= symbol; current++) {
    const frequency = readZstdEntry(frequencies, current);
    states[current] = Math.abs(frequency);

    for (let count = 0; count < frequency; count++) {
      symbols[spread] = current;

      do {
        spread = (spread + step) & mask;
      } while (spread >= highThreshold);
    }
  }

  if (spread !== 0) {
    return failZstd('invalid FSE symbol spread');
  }

  for (let index = 0; index < size; index++) {
    const current = readZstdEntry(symbols, index);
    const state = readZstdEntry(states, current);
    states[current] = state + 1;
    const count = accuracy - (31 - Math.clz32(state));
    bits[index] = count;
    next[index] = (state << count) - size;
  }

  return { offset: Math.ceil(position / 8), table: { accuracy, symbols, bits, next } };
};

const readHuffmanWeights = (data: Uint8Array, offset: number): { offset: number; count: number; weights: Uint8Array } => {
  requireZstdBytes(data, offset, 1);
  const header = readZstdEntry(data, offset++);
  const weights = new Uint8Array(256);
  let count = 0;

  if (header < 128) {
    requireZstdBytes(data, offset, header);
    const end = offset + header;
    const description = readZstdFseTable(data.subarray(0, end), offset, 6, 12);
    const reader = new ZstdReverseBits(data.subarray(description.offset, end));
    const table = description.table;
    let first = reader.read(table.accuracy);
    let second = reader.read(table.accuracy);

    // Two interleaved FSE states. The final state of each stream is a symbol too.
    for (;;) {
      if (count >= 255) {
        return failZstd('Huffman weights exceed the alphabet');
      }

      weights[count++] = readZstdEntry(table.symbols, first);
      const firstBits = readZstdEntry(table.bits, first);

      if (reader.position < firstBits) {
        if (count >= 255) {
          return failZstd('Huffman weights exceed the alphabet');
        }

        weights[count++] = readZstdEntry(table.symbols, second);
        break;
      }

      first = readZstdEntry(table.next, first) + reader.read(firstBits);

      if (count >= 255) {
        return failZstd('Huffman weights exceed the alphabet');
      }

      weights[count++] = readZstdEntry(table.symbols, second);
      const secondBits = readZstdEntry(table.bits, second);

      if (reader.position < secondBits) {
        if (count >= 255) {
          return failZstd('Huffman weights exceed the alphabet');
        }

        weights[count++] = readZstdEntry(table.symbols, first);
        break;
      }

      second = readZstdEntry(table.next, second) + reader.read(secondBits);
    }

    offset = end;
  } else {
    count = header - 127;
    requireZstdBytes(data, offset, Math.ceil(count / 2));

    for (let index = 0; index < count; index++) {
      const packed = readZstdEntry(data, offset + (index >>> 1));
      weights[index] = index & 1 ? packed & 15 : packed >>> 4;
    }

    offset += Math.ceil(count / 2);
  }

  return { offset, count, weights };
};

export const readZstdHuffmanTable = (data: Uint8Array, offset: number): { offset: number; table: ZstdHuffmanTable } => {
  const decoded = readHuffmanWeights(data, offset);
  const weights = decoded.weights;
  let count = decoded.count;
  offset = decoded.offset;
  let sum = 0;

  for (let index = 0; index < count; index++) {
    const weight = readZstdEntry(weights, index);

    if (weight > 11) {
      return failZstd('Huffman weight exceeds the format limit');
    }

    sum += weight === 0 ? 0 : 1 << (weight - 1);
  }

  if (sum === 0) {
    return failZstd('empty Huffman tree');
  }

  const accuracy = 32 - Math.clz32(sum);
  const size = 1 << accuracy;
  const remainder = size - sum;

  if (accuracy > 11 || (remainder & (remainder - 1)) !== 0) {
    return failZstd('invalid Huffman tree weight sum');
  }

  weights[count++] = 32 - Math.clz32(remainder);
  const ranks = new Uint16Array(12);
  const starts = new Uint16Array(12);
  const entries = new Uint16Array(size);

  for (let index = 0; index < count; index++) {
    const weight = readZstdEntry(weights, index);
    const length = weight === 0 ? 0 : accuracy + 1 - weight;
    weights[index] = length;
    ranks[length] = readZstdEntry(ranks, length) + 1;
  }

  // At least two symbols occupy the deepest rank; its count must be even.
  if (readZstdEntry(ranks, accuracy) < 2 || (readZstdEntry(ranks, accuracy) & 1) !== 0) {
    return failZstd('invalid Huffman terminal rank');
  }

  for (let length = accuracy; length > 0; length--) {
    const start = readZstdEntry(starts, length);
    const end = start + readZstdEntry(ranks, length) * 2 ** (accuracy - length);
    starts[length - 1] = end;
  }

  if (starts[0] !== size) {
    return failZstd('incomplete Huffman tree');
  }

  for (let symbol = 0; symbol < count; symbol++) {
    const length = readZstdEntry(weights, symbol);

    if (length !== 0) {
      const start = readZstdEntry(starts, length);
      const end = start + 2 ** (accuracy - length);
      entries.fill((symbol << 4) | length, start, end);
      starts[length] = end;
    }
  }

  return { offset, table: { accuracy, entries } };
};

export const decodeZstdHuffman = (data: Uint8Array, output: Uint8Array, table: ZstdHuffmanTable): void => {
  const reader = new ZstdReverseBits(data);
  const { accuracy, entries } = table;
  const mask = (1 << accuracy) - 1;
  const length = output.length;
  let position = reader.position;
  let index = 0;

  // Two symbols per 32-bit load while at least 32 unconsumed bits remain. With
  // byte = floor((position - 25) / 8), the word holds 25..32 unconsumed bits,
  // enough for two codes of at most 11 bits, and byte + 3 never exceeds the
  // final input byte because the end marker lies in that byte. The remaining
  // low bits use the checked, zero-padded reader below.
  while (position >= 32 && index + 1 < length) {
    const byte = (position - 25) >>> 3;
    const word = data[byte]! | (data[byte + 1]! << 8) | (data[byte + 2]! << 16) | (data[byte + 3]! << 24);
    let available = position - byte * 8;
    let entry = entries[(word >>> (available - accuracy)) & mask]!;
    let count = entry & 15;

    if (count === 0) {
      failZstd('invalid Huffman code');
    }

    output[index++] = entry >>> 4;
    available -= count;
    entry = entries[(word >>> (available - accuracy)) & mask]!;
    count = entry & 15;

    if (count === 0) {
      failZstd('invalid Huffman code');
    }

    output[index++] = entry >>> 4;
    position = byte * 8 + available - count;
  }

  reader.position = position;

  for (; index < length; index++) {
    const entry = readZstdEntry(entries, reader.peekPadded(accuracy));
    const count = entry & 15;

    if (count === 0) {
      failZstd('invalid Huffman code');
    }

    output[index] = entry >>> 4;
    reader.read(count);
  }

  if (reader.position !== 0) {
    failZstd('Huffman stream has excess bits');
  }
};

// RFC 8878 predefined sequence distributions, in their compact FSE representation.
export const zstdDefaultLiteralLengths = readZstdFseTable(
  new Uint8Array([81, 16, 99, 140, 49, 198, 24, 99, 12, 33, 196, 24, 99, 102, 102, 134, 70, 146, 4, 0]),
  0,
  6,
  35,
).table;
export const zstdDefaultMatchLengths = readZstdFseTable(
  new Uint8Array([33, 20, 196, 24, 99, 140, 33, 132, 16, 66, 8, 33, 132, 16, 66, 8, 33, 68, 68, 68, 68, 68, 68, 68, 68, 36, 9, 0, 0]),
  0,
  6,
  52,
).table;
export const zstdDefaultOffsets = readZstdFseTable(
  new Uint8Array([32, 132, 16, 66, 102, 70, 68, 68, 68, 68, 36, 73, 2, 0]),
  0,
  5,
  31,
).table;

export const zstdLiteralLengthBits = new Uint8Array([
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 3, 3, 4, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16,
]);
export const zstdMatchLengthBits = new Uint8Array([
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 3, 3, 4, 4, 5, 7, 8, 9,
  10, 11, 12, 13, 14, 15, 16,
]);

const baselines = (bits: Uint8Array, initial: number): Uint32Array => {
  const result = new Uint32Array(bits.length);
  let value = initial;

  for (let index = 0; index < bits.length; index++) {
    result[index] = value;
    value += 2 ** readZstdEntry(bits, index);
  }

  return result;
};

export const zstdLiteralLengthBase = baselines(zstdLiteralLengthBits, 0);
export const zstdMatchLengthBase = baselines(zstdMatchLengthBits, 3);
