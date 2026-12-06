/**
 * UASTC BC1/BC3 conversion adapted from Basis Universal, Copyright (C) 2019-2026 Binomial LLC.
 * SPDX-License-Identifier: Apache-2.0
 * Changes: explicit float32 compatibility and reusable block-local typed arrays.
 */
import type { UastcBlock } from './UastcBlock';

const float = Math.fround;
const weightMappings = [
  new Uint8Array(0),
  new Uint8Array([0, 1]),
  new Uint8Array([0, 2, 3, 1]),
  new Uint8Array([0, 0, 2, 2, 3, 3, 1, 1]),
  new Uint8Array([0, 0, 0, 2, 2, 2, 2, 2, 3, 3, 3, 3, 3, 1, 1, 1]),
  new Uint8Array([0, 0, 0, 0, 0, 0, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 1, 1, 1, 1, 1, 1]),
];
const fromRawSelector = new Uint8Array([0, 3, 1, 2]);
const toRawSelector = new Uint8Array([0, 2, 3, 1]);
const normalEquationWeights = new Uint32Array([0x000009, 0x010204, 0x040201, 0x090000]);
const bc4Selectors = new Uint8Array([1, 7, 6, 5, 4, 3, 2, 0]);
const solidTables = new Uint16Array(512);

// Match upstream's interpolation error, endpoint-distance penalty and first-pair
// tie rule without repeating a full endpoint search for every possible color.
for (let table = 0; table < 2; table++) {
  const bits = table === 0 ? 5 : 6;
  const size = 1 << bits;
  const penalties = new Int16Array(256).fill(32767);
  const pairs = new Int32Array(256).fill(-1);

  for (let low = 0; low < size; low++) {
    for (let high = 0; high < size; high++) {
      const expandedLow = (low << (8 - bits)) | (low >>> (2 * bits - 8));
      const expandedHigh = (high << (8 - bits)) | (high >>> (2 * bits - 8));
      const value = Math.floor((expandedHigh * 2 + expandedLow) / 3);
      const penalty = Math.floor((Math.abs(expandedHigh - expandedLow) * 3) / 100);

      if (penalty < penalties[value]!) {
        penalties[value] = penalty;
        pairs[value] = (low << 6) | high;
      }
    }
  }

  for (let color = 0; color < 256; color++) {
    let bestError = 256;
    let bestPair = 0x7fffffff;

    for (let value = 0; value < 256; value++) {
      const pair = pairs[value]!;
      const error = Math.abs(value - color) + penalties[value]!;

      if (pair >= 0 && (error < bestError || (error === bestError && pair < bestPair))) {
        bestError = error;
        bestPair = pair;
      }
    }

    solidTables[table * 256 + color] = bestPair;
  }
}

/** Preserves upstream's direct hint path and bounded block-local fallback. */
export class UastcBc1 {
  private readonly _low = new Uint8Array(3);
  private readonly _high = new Uint8Array(3);
  private readonly _selectors = new Uint8Array(16);
  private readonly _sum = new Int32Array(3);
  private readonly _minimum = new Uint8Array(3);
  private readonly _maximum = new Uint8Array(3);
  private readonly _weightedSum = new Int32Array(3);

  public transcode(block: UastcBlock, pixels: Uint8Array, destination: Uint8Array, offset: number, alpha: boolean): void {
    if (alpha) {
      this._alpha(block, pixels, destination, offset);
      offset += 8;
    }

    if (block.mode === 8) {
      this._solid(block.solid[0]!, block.solid[1]!, block.solid[2]!, destination, offset);

      return;
    }

    const mapping = weightMappings[block.weightBits]!;

    if (block.bc1Hint0) {
      for (let channel = 0; channel < 3; channel++) {
        const scale = channel === 1 ? 63 : 31;
        this._low[channel] = Math.floor((block.rgbaEndpoints[channel * 2]! * scale + 127) / 255);
        this._high[channel] = Math.floor((block.rgbaEndpoints[channel * 2 + 1]! * scale + 127) / 255);
      }

      for (let pixel = 0; pixel < 16; pixel++) {
        this._selectors[pixel] = fromRawSelector[mapping[block.weights[pixel * block.planes]!]!]!;
      }

      this._pack(destination, offset);

      return;
    }

    let sumR = 0;
    let sumG = 0;
    let sumB = 0;
    let minR = 255;
    let minG = 255;
    let minB = 255;
    let maxR = 0;
    let maxG = 0;
    let maxB = 0;

    for (let pixel = 0; pixel < 64; pixel += 4) {
      const r = pixels[pixel]!;
      const g = pixels[pixel + 1]!;
      const b = pixels[pixel + 2]!;
      sumR += r;
      sumG += g;
      sumB += b;
      minR = Math.min(minR, r);
      minG = Math.min(minG, g);
      minB = Math.min(minB, b);
      maxR = Math.max(maxR, r);
      maxG = Math.max(maxG, g);
      maxB = Math.max(maxB, b);
    }

    this._sum[0] = sumR;
    this._sum[1] = sumG;
    this._sum[2] = sumB;
    this._minimum[0] = minR;
    this._minimum[1] = minG;
    this._minimum[2] = minB;
    this._maximum[0] = maxR;
    this._maximum[1] = maxG;
    this._maximum[2] = maxB;

    if (block.bc1Hint1) {
      for (let pixel = 0; pixel < 16; pixel++) {
        this._selectors[pixel] = fromRawSelector[mapping[block.weights[pixel * block.planes]!]!]!;
      }
    } else {
      if (this._minimum[0] === this._maximum[0] && this._minimum[1] === this._maximum[1] && this._minimum[2] === this._maximum[2]) {
        this._solid(this._minimum[0], this._minimum[1], this._minimum[2], destination, offset);

        return;
      }

      this._principalAxis(pixels);
      this._findSelectors(pixels);
    }

    this._leastSquares(pixels);
    this._findSelectors(pixels);
    this._pack(destination, offset);
  }

  private _principalAxis(pixels: Uint8Array): void {
    const averageR = (this._sum[0]! + 8) >>> 4;
    const averageG = (this._sum[1]! + 8) >>> 4;
    const averageB = (this._sum[2]! + 8) >>> 4;
    let rr = 0;
    let rg = 0;
    let rb = 0;
    let gg = 0;
    let gb = 0;
    let bb = 0;

    for (let pixel = 0; pixel < 64; pixel += 4) {
      const r = pixels[pixel]! - averageR;
      const g = pixels[pixel + 1]! - averageG;
      const b = pixels[pixel + 2]! - averageB;
      rr += r * r;
      rg += r * g;
      rb += r * b;
      gg += g * g;
      gb += g * b;
      bb += b * b;
    }

    const covarianceScale = float(1 / 255);
    const cov0 = float(rr * covarianceScale);
    const cov1 = float(rg * covarianceScale);
    const cov2 = float(rb * covarianceScale);
    const cov3 = float(gg * covarianceScale);
    const cov4 = float(gb * covarianceScale);
    const cov5 = float(bb * covarianceScale);
    let x = this._maximum[0]! - this._minimum[0]!;
    let y = this._maximum[1]! - this._minimum[1]!;
    let z = this._maximum[2]! - this._minimum[2]!;

    for (let iteration = 0; iteration < 4; iteration++) {
      const r = float(float(float(x * cov0) + float(y * cov1)) + float(z * cov2));
      const g = float(float(float(x * cov1) + float(y * cov3)) + float(z * cov4));
      const b = float(float(float(x * cov2) + float(y * cov4)) + float(z * cov5));
      x = r;
      y = g;
      z = b;
    }

    const magnitude = Math.max(Math.abs(x), Math.abs(y), Math.abs(z));
    const multiplier = magnitude >= 2 ? float(1024 / magnitude) : 0;
    const axisR = magnitude >= 2 ? Math.trunc(float(x * multiplier)) : 306;
    const axisG = magnitude >= 2 ? Math.trunc(float(y * multiplier)) : 601;
    const axisB = magnitude >= 2 ? Math.trunc(float(z * multiplier)) : 117;
    let lowDot = Number.POSITIVE_INFINITY;
    let highDot = Number.NEGATIVE_INFINITY;
    let lowIndex = 0;
    let highIndex = 0;

    for (let pixel = 0; pixel < 16; pixel++) {
      const dot = pixels[pixel * 4]! * axisR + pixels[pixel * 4 + 1]! * axisG + pixels[pixel * 4 + 2]! * axisB;

      if (dot < lowDot) {
        lowDot = dot;
        lowIndex = pixel;
      }

      if (dot > highDot) {
        highDot = dot;
        highIndex = pixel;
      }
    }

    for (let channel = 0; channel < 3; channel++) {
      const scale = channel === 1 ? 63 : 31;
      const low = pixels[lowIndex * 4 + channel]! * scale + 128;
      const high = pixels[highIndex * 4 + channel]! * scale + 128;
      this._low[channel] = (low + (low >>> 8)) >>> 8;
      this._high[channel] = (high + (high >>> 8)) >>> 8;
    }
  }

  private _findSelectors(pixels: Uint8Array): void {
    const lowR = (this._low[0]! << 3) | (this._low[0]! >>> 2);
    const lowG = (this._low[1]! << 2) | (this._low[1]! >>> 4);
    const lowB = (this._low[2]! << 3) | (this._low[2]! >>> 2);
    const highR = (this._high[0]! << 3) | (this._high[0]! >>> 2);
    const highG = (this._high[1]! << 2) | (this._high[1]! >>> 4);
    const highB = (this._high[2]! << 3) | (this._high[2]! >>> 2);
    const r = highR - lowR;
    const g = highG - lowG;
    const b = highB - lowB;
    const dot0 = lowR * r + lowG * g + lowB * b;
    const dot1 = Math.floor((lowR * 2 + highR) / 3) * r + Math.floor((lowG * 2 + highG) / 3) * g + Math.floor((lowB * 2 + highB) / 3) * b;
    const dot2 = Math.floor((highR * 2 + lowR) / 3) * r + Math.floor((highG * 2 + lowG) / 3) * g + Math.floor((highB * 2 + lowB) / 3) * b;
    const dot3 = highR * r + highG * g + highB * b;
    const first = dot0 + dot1;
    const second = dot1 + dot2;
    const third = dot2 + dot3;

    for (let pixel = 0; pixel < 16; pixel++) {
      const dot = (pixels[pixel * 4]! * r + pixels[pixel * 4 + 1]! * g + pixels[pixel * 4 + 2]! * b) * 2;
      this._selectors[pixel] = 3 - Number(dot <= first) - Number(dot < second) - Number(dot < third);
    }
  }

  private _leastSquares(pixels: Uint8Array): void {
    let accumulator = 0;
    let weightedR = 0;
    let weightedG = 0;
    let weightedB = 0;

    for (let pixel = 0; pixel < 16; pixel++) {
      const selector = this._selectors[pixel]!;
      accumulator += normalEquationWeights[selector]!;
      weightedR += selector * pixels[pixel * 4]!;
      weightedG += selector * pixels[pixel * 4 + 1]!;
      weightedB += selector * pixels[pixel * 4 + 2]!;
    }

    this._weightedSum[0] = weightedR;
    this._weightedSum[1] = weightedG;
    this._weightedSum[2] = weightedB;

    const z00 = (accumulator >>> 16) & 255;
    const z10 = (accumulator >>> 8) & 255;
    const z11 = accumulator & 255;
    const determinant = z00 * z11 - z10 * z10;

    if (determinant === 0) {
      for (let channel = 0; channel < 3; channel++) {
        const pair = solidTables[(channel === 1 ? 256 : 0) + ((this._sum[channel]! + 8) >>> 4)]!;
        this._low[channel] = pair & 63;
        this._high[channel] = pair >>> 6;
      }

      return;
    }

    const inverse = float(3 / determinant);
    const a = float(z11 * inverse);
    const b = float(-z10 * inverse);
    const c = float(z00 * inverse);

    for (let channel = 0; channel < 3; channel++) {
      const q0 = this._weightedSum[channel]!;
      const q1 = this._sum[channel]! * 3 - q0;
      let low = float(float(a * q0) + float(b * q1));
      let high = float(float(b * q0) + float(c * q1));

      if ((low < 0 || high > 255) && this._minimum[channel] === this._maximum[channel]) {
        low = high = this._minimum[channel]!;
      }

      const maximum = channel === 1 ? 63 : 31;
      const scale = float(maximum / 255);
      this._low[channel] = Math.max(0, Math.min(maximum, Math.trunc(float(float(low * scale) + 0.5))));
      this._high[channel] = Math.max(0, Math.min(maximum, Math.trunc(float(float(high * scale) + 0.5))));
    }
  }

  private _solid(r: number, g: number, b: number, destination: Uint8Array, offset: number): void {
    const red = solidTables[r]!;
    const green = solidTables[256 + g]!;
    const blue = solidTables[b]!;
    this._low[0] = red & 63;
    this._low[1] = green & 63;
    this._low[2] = blue & 63;
    this._high[0] = red >>> 6;
    this._high[1] = green >>> 6;
    this._high[2] = blue >>> 6;
    this._selectors.fill(1);
    this._pack(destination, offset);
  }

  private _pack(destination: Uint8Array, offset: number): void {
    let low = (this._low[0]! << 11) | (this._low[1]! << 5) | this._low[2]!;
    let high = (this._high[0]! << 11) | (this._high[1]! << 5) | this._high[2]!;
    let constantSelector = -1;

    // BC3's color block must never enter BC1's three-color/punchthrough mode.
    if (low === high) {
      if (high > 0) {
        high--;
        constantSelector = 0;
      } else {
        low = 1;
        constantSelector = 1;
      }
    }

    let invert = 0;

    if (low < high) {
      const value = low;
      low = high;
      high = value;
      invert = 1;
    }

    destination[offset] = low;
    destination[offset + 1] = low >>> 8;
    destination[offset + 2] = high;
    destination[offset + 3] = high >>> 8;

    for (let row = 0; row < 4; row++) {
      let selectors = 0;

      for (let column = 0; column < 4; column++) {
        const selector = constantSelector >= 0 ? constantSelector : toRawSelector[this._selectors[row * 4 + column]!]!;
        selectors |= (selector ^ invert) << (column * 2);
      }

      destination[offset + 4 + row] = selectors;
    }
  }

  private _alpha(block: UastcBlock, pixels: Uint8Array, destination: Uint8Array, offset: number): void {
    let minimum = 255;
    let maximum = 0;

    if (block.mode === 8) {
      minimum = maximum = block.solid[3]!;
    } else {
      for (let pixel = 0; pixel < 16; pixel++) {
        minimum = Math.min(minimum, pixels[pixel * 4 + 3]!);
        maximum = Math.max(maximum, pixels[pixel * 4 + 3]!);
      }
    }

    destination[offset] = maximum;
    destination[offset + 1] = minimum;
    destination.fill(0, offset + 2, offset + 8);

    if (minimum === maximum) {
      return;
    }

    const delta = maximum - minimum;
    // Sixteen 3-bit BC4 selectors, least significant first: pixels 0-7 form bytes 2-4.
    let first = 0;
    let second = 0;

    for (let pixel = 0; pixel < 16; pixel++) {
      const value = pixels[pixel * 4 + 3]! * 14 + 4 - minimum * 14;
      let selector = 0;

      for (let threshold = 1; threshold <= 13; threshold += 2) {
        selector += Number(value >= delta * threshold);
      }

      if (pixel < 8) {
        first |= bc4Selectors[selector]! << (pixel * 3);
      } else {
        second |= bc4Selectors[selector]! << ((pixel - 8) * 3);
      }
    }

    destination[offset + 2] = first;
    destination[offset + 3] = first >>> 8;
    destination[offset + 4] = first >>> 16;
    destination[offset + 5] = second;
    destination[offset + 6] = second >>> 8;
    destination[offset + 7] = second >>> 16;
  }
}
