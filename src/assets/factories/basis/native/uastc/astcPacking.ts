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

/** ASTC bounded integer sequence encoding, including truncated final bundles. */
export const packAstcEndpoints = (
  destination: Uint8Array,
  offset: number,
  bit: number,
  endpoints: Uint8Array,
  count: number,
  range: number,
): void => {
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
      bit = writeBlockBits(destination, offset, bit, endpoints[start + index]! & mask, bits);

      if (trits || quints) {
        // ASTC interleaves trits as 2,2,1,2,1 bits and quints as 3,2,2.
        const extraBits = trits ? tritWidths[index]! : quintWidths[index]!;
        bit = writeBlockBits(destination, offset, bit, packed, extraBits);
        packed >>>= extraBits;
      }
    }
  }
};

export const packAstcBlock = (destination: Uint8Array, offset: number, block: AstcBlockEncoding): void => {
  destination.fill(0, offset, offset + 16);
  let bit = writeBlockBits(destination, offset, 0, block.modeBits, 11);
  bit = writeBlockBits(destination, offset, bit, block.subsets - 1, 2);

  if (block.subsets === 1) {
    bit = writeBlockBits(destination, offset, bit, block.cem, 4);
  } else {
    bit = writeBlockBits(destination, offset, bit, block.partitionSeed, 10);
    bit = writeBlockBits(destination, offset, bit, block.cem << 2, 6);
  }

  const totalWeights = 16 * block.planes;

  if (block.planes === 2) {
    writeBlockBits(destination, offset, 128 - totalWeights * block.weightBits - 2, block.componentSelector, 2);
  }

  packAstcEndpoints(destination, offset, bit, block.endpoints, (1 + (block.cem >>> 2)) * block.subsets * 2, block.endpointRange);

  for (let index = 0; index < totalWeights; index++) {
    let value = block.weights[index]!;
    let reverse = 0;

    for (let remaining = block.weightBits; remaining > 0; remaining--) {
      reverse = (reverse << 1) | (value & 1);
      value >>>= 1;
    }

    writeBlockBits(destination, offset, 128 - (index + 1) * block.weightBits, reverse, block.weightBits);
  }
};
