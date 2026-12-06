/**
 * UASTC to BC7 adapted from Basis Universal, Copyright (C) 2019-2026 Binomial LLC.
 * SPDX-License-Identifier: Apache-2.0
 * Changes: reusable typed-array state, explicit float32 rounding and byte-wise packing.
 */
import { writeBlockBits } from './astcPacking';
import {
  bc7AlphaBits,
  bc7Anchor2,
  bc7Anchor31,
  bc7Anchor32,
  bc7ColorBits,
  bc7HasPbits,
  bc7PartitionBits,
  bc7Patterns2,
  bc7Patterns3,
  bc7SharedPbits,
  bc7Subsets,
  bc7WeightBits,
  partitionPermutations,
  partitions2,
  partitions3,
  partitions7,
} from './tables';
import type { UastcBlock } from './UastcBlock';

const float = Math.fround;
const noPartitions = new Uint8Array(16);
const weights2To4 = new Uint8Array([0, 5, 10, 15]);
const weights3To4 = new Uint8Array([0, 2, 4, 6, 9, 11, 13, 15]);
const weights5To4 = new Uint8Array([
  0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 6, 7, 8, 9, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13, 14, 14, 15, 15,
]);
const mergedSubsets = new Uint8Array([0, 0, 1, 0, 1, 1, 0, 1, 0]);
const quantizedEndpoints = new Uint8Array(3 * 512);
const endpointErrors = new Float32Array(3 * 512);
const sharedEndpointErrors = new Float32Array(512);

// Every endpoint entering BC7 is one byte. Evaluate the reference's float32
// quantization and error once for each precision/p-bit/value, not for each block.
for (let bits = 5; bits <= 7; bits++) {
  const totalBits = bits + 1;
  const scale = (1 << totalBits) - 1;

  for (let p = 0; p < 2; p++) {
    for (let value = 0; value < 256; value++) {
      const normalized = float(value / 255);
      const quantized = Math.max(
        p,
        Math.min(scale - 1 + p, Math.trunc(float(float(float(float(normalized * scale) - p) / 2) + 0.5)) * 2 + p),
      );
      const expanded = (quantized << (8 - totalBits)) | ((quantized << (8 - totalBits)) >>> totalBits);
      const difference = float(expanded - float(normalized * 255));
      const index = (bits - 5) * 512 + p * 256 + value;
      quantizedEndpoints[index] = quantized >>> 1;
      endpointErrors[index] = float(difference * difference);

      if (bits === 6) {
        const sharedDifference = float(float(expanded / 255) - normalized);
        sharedEndpointErrors[p * 256 + value] = float(sharedDifference * sharedDifference);
      }
    }
  }
}

// For each reconstructible color retain the first endpoint pair in upstream's
// lexicographic search, then choose the nearest value. This preserves tie-breaking
// while reducing initialization from millions of comparisons to bounded small tables.
const solidTables = new Uint16Array(3 * 256);
const solidErrors = new Uint8Array(3 * 256);

for (let table = 0; table < 3; table++) {
  const firstPair = new Int32Array(256).fill(-1);

  for (let low = 0; low < 128; low++) {
    for (let high = 0; high < 128; high++) {
      const a = (low << 1) | (table < 2 ? table : low >>> 6);
      const b = (high << 1) | (table < 2 ? table : high >>> 6);
      const value = (a * 43 + b * 21 + 32) >>> 6;

      if (firstPair[value] === -1) {
        firstPair[value] = (low << 7) | high;
      }
    }
  }

  for (let color = 0; color < 256; color++) {
    let bestError = 65535;
    let bestPair = 65535;

    for (let value = 0; value < 256; value++) {
      const pair = firstPair[value]!;
      const error = (value - color) ** 2;

      if (pair >= 0 && (error < bestError || (error === bestError && pair < bestPair))) {
        bestError = error;
        bestPair = pair;
      }
    }

    solidTables[table * 256 + color] = bestPair;
    solidErrors[table * 256 + color] = bestError;
  }
}

/** Direct endpoint, partition and selector conversion; no image recompression. */
export class UastcBc7 {
  private readonly _low = new Uint8Array(12);
  private readonly _high = new Uint8Array(12);
  private readonly _pbits = new Uint8Array(6);
  private readonly _selectors = new Uint8Array(16);
  private readonly _alphaSelectors = new Uint8Array(16);
  private readonly _anchors = new Uint8Array(3);
  private readonly _candidateLow = new Uint8Array(4);
  private readonly _candidateHigh = new Uint8Array(4);
  private _mode = 0;
  private _partition = 0;
  private _rotation = 0;

  public transcode(block: UastcBlock, destination: Uint8Array, offset: number): void {
    this._low.fill(0);
    this._high.fill(0);
    this._pbits.fill(0);
    this._selectors.fill(0);
    this._alphaSelectors.fill(0);
    this._partition = 0;
    this._rotation = 0;
    const mode = block.mode;

    if (mode === 8) {
      this._solid(block.solid);
    } else if (mode === 6 || mode === 11 || mode === 13 || mode === 17) {
      this._dualPlane(block);
    } else if (mode === 3 || mode === 7) {
      this._threeSubsets(block);
    } else if (mode === 1 || mode === 2 || mode === 4 || mode === 9 || mode === 16) {
      this._twoSubsets(block);
    } else {
      this._singleSubset(block);
    }

    this._pack(destination, offset);
  }

  private _dualPlane(block: UastcBlock): void {
    this._mode = 5;
    this._rotation = (block.componentSelector + 1) & 3;

    for (let channel = 0; channel < 4; channel++) {
      let target = channel === 3 ? block.componentSelector : channel;

      if (channel === block.componentSelector) {
        target = 3;
      }

      const low = block.rgbaEndpoints[channel * 2]!;
      const high = block.rgbaEndpoints[channel * 2 + 1]!;
      this._low[target] = target < 3 ? Math.floor((low * 127 + 127) / 255) : low;
      this._high[target] = target < 3 ? Math.floor((high * 127 + 127) / 255) : high;
    }

    for (let pixel = 0; pixel < 16; pixel++) {
      this._selectors[pixel] = block.weights[pixel * 2]! * (block.mode === 13 ? 3 : 1);
      this._alphaSelectors[pixel] = block.weights[pixel * 2 + 1]! * (block.mode === 13 ? 3 : 1);
    }
  }

  private _threeSubsets(block: UastcBlock): void {
    this._mode = 2;
    const partitions = block.mode === 3 ? partitions3 : partitions7;
    this._partition = partitions[block.commonPattern * 3]!;
    const permutation = partitions[block.commonPattern * 3 + 2]!;

    for (let subset = 0; subset < 3; subset++) {
      let sourceSubset = subset;
      let targetSubset = subset;

      if (block.mode === 3) {
        targetSubset = partitionPermutations[permutation * 3 + subset]!;
      } else {
        sourceSubset = mergedSubsets[(permutation >>> 1) * 3 + subset]! ^ (permutation & 1);
      }

      for (let channel = 0; channel < 3; channel++) {
        this._low[targetSubset * 4 + channel] = Math.floor((block.rgbaEndpoints[sourceSubset * 8 + channel * 2]! * 31 + 127) / 255);
        this._high[targetSubset * 4 + channel] = Math.floor((block.rgbaEndpoints[sourceSubset * 8 + channel * 2 + 1]! * 31 + 127) / 255);
      }
    }

    for (let pixel = 0; pixel < 16; pixel++) {
      this._selectors[pixel] = block.weights[pixel]!;
    }
  }

  private _twoSubsets(block: UastcBlock): void {
    const mode = block.mode;
    this._mode = mode === 2 ? 1 : 3;

    if (mode === 9 || mode === 16) {
      this._mode = 7;
    }

    this._partition = mode === 1 ? 0 : partitions2[block.commonPattern * 3]!;
    const invert = mode === 1 ? 0 : partitions2[block.commonPattern * 3 + 2]!;

    for (let subset = 0; subset < 2; subset++) {
      this._choosePbits(
        block.rgbaEndpoints,
        mode === 1 ? 0 : subset * 8,
        subset ^ invert,
        this._mode === 7 ? 4 : 3,
        bc7ColorBits[this._mode]!,
        mode === 2,
      );
    }

    for (let pixel = 0; pixel < 16; pixel++) {
      this._selectors[pixel] = block.weights[pixel]!;
    }
  }

  private _singleSubset(block: UastcBlock): void {
    this._mode = 6;
    this._choosePbits(block.rgbaEndpoints, 0, 0, block.components === 3 ? 3 : 4, 7, false);

    if (block.components === 3) {
      this._low[3] = 127;
      this._high[3] = 127;
    }

    let weightMap: Uint8Array | undefined;

    if (block.mode === 18) {
      weightMap = weights5To4;
    } else if (block.mode === 14) {
      weightMap = weights2To4;
    } else if (block.mode === 5 || block.mode === 12) {
      weightMap = weights3To4;
    }

    for (let pixel = 0; pixel < 16; pixel++) {
      const weight = block.weights[pixel]!;
      this._selectors[pixel] = weightMap ? weightMap[weight]! : weight;
    }
  }

  private _choosePbits(source: Uint8Array, sourceOffset: number, subset: number, components: number, bits: number, shared: boolean): void {
    let bestLow = Number.POSITIVE_INFINITY;
    let bestHigh = Number.POSITIVE_INFINITY;
    let bestShared = Number.POSITIVE_INFINITY;

    for (let p = 0; p < 2; p++) {
      const quantizedOffset = (bits - 5) * 512 + p * 256;
      const errors = shared ? sharedEndpointErrors : endpointErrors;
      const errorOffset = shared ? p * 256 : quantizedOffset;
      let lowError = 0;
      let highError = 0;
      let sharedError = 0;

      for (let channel = 0; channel < 4; channel++) {
        const low = source[sourceOffset + channel * 2]!;
        const high = source[sourceOffset + channel * 2 + 1]!;
        this._candidateLow[channel] = quantizedEndpoints[quantizedOffset + low]!;
        this._candidateHigh[channel] = quantizedEndpoints[quantizedOffset + high]!;

        if (channel < components) {
          const a = errors[errorOffset + low]!;
          const b = errors[errorOffset + high]!;
          lowError = float(lowError + a);
          highError = float(highError + b);
          sharedError = float(sharedError + float(a + b));
        }
      }

      if (shared) {
        if (sharedError < bestShared) {
          bestShared = sharedError;
          this._pbits[subset * 2] = p;
          this._pbits[subset * 2 + 1] = p;
          this._low.set(this._candidateLow, subset * 4);
          this._high.set(this._candidateHigh, subset * 4);
        }
      } else {
        if (lowError < bestLow) {
          bestLow = lowError;
          this._pbits[subset * 2] = p;
          this._low.set(this._candidateLow, subset * 4);
        }

        if (highError < bestHigh) {
          bestHigh = highError;
          this._pbits[subset * 2 + 1] = p;
          this._high.set(this._candidateHigh, subset * 4);
        }
      }
    }
  }

  private _solid(rgba: Uint8Array): void {
    let error0 = 0;
    let error1 = 0;

    for (let channel = 0; channel < 4; channel++) {
      error0 += solidErrors[rgba[channel]!]!;
      error1 += solidErrors[256 + rgba[channel]!]!;
    }

    this._mode = error0 > 0 && error1 > 0 ? 5 : 6;
    const p = error1 < error0 ? 1 : 0;
    const table = this._mode === 5 ? 2 : p;

    for (let channel = 0; channel < 4; channel++) {
      const pair = solidTables[table * 256 + rgba[channel]!]!;
      this._low[channel] = pair >>> 7;
      this._high[channel] = pair & 127;
    }

    this._selectors.fill(this._mode === 5 ? 1 : 5);

    if (this._mode === 5) {
      this._low[3] = rgba[3]!;
      this._high[3] = rgba[3]!;
    } else {
      this._pbits[0] = p;
      this._pbits[1] = p;
    }
  }

  private _orientEndpoints(): void {
    const mode = this._mode;
    const subsets = bc7Subsets[mode]!;
    let partition = subsets === 2 ? bc7Patterns2 : bc7Patterns3;
    const patternOffset = subsets === 1 ? 0 : this._partition * 16;
    const weightBits = bc7WeightBits[mode]!;
    const weightMask = (1 << weightBits) - 1;
    this._anchors.fill(255);
    this._anchors[0] = 0;

    if (subsets === 1) {
      partition = noPartitions;
    } else if (subsets === 2) {
      this._anchors[1] = bc7Anchor2[this._partition]!;
    } else {
      this._anchors[1] = bc7Anchor31[this._partition]!;
      this._anchors[2] = bc7Anchor32[this._partition]!;
    }

    for (let subset = 0; subset < subsets; subset++) {
      const anchor = this._anchors[subset]!;

      if ((this._selectors[anchor]! & (1 << (weightBits - 1))) !== 0) {
        for (let pixel = 0; pixel < 16; pixel++) {
          if (partition[patternOffset + pixel] === subset) {
            this._selectors[pixel] = weightMask - this._selectors[pixel]!;
          }
        }

        for (let channel = 0; channel < (mode === 5 ? 3 : 4); channel++) {
          const index = subset * 4 + channel;
          const value = this._low[index]!;
          this._low[index] = this._high[index]!;
          this._high[index] = value;
        }

        if (bc7SharedPbits[mode] === 0) {
          const p = this._pbits[subset * 2]!;
          this._pbits[subset * 2] = this._pbits[subset * 2 + 1]!;
          this._pbits[subset * 2 + 1] = p;
        }
      }

      if (mode === 5 && (this._alphaSelectors[anchor]! & 2) !== 0) {
        for (let pixel = 0; pixel < 16; pixel++) {
          this._alphaSelectors[pixel] = 3 - this._alphaSelectors[pixel]!;
        }

        const alpha = this._low[3]!;
        this._low[3] = this._high[3]!;
        this._high[3] = alpha;
      }
    }
  }

  private _pack(destination: Uint8Array, offset: number): void {
    this._orientEndpoints();
    const mode = this._mode;
    const subsets = bc7Subsets[mode]!;
    const weightBits = bc7WeightBits[mode]!;
    destination.fill(0, offset, offset + 16);
    let bit = writeBlockBits(destination, offset, 0, 1 << mode, mode + 1);

    if (mode === 5) {
      bit = writeBlockBits(destination, offset, bit, this._rotation, 2);
    }

    bit = writeBlockBits(destination, offset, bit, this._partition, bc7PartitionBits[mode]!);

    for (let channel = 0; channel < (mode >= 4 ? 4 : 3); channel++) {
      for (let subset = 0; subset < subsets; subset++) {
        const precision = channel === 3 ? bc7AlphaBits[mode]! : bc7ColorBits[mode]!;
        bit = writeBlockBits(destination, offset, bit, this._low[subset * 4 + channel]!, precision);
        bit = writeBlockBits(destination, offset, bit, this._high[subset * 4 + channel]!, precision);
      }
    }

    if (bc7HasPbits[mode] !== 0) {
      for (let subset = 0; subset < subsets; subset++) {
        bit = writeBlockBits(destination, offset, bit, this._pbits[subset * 2]!, 1);

        if (bc7SharedPbits[mode] === 0) {
          bit = writeBlockBits(destination, offset, bit, this._pbits[subset * 2 + 1]!, 1);
        }
      }
    }

    for (let pixel = 0; pixel < 16; pixel++) {
      const anchor = pixel === this._anchors[0] || pixel === this._anchors[1] || pixel === this._anchors[2];
      bit = writeBlockBits(destination, offset, bit, this._selectors[pixel]!, weightBits - (anchor ? 1 : 0));
    }

    if (mode === 5) {
      for (let pixel = 0; pixel < 16; pixel++) {
        bit = writeBlockBits(destination, offset, bit, this._alphaSelectors[pixel]!, pixel === 0 ? 1 : 2);
      }
    }
  }
}
