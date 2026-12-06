/**
 * ASTC packing adapted from Basis Universal, Copyright (C) 2019-2026 Binomial LLC.
 * SPDX-License-Identifier: Apache-2.0
 * Changes: endian-independent TypeScript writes and caller-owned scratch data.
 */
import { endpointRanges, quintEncoding, tritEncoding } from './tables';

const tritWidths = new Uint8Array([2, 2, 1, 2, 1]);
const quintWidths = new Uint8Array([3, 2, 2]);

export interface AstcBlockEncoding {
  readonly modeBits: number;
  readonly subsets: number;
  readonly partitionSeed: number;
  readonly cem: number;
  readonly endpointRange: number;
  readonly endpoints: Uint8Array;
  readonly weightBits: number;
  readonly weights: Uint8Array;
  readonly planes: number;
  readonly componentSelector: number;
}

/**
 * Sequential little-endian bit writer for one 16-byte block. Fields must be
 * written in ascending bit order; bits that are never written become zero.
 */
export class BlockBitWriter {
  private _destination: Uint8Array = new Uint8Array(0);
  private _offset = 0;
  private _end = 0;
  private _accumulator = 0;
  private _bits = 0;

  public begin(destination: Uint8Array, offset: number): void {
    this._destination = destination;
    this._offset = offset;
    this._end = offset + 16;
    this._accumulator = 0;
    this._bits = 0;
  }

  /** Appends the low `count` bits of `value`; `count` is at most 24. */
  public write(value: number, count: number): void {
    this._accumulator |= (value & ((1 << count) - 1)) << this._bits;
    this._bits += count;

    while (this._bits >= 8) {
      this._destination[this._offset++] = this._accumulator;
      this._accumulator >>>= 8;
      this._bits -= 8;
    }
  }

  public finish(): void {
    while (this._offset < this._end) {
      this._destination[this._offset++] = this._accumulator;
      this._accumulator = 0;
    }
  }
}

/** Writes at most 24 bits; the caller has validated the complete 16-byte destination. */
export const writeBlockBits = (destination: Uint8Array, offset: number, bit: number, value: number, count: number): number => {
  const end = bit + count;

  while (count > 0) {
    const width = Math.min(count, 8 - (bit & 7));
    const index = offset + (bit >>> 3);
    destination[index] = destination[index]! | ((value & ((1 << width) - 1)) << (bit & 7));
    value >>>= width;
    bit += width;
    count -= width;
  }

  return end;
};

export const packAstcSolid = (destination: Uint8Array, offset: number, rgba: Uint8Array): void => {
  destination.fill(255, offset, offset + 8);
  destination[offset] = 252;
  destination[offset + 1] = 253;

  for (let channel = 0; channel < 4; channel++) {
    destination[offset + 8 + channel * 2] = rgba[channel]!;
    destination[offset + 9 + channel * 2] = rgba[channel]!;
  }
};

const reversedBytes = Uint8Array.from({ length: 256 }, (_, value) => {
  let reversed = 0;

  for (let bit = 0; bit < 8; bit++) {
    reversed |= ((value >>> bit) & 1) << (7 - bit);
  }

  return reversed;
});

/** Reverses the bit order of a 32-bit word. */
export const reverseBits32 = (value: number): number =>
  ((reversedBytes[value & 255]! << 24) |
    (reversedBytes[(value >>> 8) & 255]! << 16) |
    (reversedBytes[(value >>> 16) & 255]! << 8) |
    reversedBytes[value >>> 24]!) >>>
  0;

/** ASTC bounded integer sequence encoding, including truncated final bundles. */
export const packAstcEndpoints = (writer: BlockBitWriter, endpoints: Uint8Array, count: number, range: number): void => {
  const bits = endpointRanges[range * 3]!;
  const trits = endpointRanges[range * 3 + 1]!;
  const quints = endpointRanges[range * 3 + 2]!;
  const groupSize = 1 + 4 * trits + 2 * quints;
  const mask = (1 << bits) - 1;

  for (let start = 0; start < count; start += groupSize) {
    const limit = Math.min(groupSize, count - start);
    let packed = 0;
    let multiplier = 1;

    if (trits || quints) {
      for (let index = 0; index < limit; index++) {
        packed += (endpoints[start + index]! >>> bits) * multiplier;
        multiplier *= trits ? 3 : 5;
      }

      packed = trits ? tritEncoding[packed]! : quintEncoding[packed]!;
    }

    for (let index = 0; index < limit; index++) {
      writer.write(endpoints[start + index]! & mask, bits);

      if (trits || quints) {
        // ASTC interleaves trits as 2,2,1,2,1 bits and quints as 3,2,2.
        const extraBits = trits ? tritWidths[index]! : quintWidths[index]!;
        writer.write(packed, extraBits);
        packed >>>= extraBits;
      }
    }
  }
};

/**
 * Weight i occupies bits [128 - (i + 1) * weightBits, 128 - i * weightBits)
 * in reversed bit order. Equivalently, block bit 127 - k is bit k of the
 * weights concatenated least significant first, so whole bytes are written
 * from the top of the block with a byte-reversal table.
 */
export const packAstcWeights = (destination: Uint8Array, offset: number, weights: Uint8Array, count: number, weightBits: number): void => {
  const mask = (1 << weightBits) - 1;
  let accumulator = 0;
  let bits = 0;
  let byte = offset + 15;

  for (let index = 0; index < count; index++) {
    accumulator |= (weights[index]! & mask) << bits;
    bits += weightBits;

    while (bits >= 8) {
      destination[byte] = destination[byte]! | reversedBytes[accumulator & 255]!;
      byte--;
      accumulator >>>= 8;
      bits -= 8;
    }
  }

  if (bits > 0) {
    destination[byte] = destination[byte]! | reversedBytes[accumulator & 255]!;
  }
};

export const packAstcBlock = (destination: Uint8Array, offset: number, block: AstcBlockEncoding, writer: BlockBitWriter): void => {
  writer.begin(destination, offset);
  writer.write(block.modeBits, 11);
  writer.write(block.subsets - 1, 2);

  if (block.subsets === 1) {
    writer.write(block.cem, 4);
  } else {
    writer.write(block.partitionSeed, 10);
    writer.write(block.cem << 2, 6);
  }

  packAstcEndpoints(writer, block.endpoints, (1 + (block.cem >>> 2)) * block.subsets * 2, block.endpointRange);
  writer.finish();
  const totalWeights = 16 * block.planes;

  if (block.planes === 2) {
    writeBlockBits(destination, offset, 128 - totalWeights * block.weightBits - 2, block.componentSelector, 2);
  }

  packAstcWeights(destination, offset, block.weights, totalWeights, block.weightBits);
};
