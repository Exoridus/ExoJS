import { readFileSync } from 'node:fs';

import { describe, expect, test } from 'vitest';

import { Etc1sTranscoder } from '#assets/factories/basis/native/etc1s/Etc1sTranscoder';
import { parseKtx2Descriptor } from '#assets/factories/ktx2Descriptor';

import { transcodeBasisReference } from './basis-reference';

// Test-only canonical code writer. No runtime codec tables or conversion helpers are used.
const codeLengthOrder = [17, 18, 19, 20, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15, 16];
const codeLengthAlphabet = Array.from({ length: 21 }, (_, index) => (index < 11 ? 4 : 5));

class PaletteWriter {
  private readonly bytes: number[] = [];
  private position = 0;

  public write(value: number, width: number): void {
    for (let bit = 0; bit < width; bit++) {
      const byte = this.position >>> 3;
      this.bytes[byte] = (this.bytes[byte] ?? 0) | (((value >>> bit) & 1) << (this.position & 7));
      this.position++;
    }
  }

  public symbol(lengths: readonly number[], symbol: number): void {
    const width = lengths[symbol]!;
    let code = 0;

    for (let bit = 1; bit < width; bit++) {
      code = (code + lengths.filter(length => length === bit).length) * 2;
    }

    code += lengths.slice(0, symbol).filter(length => length === width).length;

    for (let bit = width - 1; bit >= 0; bit--) {
      this.write((code >>> bit) & 1, 1);
    }
  }

  public table(lengths: readonly number[]): void {
    this.write(lengths.length, 14);
    this.write(21, 5);

    for (const index of codeLengthOrder) {
      this.write(codeLengthAlphabet[index]!, 3);
    }

    for (const length of lengths) {
      this.symbol(codeLengthAlphabet, length);
    }
  }

  public finish(): Uint8Array<ArrayBuffer> {
    return Uint8Array.from(this.bytes);
  }
}

const uniform = (count: number, width: number): number[] => Array.from({ length: count }, () => width);
const colorLengths = uniform(32, 5);
const intensityLengths = uniform(8, 3);
const deltaLengths = uniform(512, 9);
const selectorLengths = uniform(16, 4);
const predictionLengths = [...uniform(255, 0), 1];
const selectorSets = [
  [0],
  [1],
  [2],
  [3],
  [0, 1],
  [0, 2],
  [0, 3],
  [1, 2],
  [1, 3],
  [2, 3],
  [0, 1, 2],
  [0, 1, 3],
  [0, 2, 3],
  [1, 2, 3],
  [0, 1, 2, 3],
  [3, 2, 1, 0],
];

const paletteStreams = (replicateAlphaRed: boolean): { endpoints: Uint8Array; selectors: Uint8Array; tables: Uint8Array } => {
  const endpointWriter = new PaletteWriter();

  for (let channel = 0; channel < 3; channel++) {
    endpointWriter.table(colorLengths);
  }

  endpointWriter.table(intensityLengths);
  endpointWriter.write(0, 1);
  const previous = [16, 16, 16];
  let previousIntensity = 0;

  for (let endpoint = 0; endpoint < 512; endpoint++) {
    const intensity = (endpoint & 255) >>> 5;
    const color = endpoint & 31;
    endpointWriter.symbol(intensityLengths, (intensity - previousIntensity) & 7);
    previousIntensity = intensity;
    const rgb =
      endpoint >= 256 && replicateAlphaRed
        ? [color, color, color]
        : [color, (color * 13 + intensity * 3) & 31, (color * 7 + intensity * 11) & 31];

    for (let channel = 0; channel < 3; channel++) {
      endpointWriter.symbol(colorLengths, (rgb[channel]! - previous[channel]!) & 31);
      previous[channel] = rgb[channel]!;
    }
  }

  const selectorWriter = new PaletteWriter();
  selectorWriter.write(4, 3); // Local, non-hybrid, raw selectors.

  for (const set of selectorSets) {
    for (let row = 0; row < 4; row++) {
      let packed = 0;

      for (let column = 0; column < 4; column++) {
        packed |= set[(row * 4 + column) % set.length]! << (column * 2);
      }

      selectorWriter.write(packed, 8);
    }
  }

  const tableWriter = new PaletteWriter();
  tableWriter.table(predictionLengths);
  tableWriter.table(deltaLengths);
  tableWriter.table(selectorLengths);
  tableWriter.table([1]);
  tableWriter.write(1, 13);

  return { endpoints: endpointWriter.finish(), selectors: selectorWriter.finish(), tables: tableWriter.finish() };
};

const imageStream = (alpha: boolean): Uint8Array => {
  const writer = new PaletteWriter();
  let previous = 0;

  for (let block = 0; block < 4096; block++) {
    const x = block & 63;
    const y = block >>> 6;

    if ((x & 1) === 0 && (y & 1) === 0) {
      writer.symbol(predictionLengths, 255); // Four endpoint deltas per 2x2 quadrant.
    }

    const endpoint = alpha ? 256 + ((block * 73 + 19) & 255) : block & 255;
    writer.symbol(deltaLengths, (endpoint - previous) & 511);
    previous = endpoint;
    writer.symbol(selectorLengths, (block >>> 8) ^ (alpha ? 15 : 0));
  }

  return writer.finish();
};

const paletteTexture = (alpha: boolean, replicateAlphaRed = false): Uint8Array<ArrayBuffer> => {
  const template = Uint8Array.from(readFileSync(`test/fixtures/basis/etc1s-${alpha ? 'alpha' : 'opaque'}-linear.ktx2`));
  const original = new DataView(template.buffer);
  const dfd = template.subarray(original.getUint32(48, true), original.getUint32(48, true) + original.getUint32(52, true));
  const streams = paletteStreams(replicateAlphaRed);
  const rgb = imageStream(false);
  const alphaBytes = alpha ? imageStream(true) : new Uint8Array();
  const globalOffset = Math.ceil((104 + dfd.length) / 8) * 8;
  const globalLength = 40 + streams.endpoints.length + streams.selectors.length + streams.tables.length;
  const imageOffset = Math.ceil((globalOffset + globalLength) / 8) * 8;
  const imageLength = rgb.length + alphaBytes.length;
  const bytes = new Uint8Array(imageOffset + imageLength);
  const view = new DataView(bytes.buffer);
  bytes.set(template.subarray(0, 80));
  bytes.set(dfd, 104);

  for (const [offset, value] of [
    [20, 256],
    [24, 256],
    [40, 1],
    [48, 104],
    [52, dfd.length],
    [56, 0],
    [60, 0],
    [64, globalOffset],
    [68, 0],
    [72, globalLength],
    [76, 0],
    [80, imageOffset],
    [88, imageLength],
  ]) {
    view.setUint32(offset!, value!, true);
  }

  view.setUint16(globalOffset, 512, true);
  view.setUint16(globalOffset + 2, 16, true);
  view.setUint32(globalOffset + 4, streams.endpoints.length, true);
  view.setUint32(globalOffset + 8, streams.selectors.length, true);
  view.setUint32(globalOffset + 12, streams.tables.length, true);
  view.setUint32(globalOffset + 28, rgb.length, true);
  view.setUint32(globalOffset + 32, alpha ? rgb.length : 0, true);
  view.setUint32(globalOffset + 36, alphaBytes.length, true);
  bytes.set(streams.endpoints, globalOffset + 40);
  bytes.set(streams.selectors, globalOffset + 40 + streams.endpoints.length);
  bytes.set(streams.tables, globalOffset + 40 + streams.endpoints.length + streams.selectors.length);
  bytes.set(rgb, imageOffset);
  bytes.set(alphaBytes, imageOffset + rgb.length);

  return bytes;
};

describe('independent ETC1S target palette review', () => {
  test.each([false, true].flatMap(alpha => (alpha ? [1, 3, 6, 10, 13] : [0, 1, 2, 3, 6, 10, 13]).map(target => ({ alpha, target }))))(
    'full endpoint/intensity/selector sweep alpha=$alpha target=$target matches reference bytes',
    async ({ alpha, target }) => {
      const bytes = paletteTexture(alpha);
      const native = new Etc1sTranscoder(bytes, parseKtx2Descriptor(bytes.buffer, 'palette review'));

      while (!native.initializeBatch(7)) {
        /* Bound initialization independently of the production worker. */
      }

      // Some reference targets read G from the AAA slice. Replicate its authored
      // R into the unused channels to get the same logical alpha in that oracle.
      const expected = (await transcodeBasisReference(alpha ? paletteTexture(true, true) : bytes, target))[0]!;
      const level = native.startLevel(0, target);

      while (!level.nextBatch(13)) {
        /* Include BC7 filter checkpoints within independently chosen boundaries. */
      }

      expect(level.data).toEqual(expected);
    },
  );
});
