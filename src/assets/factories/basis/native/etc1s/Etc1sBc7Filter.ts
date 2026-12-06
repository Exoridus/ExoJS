import { checkedValue } from './checkedValue';
// Adapted from the Apache-2.0 Basis Universal ETC1S reference; see README.md.
import { bc7Single } from './etc1sBc7Tables';
import { type Etc1sCodebooks } from './Etc1sCodebooks';
import { getBlockBits, setBlockBits } from './targetHelpers';

const f32 = Math.fround;
const interpolationWeights = new Uint8Array([0, 21, 43, 64]);
const leastSquaresWeights = new Uint32Array([0x000009, 0x010204, 0x040201, 0x090000]);
const expand7 = (value: number): number => (value << 1) | (value >>> 6);
const midpoints = Float32Array.from({ length: 128 }, (_, value) =>
  value === 127 ? 1e15 : f32(f32(f32(expand7(value) / 255) + f32(expand7(value + 1) / 255)) / 2),
);

const quantize = (value: number): number => {
  const clamped = Math.max(0, Math.min(1, value));
  const lower = Math.trunc(f32(clamped * 127));

  return Math.min(127, lower + (clamped > checkedValue(midpoints[lower]) ? 1 : 0));
};

const quantizeByte = (value: number): number => quantize(f32(value * f32(1 / 255)));

const interpolateByte = (low: number, high: number, weight: number): number => {
  const product = (high - low) * weight + 128;

  return low + ((product + (product >> 8)) >> 8);
};

/**
 * Preserves the reference's ETC1S BC7 chroma postfilter. Only selected blocks are
 * reconstructed, and scratch is bounded to one block; no intermediate RGBA image exists.
 */
export class Etc1sBc7Filter {
  private readonly neighborChroma = new Float32Array(18);
  private readonly palette = new Uint8Array(12);
  private readonly luminance = new Float32Array(16);
  private readonly pixels = new Uint8Array(48);
  private readonly weights = new Uint8Array(16);
  private readonly endpoints = new Uint8Array(6);
  private readonly minimum = new Uint8Array(3);
  private readonly maximum = new Uint8Array(3);
  private readonly totals = new Uint32Array(3);
  private readonly covariance = new Int32Array(6);
  private readonly dots = new Int32Array(4);

  public constructor(
    private readonly output: Uint8Array,
    private readonly width: number,
    private readonly height: number,
    private readonly endpointIndices: Uint16Array,
    private readonly books: Etc1sCodebooks,
  ) {}

  public process(block: number): void {
    const x = block % this.width;
    const y = Math.floor(block / this.width);
    const offset = block * 16;
    const colors = this.books.endpoints;

    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const index =
          checkedValue(
            this.endpointIndices[
              Math.max(0, Math.min(this.height - 1, y + dy)) * this.width + Math.max(0, Math.min(this.width - 1, x + dx))
            ],
          ) * 4;
        const r = (checkedValue(colors[index]) << 3) | (checkedValue(colors[index]) >>> 2);
        const g = (checkedValue(colors[index + 1]) << 3) | (checkedValue(colors[index + 1]) >>> 2);
        const b = (checkedValue(colors[index + 2]) << 3) | (checkedValue(colors[index + 2]) >>> 2);
        const destination = ((dy + 1) * 3 + dx + 1) * 2;
        this.neighborChroma[destination] = (r - b) * 0.5;
        this.neighborChroma[destination + 1] = -r * 0.25 + g * 0.5 - b * 0.25;
      }
    }

    let filter = false;

    for (let neighbor = 0; neighbor < 9; neighbor++) {
      if (
        Math.abs(checkedValue(this.neighborChroma[neighbor * 2]) - checkedValue(this.neighborChroma[8])) > 10 ||
        Math.abs(checkedValue(this.neighborChroma[neighbor * 2 + 1]) - checkedValue(this.neighborChroma[9])) > 10
      ) {
        filter = true;
        break;
      }
    }

    if (!filter) {
      return;
    }

    for (let channel = 0; channel < 3; channel++) {
      const low = expand7(getBlockBits(this.output, offset, 8 + channel * 14, 7));
      const high = expand7(getBlockBits(this.output, offset, 15 + channel * 14, 7));

      for (let index = 0; index < 4; index++) {
        const weight = checkedValue(interpolationWeights[index]);
        this.palette[index * 3 + channel] = (low * (64 - weight) + high * weight + 32) >>> 6;
      }
    }

    let sum = 0;
    let squared = 0;
    let bit = 66;

    for (let pixel = 0; pixel < 16; pixel++) {
      const count = pixel === 0 ? 1 : 2;
      const index = getBlockBits(this.output, offset, bit, count) * 3;
      const luminance =
        checkedValue(this.palette[index]) * 0.25 +
        checkedValue(this.palette[index + 1]) * 0.5 +
        checkedValue(this.palette[index + 2]) * 0.25;
      this.luminance[pixel] = luminance;
      sum = f32(sum + luminance);
      squared = f32(squared + f32(luminance * luminance));
      bit += count;
    }

    if (f32(f32(squared / 16) - f32(f32(sum / 16) * f32(sum / 16))) < 3) {
      return;
    }

    for (let row = 0; row < 4; row++) {
      const lowerY = row < 2 ? 0 : 1;
      const fy = (((row + 2) & 3) + 0.5) * 0.25;

      for (let column = 0; column < 4; column++) {
        const lowerX = column < 2 ? 0 : 1;
        const fx = (((column + 2) & 3) + 0.5) * 0.25;
        const corner = (lowerY * 3 + lowerX) * 2;
        let co = 0;
        let cg = 0;

        for (let component = 0; component < 2; component++) {
          const a = checkedValue(this.neighborChroma[corner + component]);
          const b = checkedValue(this.neighborChroma[corner + 2 + component]);
          const c = checkedValue(this.neighborChroma[corner + 6 + component]);
          const d = checkedValue(this.neighborChroma[corner + 8 + component]);
          const ab = a + (b - a) * fx;
          const cd = c + (d - c) * fx;
          const value = ab + (cd - ab) * fy;

          if (component === 0) {
            co = value;
          } else {
            cg = value;
          }
        }

        const pixel = row * 4 + column;
        const luminance = checkedValue(this.luminance[pixel]);
        this.pixels[pixel * 3] = Math.floor(0.5 + Math.max(0, Math.min(255, luminance + co - cg)));
        this.pixels[pixel * 3 + 1] = Math.floor(0.5 + Math.max(0, Math.min(255, luminance + cg)));
        this.pixels[pixel * 3 + 2] = Math.floor(0.5 + Math.max(0, Math.min(255, luminance - co - cg)));
      }
    }

    this.fit();
    this.pack(offset);
  }

  private fit(): void {
    this.minimum.fill(255);
    this.maximum.fill(0);
    this.totals.fill(0);
    this.covariance.fill(0);

    for (let pixel = 0; pixel < 16; pixel++) {
      for (let channel = 0; channel < 3; channel++) {
        const value = checkedValue(this.pixels[pixel * 3 + channel]);
        this.minimum[channel] = Math.min(checkedValue(this.minimum[channel]), value);
        this.maximum[channel] = Math.max(checkedValue(this.maximum[channel]), value);
        this.totals[channel] = checkedValue(this.totals[channel]) + value;
      }
    }

    if (
      checkedValue(this.minimum[0]) === checkedValue(this.maximum[0]) &&
      checkedValue(this.minimum[1]) === checkedValue(this.maximum[1]) &&
      checkedValue(this.minimum[2]) === checkedValue(this.maximum[2])
    ) {
      for (let channel = 0; channel < 3; channel++) {
        const pair = checkedValue(bc7Single[checkedValue(this.minimum[channel])]);
        this.endpoints[channel * 2] = pair >>> 8;
        this.endpoints[channel * 2 + 1] = pair & 255;
      }

      this.weights.fill(1);

      return;
    }

    const meanR = (checkedValue(this.totals[0]) + 8) >>> 4;
    const meanG = (checkedValue(this.totals[1]) + 8) >>> 4;
    const meanB = (checkedValue(this.totals[2]) + 8) >>> 4;

    for (let pixel = 0; pixel < 16; pixel++) {
      const r = checkedValue(this.pixels[pixel * 3]) - meanR;
      const g = checkedValue(this.pixels[pixel * 3 + 1]) - meanG;
      const b = checkedValue(this.pixels[pixel * 3 + 2]) - meanB;
      this.covariance[0] = checkedValue(this.covariance[0]) + r * r;
      this.covariance[1] = checkedValue(this.covariance[1]) + r * g;
      this.covariance[2] = checkedValue(this.covariance[2]) + r * b;
      this.covariance[3] = checkedValue(this.covariance[3]) + g * g;
      this.covariance[4] = checkedValue(this.covariance[4]) + g * b;
      this.covariance[5] = checkedValue(this.covariance[5]) + b * b;
    }

    const variance = Math.max(checkedValue(this.covariance[0]), checkedValue(this.covariance[3]), checkedValue(this.covariance[5]));

    if (variance < 160) {
      for (let channel = 0; channel < 3; channel++) {
        this.endpoints[channel * 2] = quantizeByte(
          interpolateByte(checkedValue(this.minimum[channel]), checkedValue(this.maximum[channel]), 16),
        );
        this.endpoints[channel * 2 + 1] = quantizeByte(
          interpolateByte(checkedValue(this.minimum[channel]), checkedValue(this.maximum[channel]), 239),
        );
      }

      this.evaluateWeights();

      return;
    }

    const scale = f32(1 / variance);
    const wx = f32(scale * checkedValue(this.covariance[0]));
    const wy = f32(scale * checkedValue(this.covariance[3]));
    const wz = f32(scale * checkedValue(this.covariance[5]));
    const xr = f32(
      f32(f32(checkedValue(this.covariance[0]) * wx) + f32(checkedValue(this.covariance[1]) * wy)) +
        f32(checkedValue(this.covariance[2]) * wz),
    );
    const xg = f32(
      f32(f32(checkedValue(this.covariance[1]) * wx) + f32(checkedValue(this.covariance[3]) * wy)) +
        f32(checkedValue(this.covariance[4]) * wz),
    );
    const xb = f32(
      f32(f32(checkedValue(this.covariance[2]) * wx) + f32(checkedValue(this.covariance[4]) * wy)) +
        f32(checkedValue(this.covariance[5]) * wz),
    );
    const length = Math.max(Math.abs(xr), Math.abs(xg), Math.abs(xb));
    const normalization = f32(2048 / length);
    const axisR = (length >= 1e-8 ? Math.trunc(f32(xr * normalization)) : 306) << 4;
    const axisG = (length >= 1e-8 ? Math.trunc(f32(xg * normalization)) : 601) << 4;
    const axisB = (length >= 1e-8 ? Math.trunc(f32(xb * normalization)) : 117) << 4;
    let low = Infinity;
    let high = -Infinity;

    for (let pixel = 0; pixel < 16; pixel++) {
      const dot =
        ((checkedValue(this.pixels[pixel * 3]) * axisR +
          checkedValue(this.pixels[pixel * 3 + 1]) * axisG +
          checkedValue(this.pixels[pixel * 3 + 2]) * axisB) &
          ~15) +
        pixel;
      low = Math.min(low, dot);
      high = Math.max(high, dot);
    }

    for (let channel = 0; channel < 3; channel++) {
      this.endpoints[channel * 2] = quantizeByte(checkedValue(this.pixels[(low & 15) * 3 + channel]));
      this.endpoints[channel * 2 + 1] = quantizeByte(checkedValue(this.pixels[(high & 15) * 3 + channel]));
    }

    this.evaluateWeights();
    this.refineEndpoints();
  }

  private evaluateWeights(): void {
    for (let channel = 0; channel < 3; channel++) {
      const low = expand7(checkedValue(this.endpoints[channel * 2]));
      const high = expand7(checkedValue(this.endpoints[channel * 2 + 1]));

      for (let index = 0; index < 4; index++) {
        const weight = checkedValue(interpolationWeights[index]);
        this.palette[index * 3 + channel] = (low * (64 - weight) + high * weight + 32) >>> 6;
      }
    }

    const ar = checkedValue(this.palette[9]) - checkedValue(this.palette[0]);
    const ag = checkedValue(this.palette[10]) - checkedValue(this.palette[1]);
    const ab = checkedValue(this.palette[11]) - checkedValue(this.palette[2]);

    for (let index = 0; index < 4; index++) {
      this.dots[index] =
        checkedValue(this.palette[index * 3]) * ar +
        checkedValue(this.palette[index * 3 + 1]) * ag +
        checkedValue(this.palette[index * 3 + 2]) * ab;
    }

    const threshold0 = checkedValue(this.dots[0]) + checkedValue(this.dots[1]);
    const threshold1 = checkedValue(this.dots[1]) + checkedValue(this.dots[2]);
    const threshold2 = checkedValue(this.dots[2]) + checkedValue(this.dots[3]);

    for (let pixel = 0; pixel < 16; pixel++) {
      const dot =
        2 *
        (checkedValue(this.pixels[pixel * 3]) * ar +
          checkedValue(this.pixels[pixel * 3 + 1]) * ag +
          checkedValue(this.pixels[pixel * 3 + 2]) * ab);
      this.weights[pixel] = (dot > threshold0 ? 1 : 0) + (dot >= threshold1 ? 1 : 0) + (dot >= threshold2 ? 1 : 0);
    }
  }

  private refineEndpoints(): void {
    let accumulator = 0;
    let r = 0;
    let g = 0;
    let b = 0;

    for (let pixel = 0; pixel < 16; pixel++) {
      const weight = checkedValue(this.weights[pixel]);
      accumulator += checkedValue(leastSquaresWeights[weight]);
      r += weight * checkedValue(this.pixels[pixel * 3]);
      g += weight * checkedValue(this.pixels[pixel * 3 + 1]);
      b += weight * checkedValue(this.pixels[pixel * 3 + 2]);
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

    for (let channel = 0; channel < 3; channel++) {
      let value = b;

      if (channel === 0) {
        value = r;
      } else if (channel === 1) {
        value = g;
      }

      const other = checkedValue(this.totals[channel]) * 3 - value;
      const high = f32(f32(iz00 * value) + f32(iz01 * other));
      const low = f32(f32(iz01 * value) + f32(iz11 * other));
      this.endpoints[channel * 2] = quantize(low);
      this.endpoints[channel * 2 + 1] = quantize(high);
    }

    this.evaluateWeights();
  }

  private pack(offset: number): void {
    const invert = (checkedValue(this.weights[0]) & 2) === 0 ? 0 : 3;

    for (let channel = 0; channel < 3; channel++) {
      setBlockBits(this.output, offset, 8 + channel * 14, checkedValue(this.endpoints[channel * 2 + (invert === 0 ? 0 : 1)]), 7);
      setBlockBits(this.output, offset, 15 + channel * 14, checkedValue(this.endpoints[channel * 2 + (invert === 0 ? 1 : 0)]), 7);
    }

    let bit = 66;

    for (let pixel = 0; pixel < 16; pixel++) {
      const count = pixel === 0 ? 1 : 2;
      setBlockBits(this.output, offset, bit, checkedValue(this.weights[pixel]) ^ invert, count);
      bit += count;
    }
  }
}
