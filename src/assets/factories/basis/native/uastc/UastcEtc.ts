/**
 * UASTC to ETC adapted from Basis Universal, Copyright (C) 2019-2026 Binomial LLC.
 * SPDX-License-Identifier: Apache-2.0
 * Changes: explicit integer arithmetic and bounded typed-array scratch storage.
 */
import { modeAlpha, modeEtcBias } from './tables';
import type { UastcBlock } from './UastcBlock';

const modifiers = new Int16Array([
  -8, -2, 2, 8, -17, -5, 5, 17, -29, -9, 9, 29, -42, -13, 13, 42, -60, -18, 18, 60, -80, -24, 24, 80, -106, -33, 33, 106, -183, -47, 47,
  183,
]);
const alphaModifiers = new Int8Array([
  -3, -6, -9, -15, 2, 5, 8, 14, -3, -7, -10, -13, 2, 6, 9, 12, -2, -5, -8, -13, 1, 4, 7, 12, -2, -4, -6, -13, 1, 3, 5, 12, -3, -6, -8, -12,
  2, 5, 7, 11, -3, -7, -9, -11, 2, 6, 8, 10, -4, -7, -8, -11, 3, 6, 7, 10, -3, -5, -8, -11, 2, 4, 7, 10, -2, -6, -8, -10, 1, 5, 7, 9, -2,
  -5, -8, -10, 1, 4, 7, 9, -2, -4, -8, -10, 1, 3, 7, 9, -2, -5, -7, -10, 1, 4, 6, 9, -3, -4, -7, -10, 2, 3, 6, 9, -1, -2, -3, -10, 0, 1, 2,
  9, -4, -6, -8, -9, 3, 5, 7, 8, -3, -5, -7, -9, 2, 4, 6, 8,
]);
const solidSelectors = new Uint8Array([255, 255, 255, 255, 255, 255, 0, 0, 0, 0, 0, 0, 0, 0, 255, 255]);
const selectorEncoding = new Uint8Array([1, 0, 2, 3]);
const float = Math.fround;
const clamp = (value: number): number => Math.max(0, Math.min(255, value));

// One row per authored ETC bias: RGB deltas for the first and second subblock.
const biasDeltas = new Int8Array([
  -1, -1, -1, -1, -1, -1, 0, -1, -1, 0, -1, -1, -1, 0, 0, 0, 0, 0, -1, 0, -1, -1, 0, -1, 0, 0, -1, 0, 0, -1, 0, -1, 0, 0, 0, 0, 0, 0, -1, 0,
  0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, -1, -1, 0, -1, -1, 0, -2, -2, -2, -2, -2, -2, 0, 1, 0, 0, 0, 0, -1, 0, 0, -1, 0, 0, 0, 0, 0, 0,
  0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 1, 0, 1, 1, 0, 1, 1, 0, 0, 0, 0, -1, 0, 0, 0, 0, 0, 0, -1, 0, 0, 0, 0, 0, 0, -1, 0,
  0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 1, 1, 0, 1, 1, 0, 1, 0, 0, 0, 0, 1, 0, 0, 1, 1, 0, 1, 1, 1, 1, 1, 1, 1, 1, -1, -1, -1, 0, 0, 0, 1, 1, 1, -1,
  -1, -1, 0, 0, 0, 1, 1, 1, 0, 0, 0, -1, -1, -1, 1, 1, 1, 0, 0, 0,
]);
const luminanceWeights = new Uint8Array([54, 183, 19]);
const solidAlphaSelectors = new Uint8Array([0x92, 0x49, 0x24]);

const applyBias = (value: number, bias: number, limit: number, subset: number, channel: number): number => {
  const delta = biasDeltas[bias * 6 + subset * 3 + channel]!;

  if (value === 0) {
    return delta === -2 ? 3 : delta + 1;
  }

  if (value === limit) {
    return value + delta - 1;
  }

  const biased = value + delta;

  return biased < 0 || biased > limit ? value - delta : biased;
};

/** Uses the authored ETC partition, intensity, bias and alpha hints. */
export class UastcEtc {
  private readonly _colors = new Uint8Array(6);
  private readonly _luminance = new Int32Array(4);
  private readonly _alphaValues = new Uint8Array(8);
  private readonly _sums = new Uint32Array(6);
  private readonly _thresholds = new Int32Array(6);

  public transcode(block: UastcBlock, pixels: Uint8Array, destination: Uint8Array, offset: number, alpha: boolean): void {
    if (alpha) {
      this._alpha(block, pixels, destination, offset);
      offset += 8;
    }

    if (block.mode === 8) {
      this._solid(block, destination, offset);

      return;
    }

    this._baseColors(block, pixels, destination, offset);
    this._selectors(block, pixels, destination, offset);
  }

  private _solid(block: UastcBlock, destination: Uint8Array, offset: number): void {
    destination[offset + 3] = (block.etcDiff << 1) | (block.etcIntensity0 << 5) | (block.etcIntensity0 << 2);
    destination[offset] = block.etcDiff ? block.etcR << 3 : block.etcR | (block.etcR << 4);
    destination[offset + 1] = block.etcDiff ? block.etcG << 3 : block.etcG | (block.etcG << 4);
    destination[offset + 2] = block.etcDiff ? block.etcB << 3 : block.etcB | (block.etcB << 4);

    for (let index = 0; index < 4; index++) {
      destination[offset + 4 + index] = solidSelectors[block.etcSelector * 4 + index]!;
    }
  }

  private _baseColors(block: UastcBlock, pixels: Uint8Array, destination: Uint8Array, offset: number): void {
    const limit = block.etcDiff ? 31 : 15;
    destination[offset + 3] = block.etcFlip | (block.etcDiff << 1) | (block.etcIntensity0 << 5) | (block.etcIntensity1 << 2);

    const sums = this._sums;
    sums.fill(0);

    for (let pixel = 0; pixel < 16; pixel++) {
      const sum = (block.etcFlip ? pixel >>> 3 : (pixel & 3) >>> 1) * 3;
      sums[sum] = sums[sum]! + pixels[pixel * 4]!;
      sums[sum + 1] = sums[sum + 1]! + pixels[pixel * 4 + 1]!;
      sums[sum + 2] = sums[sum + 2]! + pixels[pixel * 4 + 2]!;
    }

    const biased = modeEtcBias[block.mode] !== 0;

    for (let index = 0; index < 6; index++) {
      const average = Math.floor((sums[index]! * limit + 1020) / 2040);
      this._colors[index] = biased ? applyBias(average, block.etcBias, limit, index >= 3 ? 1 : 0, index % 3) : average;
    }

    for (let channel = 0; channel < 3; channel++) {
      const base = this._colors[channel]!;

      if (block.etcDiff) {
        const delta = Math.max(-4, Math.min(3, this._colors[channel + 3]! - base));
        destination[offset + channel] = (base << 3) | (delta & 7);
        this._colors[channel + 3] = base + delta;
      } else {
        destination[offset + channel] = (base << 4) | this._colors[channel + 3]!;
      }
    }
  }

  private _selectors(block: UastcBlock, pixels: Uint8Array, destination: Uint8Array, offset: number): void {
    const thresholds = this._thresholds;

    // Three luminance decision thresholds per subblock, between adjacent selector colors.
    for (let subset = 0; subset < 2; subset++) {
      const intensity = (subset === 0 ? block.etcIntensity0 : block.etcIntensity1) * 4;

      for (let selector = 0; selector < 4; selector++) {
        let luminance = 0;

        for (let channel = 0; channel < 3; channel++) {
          const value = this._colors[subset * 3 + channel]!;
          const expanded = block.etcDiff ? (value << 3) | (value >>> 2) : value * 17;
          luminance += clamp(expanded + modifiers[intensity + selector]!) * luminanceWeights[channel]!;
        }

        this._luminance[selector] = luminance;
      }

      thresholds[subset * 3] = this._luminance[0]! + this._luminance[1]!;
      thresholds[subset * 3 + 1] = this._luminance[1]! + this._luminance[2]!;
      thresholds[subset * 3 + 2] = this._luminance[2]! + this._luminance[3]!;
    }

    let lowMask = 0;
    let highMask = 0;

    for (let pixel = 0; pixel < 16; pixel++) {
      const threshold = (block.etcFlip ? pixel >>> 3 : (pixel & 3) >>> 1) * 3;
      const luminance = pixels[pixel * 4]! * 108 + pixels[pixel * 4 + 1]! * 366 + pixels[pixel * 4 + 2]! * 38;
      const selector =
        selectorEncoding[
          Number(luminance < thresholds[threshold]!) +
            Number(luminance < thresholds[threshold + 1]!) +
            Number(luminance < thresholds[threshold + 2]!)
        ]!;
      const bit = (pixel & 3) * 4 + (pixel >>> 2);
      lowMask |= (selector & 1) << bit;
      highMask |= (selector >>> 1) << bit;
    }

    destination[offset + 4] = highMask >>> 8;
    destination[offset + 5] = highMask;
    destination[offset + 6] = lowMask >>> 8;
    destination[offset + 7] = lowMask;
  }

  private _alpha(block: UastcBlock, pixels: Uint8Array, destination: Uint8Array, offset: number): void {
    let minimum = 255;
    let maximum = 0;

    if (block.mode === 8 || modeAlpha[block.mode] === 0) {
      minimum = maximum = block.mode === 8 ? block.solid[3]! : 255;
    } else {
      for (let pixel = 0; pixel < 16; pixel++) {
        minimum = Math.min(minimum, pixels[pixel * 4 + 3]!);
        maximum = Math.max(maximum, pixels[pixel * 4 + 3]!);
      }
    }

    if (minimum === maximum) {
      destination[offset] = minimum;
      destination[offset + 1] = 29;

      for (let index = 0; index < 6; index++) {
        destination[offset + 2 + index] = solidAlphaSelectors[index % 3]!;
      }

      return;
    }

    const table = (block.etc2Hints & 15) * 8;
    const multiplier = block.etc2Hints >>> 4;
    const range = alphaModifiers[table + 7]! - alphaModifiers[table + 3]!;
    const fraction = float(-alphaModifiers[table + 3]! / range);
    const center = Math.round(float(minimum + float(float(maximum - minimum) * fraction)));
    destination[offset] = center;
    destination[offset + 1] = block.etc2Hints;

    for (let selector = 0; selector < 8; selector++) {
      this._alphaValues[selector] = clamp(center + alphaModifiers[table + selector]! * multiplier);
    }

    // Sixteen 3-bit selectors, most significant first: indices 0-7 form the first 24 bits.
    let first = 0;
    let second = 0;

    for (let index = 0; index < 16; index++) {
      const alpha = pixels[((index & 3) * 4 + (index >>> 2)) * 4 + 3]!;
      let bestError = 0x7fffffff;
      let bestSelector = 0;

      for (let selector = 0; selector < 8; selector++) {
        const error = Math.abs(this._alphaValues[selector]! - alpha);

        if (error < bestError) {
          bestError = error;
          bestSelector = selector;
        }
      }

      if (index < 8) {
        first |= bestSelector << (21 - index * 3);
      } else {
        second |= bestSelector << (45 - index * 3);
      }
    }

    destination[offset + 2] = first >>> 16;
    destination[offset + 3] = first >>> 8;
    destination[offset + 4] = first;
    destination[offset + 5] = second >>> 16;
    destination[offset + 6] = second >>> 8;
    destination[offset + 7] = second;
  }
}
