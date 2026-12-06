/**
 * UASTC algorithms adapted from Basis Universal, Copyright (C) 2019-2026 Binomial LLC.
 * SPDX-License-Identifier: Apache-2.0
 * Changes: bounded TypeScript bit processing and reusable per-transcoder scratch storage.
 */
import { AssetDecodeError } from '#assets/AssetDecodeError';

import {
  endpointRanges,
  modeAlpha,
  modeAstcBits,
  modeBc1Hint1,
  modeCem,
  modeCodes,
  modeComponents,
  modeEndpointRanges,
  modeEtcBias,
  modePlanes,
  modeSubsets,
  modeWeightBits,
  partitions2,
  partitions3,
  partitions7,
  patterns2,
  patterns3,
  patterns7,
} from './tables';

const empty = new Uint8Array(0);
const zeroPattern = new Uint8Array(16);
const modeLookup = new Uint8Array(128).fill(19);
const unquantized = new Uint8Array(21 * 256);
const unquantParameters = [
  '',
  '',
  '',
  '',
  '000000000',
  '',
  '000000000',
  'b000b0bb0',
  '',
  'b0000bb00',
  'cb000cbcb',
  '',
  'cb0000cbc',
  'dcb000dcb',
  '',
  'dcb0000dc',
  'edcb000ed',
  '',
  'edcb0000e',
  'fedcb000f',
  '',
];
const unquantScales = [0, 0, 0, 0, 204, 0, 113, 93, 0, 54, 44, 0, 26, 22, 0, 13, 11, 0, 6, 5, 0];
const weights = [
  new Uint8Array(0),
  new Uint8Array([0, 64]),
  new Uint8Array([0, 21, 43, 64]),
  new Uint8Array([0, 9, 18, 27, 37, 46, 55, 64]),
  new Uint8Array([0, 4, 8, 12, 17, 21, 25, 29, 35, 39, 43, 47, 52, 56, 60, 64]),
  new Uint8Array([
    0, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22, 24, 26, 28, 30, 34, 36, 38, 40, 42, 44, 46, 48, 50, 52, 54, 56, 58, 60, 62, 64,
  ]),
];

for (let mode = 0; mode < 19; mode++) {
  const code = modeCodes[mode * 2]!;
  const bits = modeCodes[mode * 2 + 1]!;

  for (let suffix = 0; suffix < 1 << (7 - bits); suffix++) {
    modeLookup[code | (suffix << bits)] = mode;
  }
}

// Small immutable endpoint tables avoid string manipulation in the block loop.
for (let range = 0; range < 21; range++) {
  const bits = endpointRanges[range * 3]!;
  const trits = endpointRanges[range * 3 + 1]!;
  const quints = endpointRanges[range * 3 + 2]!;
  const levels = (1 + 2 * trits + 4 * quints) << bits;

  if ((trits || quints) && unquantScales[range] === 0) {
    continue;
  }

  for (let index = 0; index < levels; index++) {
    const packed = index & ((1 << bits) - 1);
    let value = 0;

    if (!trits && !quints) {
      for (let remaining = 8; remaining > 0;) {
        const count = Math.min(remaining, bits);
        value |= (packed >>> (bits - count)) << (remaining - count);
        remaining -= count;
      }
    } else {
      const a = (packed & 1) !== 0 ? 511 : 0;
      let b = 0;
      const pattern = unquantParameters[range]!;

      for (let bit = 0; bit < 9; bit++) {
        const character = pattern.charCodeAt(bit);
        b = (b << 1) | (character === 48 ? 0 : (packed >>> (character - 97)) & 1);
      }

      value = (a & 128) | ((((index >>> bits) * unquantScales[range]! + b) ^ a) >>> 2);
    }

    unquantized[range * 256 + index] = value;
  }
}

/** Mutable block state owned by one transcoder; never shared between texture requests. */
export class UastcBlock {
  public mode = 0;
  public commonPattern = 0;
  public partitionSeed = 0;
  public subsets = 1;
  public planes = 1;
  public components = 3;
  public weightBits = 2;
  public endpointRange = 20;
  public componentSelector = 0;
  public bc1Hint0 = 0;
  public bc1Hint1 = 0;
  public etcFlip = 0;
  public etcDiff = 0;
  public etcIntensity0 = 0;
  public etcIntensity1 = 0;
  public etcBias = 0;
  public etc2Hints = 0;
  public etcSelector = 0;
  public etcR = 0;
  public etcG = 0;
  public etcB = 0;
  public readonly solid = new Uint8Array(4);
  public readonly endpoints = new Uint8Array(24);
  public readonly rgbaEndpoints = new Uint8Array(24);
  public readonly weights = new Uint8Array(32);
  public pattern: Uint8Array = zeroPattern;
  public patternOffset = 0;
  private readonly _bundles = new Uint8Array(8);
  private readonly _anchors = new Uint8Array(3);
  private _source: Uint8Array = empty;
  private _sourceOffset = 0;
  private _bit = 0;

  public get modeBits(): number {
    return modeAstcBits[this.mode]!;
  }

  public get cem(): number {
    return modeCem[this.mode]!;
  }

  public unpack(source: Uint8Array, offset: number): void {
    const mode = modeLookup[source[offset]! & 127]!;

    if (mode === 19) {
      throw new AssetDecodeError({ assetType: 'ktx2', message: 'Unsupported UASTC block mode.' });
    }

    this.mode = mode;
    this._source = source;
    this._sourceOffset = offset;
    this._bit = modeCodes[mode * 2 + 1]!;
    this.commonPattern = 0;
    this.partitionSeed = 0;
    this.componentSelector = 0;
    this.pattern = zeroPattern;
    this.patternOffset = 0;
    this.subsets = modeSubsets[mode]!;
    this.planes = modePlanes[mode]!;
    this.components = modeComponents[mode]!;
    this.weightBits = modeWeightBits[mode]!;
    this.endpointRange = modeEndpointRanges[mode]!;

    if (mode === 8) {
      this._unpackSolid();
      this._source = empty;

      return;
    }

    this._unpackHints();
    this._unpackPartition();

    if (this.planes === 2) {
      this.componentSelector = mode === 17 ? 3 : this._read(2);
    }

    this._unpackEndpoints();
    this._unpackWeights();
    this._unquantizeEndpoints();
    this._source = empty;
  }

  private _unpackSolid(): void {
    for (let channel = 0; channel < 4; channel++) {
      this.solid[channel] = this._read(8);
    }

    this.etcFlip = 0;
    this.etcDiff = this._read(1);
    this.etcIntensity0 = this._read(3);
    this.etcSelector = this._read(2);
    this.etcR = this._read(5);
    this.etcG = this._read(5);
    this.etcB = this._read(5);
  }

  private _unpackHints(): void {
    const mode = this.mode;
    this.bc1Hint0 = this._read(1);
    this.bc1Hint1 = modeBc1Hint1[mode] !== 0 ? this._read(1) : 0;
    this.etcFlip = this._read(1);
    this.etcDiff = this._read(1);
    this.etcIntensity0 = this._read(3);
    this.etcIntensity1 = this._read(3);
    this.etcBias = modeEtcBias[mode] !== 0 ? this._read(5) : 0;
    this.etc2Hints = modeAlpha[mode] !== 0 ? this._read(8) : 0;
  }

  private _unpackPartition(): void {
    if (this.subsets > 1) {
      const pattern = this._read(this.subsets === 3 ? 4 : 5);
      let partitions = this.subsets === 3 ? partitions3 : partitions2;
      this.pattern = this.subsets === 3 ? patterns3 : patterns2;

      if (this.mode === 7) {
        partitions = partitions7;
        this.pattern = patterns7;
      }

      if (pattern * 3 >= partitions.length) {
        this._source = empty;

        throw new AssetDecodeError({ assetType: 'ktx2', message: 'Invalid UASTC partition index.' });
      }

      this.commonPattern = pattern;
      this.partitionSeed = partitions[pattern * 3 + 1]!;
      this.patternOffset = pattern * 16;
    }
  }

  private _unpackEndpoints(): void {
    const count = this.components * 2 * this.subsets;
    const bits = endpointRanges[this.endpointRange * 3]!;
    const trits = endpointRanges[this.endpointRange * 3 + 1]!;
    const quints = endpointRanges[this.endpointRange * 3 + 2]!;
    const bundleSize = 5 * trits + 3 * quints;
    const radix = trits ? 3 : 5;
    const bundleCount = bundleSize > 0 ? Math.ceil(count / bundleSize) : 0;

    for (let bundle = 0; bundle < bundleCount; bundle++) {
      const remaining = Math.min(bundleSize, count - bundle * bundleSize);
      const encodedBits = trits ? Math.ceil((remaining * 8) / 5) : Math.ceil((remaining * 7) / 3);
      this._bundles[bundle] = this._read(encodedBits);
    }

    let accumulator = 0;

    for (let endpoint = 0; endpoint < count; endpoint++) {
      let value = this._read(bits);

      if (bundleSize > 0) {
        if (endpoint % bundleSize === 0) {
          accumulator = this._bundles[Math.floor(endpoint / bundleSize)]!;
        }

        value |= (accumulator % radix) << bits;
        accumulator = Math.floor(accumulator / radix);
      }

      this.endpoints[endpoint] = value;
    }
  }

  private _unpackWeights(): void {
    if (this.subsets === 1) {
      // Single-subset modes anchor pixel zero in each plane. Their common path
      // needs neither a partition scan nor per-weight division and table reads.
      for (let index = 0; index < 16 * this.planes; index++) {
        this.weights[index] = this._read(this.weightBits - (index < this.planes ? 1 : 0));
      }

      return;
    }

    this._anchors.fill(255);

    for (let pixel = 0; pixel < 16; pixel++) {
      const subset = this.pattern[this.patternOffset + pixel]!;

      if (this._anchors[subset] === 255) {
        this._anchors[subset] = pixel;
      }
    }

    // Every multi-subset UASTC mode has a single weight plane.
    for (let pixel = 0; pixel < 16; pixel++) {
      const subset = this.pattern[this.patternOffset + pixel]!;
      this.weights[pixel] = this._read(this.weightBits - (pixel === this._anchors[subset] ? 1 : 0));
    }
  }

  private _unquantizeEndpoints(): void {
    for (let subset = 0; subset < this.subsets; subset++) {
      for (let channel = 0; channel < 4; channel++) {
        let component = channel;

        if (this.components === 2) {
          component = channel === 3 ? 1 : 0;
        }

        const index = subset * this.components * 2 + component * 2;
        this.rgbaEndpoints[subset * 8 + channel * 2] =
          component < this.components ? unquantized[this.endpointRange * 256 + this.endpoints[index]!]! : 255;
        this.rgbaEndpoints[subset * 8 + channel * 2 + 1] =
          component < this.components ? unquantized[this.endpointRange * 256 + this.endpoints[index + 1]!]! : 255;
      }
    }
  }

  /** Writes 4x4 RGBA8 pixels; `rowStride` is the byte distance between pixel rows. */
  public decode(destination: Uint8Array, offset: number, srgb = false, rowStride = 16): void {
    if (this.mode === 8) {
      const solid = this.solid;

      for (let pixel = 0; pixel < 16; pixel++) {
        const index = offset + (pixel >>> 2) * rowStride + (pixel & 3) * 4;
        destination[index] = solid[0]!;
        destination[index + 1] = solid[1]!;
        destination[index + 2] = solid[2]!;
        destination[index + 3] = solid[3]!;
      }

      return;
    }

    const table = weights[this.weightBits]!;
    const planes = this.planes;
    const componentSelector = planes === 2 ? this.componentSelector : 4;
    const opaque = this.components === 3;
    const scale = srgb ? 256 : 257;
    const bias = (srgb ? 8192 : 0) + 32;
    const endpoints = this.rgbaEndpoints;
    const pattern = this.pattern;
    const patternOffset = this.patternOffset;
    const blockWeights = this.weights;

    // Expanding both endpoints commutes with the integer interpolation:
    // ((low << 6) + (high - low) * weight) * scale + bias stays below 2^23, so
    // each channel is exactly the ASTC rule.
    for (let pixel = 0; pixel < 16; pixel++) {
      const endpoint = pattern[patternOffset + pixel]! * 8;
      const first = table[blockWeights[pixel * planes]!]!;
      const second = planes === 2 ? table[blockWeights[pixel * 2 + 1]!]! : first;
      const index = offset + (pixel >>> 2) * rowStride + (pixel & 3) * 4;
      let low = endpoints[endpoint]!;
      destination[index] =
        (((low << 6) + (endpoints[endpoint + 1]! - low) * (componentSelector === 0 ? second : first)) * scale + bias) >>> 14;
      low = endpoints[endpoint + 2]!;
      destination[index + 1] =
        (((low << 6) + (endpoints[endpoint + 3]! - low) * (componentSelector === 1 ? second : first)) * scale + bias) >>> 14;
      low = endpoints[endpoint + 4]!;
      destination[index + 2] =
        (((low << 6) + (endpoints[endpoint + 5]! - low) * (componentSelector === 2 ? second : first)) * scale + bias) >>> 14;

      if (opaque) {
        destination[index + 3] = 255;
      } else {
        low = endpoints[endpoint + 6]!;
        destination[index + 3] =
          (((low << 6) + (endpoints[endpoint + 7]! - low) * (componentSelector === 3 ? second : first)) * scale + bias) >>> 14;
      }
    }
  }

  /** ASTC's implicit blue contraction must be disabled by endpoint/weight inversion. */
  public preventBlueContraction(): void {
    if (this.components < 3) {
      return;
    }

    for (let subset = 0; subset < this.subsets; subset++) {
      const index = subset * 8;
      const lowSum = this.rgbaEndpoints[index]! + this.rgbaEndpoints[index + 2]! + this.rgbaEndpoints[index + 4]!;
      const highSum = this.rgbaEndpoints[index + 1]! + this.rgbaEndpoints[index + 3]! + this.rgbaEndpoints[index + 5]!;

      if (highSum >= lowSum) {
        continue;
      }

      for (let channel = 0; channel < this.components; channel++) {
        const endpoint = subset * this.components * 2 + channel * 2;
        const low = this.endpoints[endpoint]!;
        this.endpoints[endpoint] = this.endpoints[endpoint + 1]!;
        this.endpoints[endpoint + 1] = low;
      }

      const mask = (1 << this.weightBits) - 1;

      for (let pixel = 0; pixel < 16; pixel++) {
        if (this.pattern[this.patternOffset + pixel] === subset) {
          for (let plane = 0; plane < this.planes; plane++) {
            const weight = pixel * this.planes + plane;
            this.weights[weight] = mask - this.weights[weight]!;
          }
        }
      }
    }
  }

  private _read(count: number): number {
    const index = this._sourceOffset + (this._bit >>> 3);
    const shift = this._bit & 7;
    const value = (this._source[index]! | ((this._source[index + 1] ?? 0) << 8)) >>> shift;
    this._bit += count;

    return value & ((1 << count) - 1);
  }
}
