// Adapted from the Apache-2.0 Basis Universal ETC1S reference; see README.md.
import { readBlockWord, writeBlockWord } from './etc1sBc7';
import { bc7Single } from './etc1sBc7Tables';
import { type Etc1sCodebooks } from './Etc1sCodebooks';

const f32 = Math.fround;
const leastSquaresWeights = new Uint32Array([0x000009, 0x010204, 0x040201, 0x090000]);
const expand7 = (value: number): number => (value << 1) | (value >>> 6);
const midpoints = Float32Array.from({ length: 128 }, (_, value) =>
  value === 127 ? 1e15 : f32(f32(f32(expand7(value) / 255) + f32(expand7(value + 1) / 255)) / 2),
);
// Bilinear chroma weights for one block axis: ((position + 2) % 4 + 0.5) / 4.
const chromaWeights = new Float64Array([0.625, 0.875, 0.125, 0.375]);

const quantize = (value: number): number => {
  const clamped = Math.max(0, Math.min(1, value));
  const lower = Math.trunc(f32(clamped * 127));

  return Math.min(127, lower + (clamped > midpoints[lower]! ? 1 : 0));
};

const quantizeByte = (value: number): number => quantize(f32(value * f32(1 / 255)));

const interpolateByte = (low: number, high: number, weight: number): number => {
  const product = (high - low) * weight + 128;

  return low + ((product + (product >> 8)) >> 8);
};

/** BC7 interpolation of 8-bit endpoints with the 2-bit weights 0, 21, 43 and 64. */
const paletteValue = (low: number, high: number, index: number): number => {
  if (index === 0) {
    return low;
  }

  if (index === 3) {
    return high;
  }

  const weight = index === 1 ? 21 : 43;

  return (low * (64 - weight) + high * weight + 32) >>> 6;
};

/**
 * Preserves the reference's ETC1S BC7 chroma postfilter. Only selected blocks are
 * reconstructed, and scratch is bounded to one block; no intermediate RGBA image exists.
 *
 * Neighbor chroma is precomputed per codebook endpoint as exact integers:
 * `2 * Co = r - b` and `4 * Cg = 2g - r - b`. Every reconstructed value equals the
 * reference's quarter-unit float value, so the integer threshold tests and the
 * floating-point interpolation below select identical blocks and bytes.
 */
export class Etc1sBc7Filter {
  private readonly chroma: Int16Array;
  private readonly neighbors = new Int32Array(18);
  private readonly luminance = new Float64Array(16);
  private readonly pixels = new Uint8Array(48);
  private readonly weights = new Uint8Array(16);
  private readonly endpoints = new Uint8Array(6);
  private totalR = 0;
  private totalG = 0;
  private totalB = 0;

  public constructor(
    private readonly output: Uint8Array,
    private readonly width: number,
    private readonly height: number,
    private readonly endpointIndices: Uint16Array,
    books: Etc1sCodebooks,
  ) {
    this.chroma = books.bc7Chroma();
  }

  public process(block: number): void {
    const width = this.width;
    const x = block % width;
    const y = (block - x) / width;
    const neighbors = this.neighbors;
    const chroma = this.chroma;
    const indices = this.endpointIndices;
    const offset = block * 16;
    let destination = 0;

    for (let dy = -1; dy <= 1; dy++) {
      const row = Math.max(0, Math.min(this.height - 1, y + dy)) * width;

      for (let dx = -1; dx <= 1; dx++) {
        const index = indices[row + Math.max(0, Math.min(width - 1, x + dx))]! * 2;
        neighbors[destination++] = chroma[index]!;
        neighbors[destination++] = chroma[index + 1]!;
      }
    }

    const centerCo = neighbors[8]!;
    const centerCg = neighbors[9]!;
    let filter = false;

    // |Co difference| > 10 and |Cg difference| > 10 in the reference's units.
    for (let neighbor = 0; neighbor < 18; neighbor += 2) {
      if (Math.abs(neighbors[neighbor]! - centerCo) > 20 || Math.abs(neighbors[neighbor + 1]! - centerCg) > 40) {
        filter = true;
        break;
      }
    }

    if (filter && this.reconstruct(offset)) {
      this.fit();
      this.pack(offset);
    }
  }

  /** Rebuilds the block's pixels with interpolated neighbor chroma; false when luminance variance is too low. */
  private reconstruct(offset: number): boolean {
    const output = this.output;
    const word0 = readBlockWord(output, offset);
    const word1 = readBlockWord(output, offset + 4);
    const word2 = readBlockWord(output, offset + 8);
    const word3 = readBlockWord(output, offset + 12);
    const lowR = expand7((word0 >>> 8) & 127);
    const highR = expand7((word0 >>> 15) & 127);
    const lowG = expand7((word0 >>> 22) & 127);
    const highG = expand7(((word0 >>> 29) | (word1 << 3)) & 127);
    const lowB = expand7((word1 >>> 4) & 127);
    const highB = expand7((word1 >>> 11) & 127);
    const weights = (word2 >>> 2) | ((word3 & 1) << 30);
    const luminance = this.luminance;
    let sum = 0;
    let squared = 0;

    for (let pixel = 0; pixel < 16; pixel++) {
      const index = pixel === 0 ? weights & 1 : (weights >>> (pixel * 2 - 1)) & 3;
      const value =
        paletteValue(lowR, highR, index) * 0.25 + paletteValue(lowG, highG, index) * 0.5 + paletteValue(lowB, highB, index) * 0.25;
      luminance[pixel] = value;
      sum = f32(sum + value);
      squared = f32(squared + f32(value * value));
    }

    if (f32(f32(squared / 16) - f32(f32(sum / 16) * f32(sum / 16))) < 3) {
      return false;
    }

    const neighbors = this.neighbors;
    const pixels = this.pixels;

    // Each 2x2 quadrant interpolates between the same four neighboring blocks.
    for (let quadrant = 0; quadrant < 4; quadrant++) {
      const quadrantY = quadrant >>> 1;
      const quadrantX = quadrant & 1;
      const corner = (quadrantY * 3 + quadrantX) * 2;
      const coTopStart = neighbors[corner]! * 0.5;
      const coTopSpan = neighbors[corner + 2]! * 0.5 - coTopStart;
      const coBottomStart = neighbors[corner + 6]! * 0.5;
      const coBottomSpan = neighbors[corner + 8]! * 0.5 - coBottomStart;
      const cgTopStart = neighbors[corner + 1]! * 0.25;
      const cgTopSpan = neighbors[corner + 3]! * 0.25 - cgTopStart;
      const cgBottomStart = neighbors[corner + 7]! * 0.25;
      const cgBottomSpan = neighbors[corner + 9]! * 0.25 - cgBottomStart;

      for (let row = quadrantY * 2; row < quadrantY * 2 + 2; row++) {
        const fy = chromaWeights[row]!;

        for (let column = quadrantX * 2; column < quadrantX * 2 + 2; column++) {
          const fx = chromaWeights[column]!;
          const coTop = coTopStart + coTopSpan * fx;
          const coBottom = coBottomStart + coBottomSpan * fx;
          const co = coTop + (coBottom - coTop) * fy;
          const cgTop = cgTopStart + cgTopSpan * fx;
          const cgBottom = cgBottomStart + cgBottomSpan * fx;
          const cg = cgTop + (cgBottom - cgTop) * fy;
          const pixel = row * 4 + column;
          const value = luminance[pixel]!;
          pixels[pixel * 3] = Math.floor(0.5 + Math.max(0, Math.min(255, value + co - cg)));
          pixels[pixel * 3 + 1] = Math.floor(0.5 + Math.max(0, Math.min(255, value + cg)));
          pixels[pixel * 3 + 2] = Math.floor(0.5 + Math.max(0, Math.min(255, value - co - cg)));
        }
      }
    }

    return true;
  }

  private fit(): void {
    const pixels = this.pixels;
    let minR = 255;
    let minG = 255;
    let minB = 255;
    let maxR = 0;
    let maxG = 0;
    let maxB = 0;
    let totalR = 0;
    let totalG = 0;
    let totalB = 0;

    for (let pixel = 0; pixel < 48; pixel += 3) {
      const r = pixels[pixel]!;
      const g = pixels[pixel + 1]!;
      const b = pixels[pixel + 2]!;
      minR = Math.min(minR, r);
      minG = Math.min(minG, g);
      minB = Math.min(minB, b);
      maxR = Math.max(maxR, r);
      maxG = Math.max(maxG, g);
      maxB = Math.max(maxB, b);
      totalR += r;
      totalG += g;
      totalB += b;
    }

    this.totalR = totalR;
    this.totalG = totalG;
    this.totalB = totalB;
    const endpoints = this.endpoints;

    if (minR === maxR && minG === maxG && minB === maxB) {
      const red = bc7Single[minR]!;
      const green = bc7Single[minG]!;
      const blue = bc7Single[minB]!;
      endpoints[0] = red >>> 8;
      endpoints[1] = red;
      endpoints[2] = green >>> 8;
      endpoints[3] = green;
      endpoints[4] = blue >>> 8;
      endpoints[5] = blue;
      this.weights.fill(1);

      return;
    }

    const meanR = (totalR + 8) >>> 4;
    const meanG = (totalG + 8) >>> 4;
    const meanB = (totalB + 8) >>> 4;
    let rr = 0;
    let rg = 0;
    let rb = 0;
    let gg = 0;
    let gb = 0;
    let bb = 0;

    for (let pixel = 0; pixel < 48; pixel += 3) {
      const r = pixels[pixel]! - meanR;
      const g = pixels[pixel + 1]! - meanG;
      const b = pixels[pixel + 2]! - meanB;
      rr += r * r;
      rg += r * g;
      rb += r * b;
      gg += g * g;
      gb += g * b;
      bb += b * b;
    }

    const variance = Math.max(rr, gg, bb);

    if (variance < 160) {
      endpoints[0] = quantizeByte(interpolateByte(minR, maxR, 16));
      endpoints[1] = quantizeByte(interpolateByte(minR, maxR, 239));
      endpoints[2] = quantizeByte(interpolateByte(minG, maxG, 16));
      endpoints[3] = quantizeByte(interpolateByte(minG, maxG, 239));
      endpoints[4] = quantizeByte(interpolateByte(minB, maxB, 16));
      endpoints[5] = quantizeByte(interpolateByte(minB, maxB, 239));
      this.evaluateWeights();

      return;
    }

    const scale = f32(1 / variance);
    const wx = f32(scale * rr);
    const wy = f32(scale * gg);
    const wz = f32(scale * bb);
    const xr = f32(f32(f32(rr * wx) + f32(rg * wy)) + f32(rb * wz));
    const xg = f32(f32(f32(rg * wx) + f32(gg * wy)) + f32(gb * wz));
    const xb = f32(f32(f32(rb * wx) + f32(gb * wy)) + f32(bb * wz));
    const length = Math.max(Math.abs(xr), Math.abs(xg), Math.abs(xb));
    const normalization = f32(2048 / length);
    const axisR = (length >= 1e-8 ? Math.trunc(f32(xr * normalization)) : 306) << 4;
    const axisG = (length >= 1e-8 ? Math.trunc(f32(xg * normalization)) : 601) << 4;
    const axisB = (length >= 1e-8 ? Math.trunc(f32(xb * normalization)) : 117) << 4;
    let low = Infinity;
    let high = -Infinity;

    for (let pixel = 0; pixel < 16; pixel++) {
      const dot = ((pixels[pixel * 3]! * axisR + pixels[pixel * 3 + 1]! * axisG + pixels[pixel * 3 + 2]! * axisB) & ~15) + pixel;
      low = Math.min(low, dot);
      high = Math.max(high, dot);
    }

    const lowPixel = (low & 15) * 3;
    const highPixel = (high & 15) * 3;
    endpoints[0] = quantizeByte(pixels[lowPixel]!);
    endpoints[1] = quantizeByte(pixels[highPixel]!);
    endpoints[2] = quantizeByte(pixels[lowPixel + 1]!);
    endpoints[3] = quantizeByte(pixels[highPixel + 1]!);
    endpoints[4] = quantizeByte(pixels[lowPixel + 2]!);
    endpoints[5] = quantizeByte(pixels[highPixel + 2]!);
    this.evaluateWeights();
    this.refineEndpoints();
  }

  private evaluateWeights(): void {
    const endpoints = this.endpoints;
    const lowR = expand7(endpoints[0]!);
    const highR = expand7(endpoints[1]!);
    const lowG = expand7(endpoints[2]!);
    const highG = expand7(endpoints[3]!);
    const lowB = expand7(endpoints[4]!);
    const highB = expand7(endpoints[5]!);
    const ar = highR - lowR;
    const ag = highG - lowG;
    const ab = highB - lowB;
    const dot0 = lowR * ar + lowG * ag + lowB * ab;
    const dot1 = paletteValue(lowR, highR, 1) * ar + paletteValue(lowG, highG, 1) * ag + paletteValue(lowB, highB, 1) * ab;
    const dot2 = paletteValue(lowR, highR, 2) * ar + paletteValue(lowG, highG, 2) * ag + paletteValue(lowB, highB, 2) * ab;
    const dot3 = highR * ar + highG * ag + highB * ab;
    const threshold0 = dot0 + dot1;
    const threshold1 = dot1 + dot2;
    const threshold2 = dot2 + dot3;
    const pixels = this.pixels;
    const weights = this.weights;

    for (let pixel = 0; pixel < 16; pixel++) {
      const dot = 2 * (pixels[pixel * 3]! * ar + pixels[pixel * 3 + 1]! * ag + pixels[pixel * 3 + 2]! * ab);
      weights[pixel] = (dot > threshold0 ? 1 : 0) + (dot >= threshold1 ? 1 : 0) + (dot >= threshold2 ? 1 : 0);
    }
  }

  private refineEndpoints(): void {
    const pixels = this.pixels;
    const weights = this.weights;
    let accumulator = 0;
    let r = 0;
    let g = 0;
    let b = 0;

    for (let pixel = 0; pixel < 16; pixel++) {
      const weight = weights[pixel]!;
      accumulator += leastSquaresWeights[weight]!;
      r += weight * pixels[pixel * 3]!;
      g += weight * pixels[pixel * 3 + 1]!;
      b += weight * pixels[pixel * 3 + 2]!;
    }

    const z00 = (accumulator >>> 16) & 255;
    const z10 = (accumulator >>> 8) & 255;
    const z11 = accumulator & 255;
    const determinant = z00 * z11 - z10 * z10;

    if (determinant === 0) {
      return;
    }

    const inverse = f32(f32(3 / 255) / determinant);
    const iz00 = f32(z11 * inverse);
    const iz01 = f32(-z10 * inverse);
    const iz11 = f32(z00 * inverse);
    const endpoints = this.endpoints;
    const otherR = this.totalR * 3 - r;
    const otherG = this.totalG * 3 - g;
    const otherB = this.totalB * 3 - b;
    endpoints[0] = quantize(f32(f32(iz01 * r) + f32(iz11 * otherR)));
    endpoints[1] = quantize(f32(f32(iz00 * r) + f32(iz01 * otherR)));
    endpoints[2] = quantize(f32(f32(iz01 * g) + f32(iz11 * otherG)));
    endpoints[3] = quantize(f32(f32(iz00 * g) + f32(iz01 * otherG)));
    endpoints[4] = quantize(f32(f32(iz01 * b) + f32(iz11 * otherB)));
    endpoints[5] = quantize(f32(f32(iz00 * b) + f32(iz01 * otherB)));
    this.evaluateWeights();
  }

  /** Overwrites only the RGB endpoints (bits 8-49) and color weights (bits 66-96). */
  private pack(offset: number): void {
    const output = this.output;
    const endpoints = this.endpoints;
    const weights = this.weights;
    const invert = (weights[0]! & 2) === 0 ? 0 : 3;
    const first = invert === 0 ? 0 : 1;
    const second = 1 - first;
    const r0 = endpoints[first]! & 127;
    const r1 = endpoints[second]! & 127;
    const g0 = endpoints[2 + first]! & 127;
    const g1 = endpoints[2 + second]! & 127;
    const b0 = endpoints[4 + first]! & 127;
    const b1 = endpoints[4 + second]! & 127;
    let packed = (weights[0]! ^ invert) & 1;

    for (let pixel = 1; pixel < 16; pixel++) {
      packed |= ((weights[pixel]! ^ invert) & 3) << (pixel * 2 - 1);
    }

    const word0 = readBlockWord(output, offset);
    const word1 = readBlockWord(output, offset + 4);
    const word2 = readBlockWord(output, offset + 8);
    const word3 = readBlockWord(output, offset + 12);
    writeBlockWord(output, offset, (word0 & 255) | (r0 << 8) | (r1 << 15) | (g0 << 22) | (g1 << 29));
    writeBlockWord(output, offset + 4, (word1 & ~0x3ffff) | (g1 >>> 3) | (b0 << 4) | (b1 << 11));
    writeBlockWord(output, offset + 8, (word2 & 3) | (packed << 2));
    writeBlockWord(output, offset + 12, (word3 & ~1) | (packed >>> 30));
  }
}
