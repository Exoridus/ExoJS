import { readFileSync } from 'node:fs';

import { describe, expect, test } from 'vitest';

import { Etc1sBitReader } from '#assets/factories/basis/native/etc1s/Etc1sBitReader';
import { Etc1sCodebooks } from '#assets/factories/basis/native/etc1s/Etc1sCodebooks';
import { Etc1sSliceDecoder } from '#assets/factories/basis/native/etc1s/Etc1sSliceDecoder';
import { Etc1sTranscoder } from '#assets/factories/basis/native/etc1s/Etc1sTranscoder';
import { parseKtx2Descriptor } from '#assets/factories/ktx2Descriptor';

import { transcodeBasisReference } from './basis-reference';

// Independently authored format streams exercise paths that ordinary encoders may rarely choose.
const lengthOrder = [17, 18, 19, 20, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15, 16];
const lengthAlphabet = Array.from({ length: 21 }, (_, index) => (index < 11 ? 4 : 5));
const colors = Array.from({ length: 32 }, () => 5);
const intensities = Array.from({ length: 8 }, () => 3);
const predictions = [1, ...Array.from({ length: 256 }, () => 9)];
const deltas = [2, 2, 2, 2];
const selectors = Array.from({ length: 8 }, () => 3);
const runs = Array.from({ length: 64 }, () => 6);
const selectorRows = [
  [0, 0, 0, 0],
  [85, 85, 85, 85],
  [228, 228, 228, 228],
  [0, 85, 170, 255],
];
const expectedEndpoints = [16, 16, 16, 0, 20, 20, 20, 1, 12, 12, 12, 7, 31, 31, 31, 3];
const expectedSelectors = [0, 1, 2, 1, 1, 1, 1, 1, 3, 3, 3, 3, 3, 3, 3, 3];

class StreamWriter {
  public readonly bytes: number[] = [];
  public position = 0;

  public bits(value: number, count: number): void {
    for (let bit = 0; bit < count; bit++) {
      const byte = this.position >>> 3;
      this.bytes[byte] = (this.bytes[byte] ?? 0) | (((value >>> bit) & 1) << (this.position & 7));
      this.position++;
    }
  }

  public symbol(lengths: number[], symbol: number): void {
    const width = lengths[symbol];
    // Canonical codes assign shorter widths first, then symbols in ascending order.
    let canonical = 0;

    for (let bits = 1; bits < width; bits++) {
      canonical = (canonical + lengths.filter(length => length === bits).length) * 2;
    }

    canonical += lengths.slice(0, symbol).filter(length => length === width).length;

    for (let bit = width - 1; bit >= 0; bit--) {
      this.bits((canonical >>> bit) & 1, 1);
    }
  }

  public table(lengths: number[]): void {
    this.tableHeader(lengths.length);

    for (const length of lengths) {
      this.symbol(lengthAlphabet, length);
    }
  }

  public tableHeader(count: number): void {
    this.bits(count, 14);
    this.bits(lengthOrder.length, 5);

    for (const symbol of lengthOrder) {
      this.bits(lengthAlphabet[symbol], 3);
    }
  }

  public result(): Uint8Array<ArrayBuffer> {
    return Uint8Array.from(this.bytes);
  }
}

const streams = (
  raw: boolean,
  repeatPrediction = true,
): { endpoint: Uint8Array; selector: Uint8Array; tables: Uint8Array; image: Uint8Array } => {
  const endpoint = new StreamWriter();

  for (let channel = 0; channel < 3; channel++) {
    endpoint.table(colors);
  }

  endpoint.table(intensities);
  endpoint.bits(1, 1); // Grayscale endpoints.
  let previousColor = 16;
  let previousIntensity = 0;

  for (let index = 0; index < 4; index++) {
    const value = expectedEndpoints[index * 4];
    const intensity = expectedEndpoints[index * 4 + 3];
    endpoint.symbol(intensities, (intensity - previousIntensity) & 7);
    endpoint.symbol(colors, (value - previousColor) & 31);
    previousColor = value;
    previousIntensity = intensity;
  }

  const selector = new StreamWriter();
  selector.bits(0, 2); // Local, non-hybrid selector codebook.
  selector.bits(raw ? 1 : 0, 1);
  const xorAlphabet = Array.from({ length: 256 }, () => 8);

  if (!raw) {
    selector.table(xorAlphabet);
  }

  for (let index = 0; index < selectorRows.length; index++) {
    for (let row = 0; row < 4; row++) {
      const value = selectorRows[index][row];

      if (raw || index === 0) {
        selector.bits(value, 8);
      } else {
        selector.symbol(xorAlphabet, value ^ selectorRows[index - 1][row]);
      }
    }
  }

  const tables = new StreamWriter();
  tables.table(predictions);
  tables.table(deltas);
  tables.table(selectors);
  tables.table(runs);
  tables.bits(3, 13);
  const image = new StreamWriter();
  const symbols = [0, 1, 2, 6, 5, 7, -1, -1, 3, 6, 5, 7, -1, -1, -1, -1];

  for (let block = 0; block < 16; block++) {
    if (block < 8 && (block & 1) === 0) {
      if (!repeatPrediction || block === 0) {
        image.symbol(predictions, 147); // Delta, left, up, upper-left.
      } else if (block === 2) {
        image.symbol(predictions, 256);
        image.bits(0, 5); // Three repetitions including this quadrant.
      }

      image.symbol(deltas, block === 0 ? 0 : 1);
    }

    const symbol = symbols[block];

    if (symbol >= 0) {
      image.symbol(selectors, symbol);

      if (symbol === 7) {
        image.symbol(runs, block === 5 ? 0 : 63);

        if (block !== 5) {
          image.bits(2, 8); // Escaped run of five blocks.
        }
      }
    }
  }

  return { endpoint: endpoint.result(), selector: selector.result(), tables: tables.result(), image: image.result() };
};

const container = (source: ReturnType<typeof streams>): Uint8Array<ArrayBuffer> => {
  const template = Uint8Array.from(readFileSync('test/fixtures/basis/etc1s-opaque-srgb.ktx2'));
  const header = new DataView(template.buffer);
  const dfd = template.slice(header.getUint32(48, true), header.getUint32(48, true) + header.getUint32(52, true));
  const globalOffset = Math.ceil((104 + dfd.length) / 8) * 8;
  const globalLength = 40 + source.endpoint.length + source.selector.length + source.tables.length;
  const imageOffset = Math.ceil((globalOffset + globalLength) / 8) * 8;
  const bytes = new Uint8Array(imageOffset + source.image.length);
  bytes.set(template.subarray(0, 80));
  bytes.set(dfd, 104);
  const view = new DataView(bytes.buffer);

  for (const [offset, value] of [
    [20, 32],
    [24, 8],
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
    [88, source.image.length],
  ]) {
    view.setUint32(offset, value, true);
  }

  view.setUint16(globalOffset, 4, true);
  view.setUint16(globalOffset + 2, 4, true);
  view.setUint32(globalOffset + 4, source.endpoint.length, true);
  view.setUint32(globalOffset + 8, source.selector.length, true);
  view.setUint32(globalOffset + 12, source.tables.length, true);
  view.setUint32(globalOffset + 28, source.image.length, true);
  bytes.set(source.endpoint, globalOffset + 40);
  bytes.set(source.selector, globalOffset + 40 + source.endpoint.length);
  bytes.set(source.tables, globalOffset + 40 + source.endpoint.length + source.selector.length);
  bytes.set(source.image, imageOffset);

  return bytes;
};

const decode = (bytes: Uint8Array<ArrayBuffer>, target = 13): Uint8Array => {
  const native = new Etc1sTranscoder(bytes, parseKtx2Descriptor(bytes.buffer, 'synthetic ETC1S'));
  let batches = 0;

  while (!native.initializeBatch(1)) {
    if (++batches > 131070) {
      throw new Error('Unbounded codebook processing.');
    }
  }

  const level = native.startLevel(0, target);
  batches = 0;

  while (!level.nextBatch(1)) {
    if (++batches > 64) {
      throw new Error('Unbounded image processing.');
    }
  }

  return level.data;
};

describe('independently authored ETC1S entropy streams', () => {
  test.each([true, false])('raw selectors %s retain the specified endpoints, predictions, histories and runs', raw => {
    const source = streams(raw);
    const books = new Etc1sCodebooks(4, source.endpoint, 4, source.selector, source.tables);
    let batches = 0;

    while (!books.initializeBatch(1)) {
      expect(++batches).toBeLessThan(9);
    }

    expect([...books.endpoints]).toEqual(expectedEndpoints);

    for (let selector = 0; selector < 4; selector++) {
      expect([...books.selectors.subarray(selector * 7, selector * 7 + 4)]).toEqual(selectorRows[selector]);
    }

    const slice = new Etc1sSliceDecoder(source.image, 8, 2, books);

    for (let block = 0; block < 16; block++) {
      expect(slice.next()).toBe((Math.floor((block % 8) / 2) | (expectedSelectors[block] << 16)) >>> 0);
    }

    expect(() => slice.next()).toThrow('no remaining blocks');
  });

  test.each([true, false].flatMap(raw => [0, 1, 2, 3, 6, 10, 13].map(target => ({ raw, target }))))(
    'raw selectors $raw match the official target $target',
    async ({ raw, target }) => {
      const bytes = container(streams(raw));
      const expected = await transcodeBasisReference(bytes, target);
      expect(decode(bytes, target)).toEqual(expected[0]);
    },
  );

  test('explicit and repeated endpoint predictions describe the same pixels', () => {
    expect(decode(container(streams(false, false)))).toEqual(decode(container(streams(false, true))));
  });

  test('Huffman code lengths include every short/long zero and previous-length repeat', () => {
    const stream = new StreamWriter();
    stream.tableHeader(30);
    stream.symbol(lengthAlphabet, 4);
    stream.symbol(lengthAlphabet, 19);
    stream.bits(3, 2); // Six copies.
    stream.symbol(lengthAlphabet, 20);
    stream.bits(2, 7); // Nine copies; sixteen four-bit codes total.
    stream.symbol(lengthAlphabet, 17);
    stream.bits(0, 3);
    stream.symbol(lengthAlphabet, 18);
    stream.bits(0, 7);
    const lengths = [...Array.from({ length: 16 }, () => 4), ...Array.from({ length: 14 }, () => 0)];

    for (let symbol = 0; symbol < 16; symbol++) {
      stream.symbol(lengths, symbol);
    }

    const reader = new Etc1sBitReader(stream.result());
    const table = reader.huffmanTable();

    for (let symbol = 0; symbol < 16; symbol++) {
      expect(table.decode(reader)).toBe(symbol);
    }
  });

  test.each([
    [1, 1, 1],
    [2, 2],
    [0, 0],
  ])('rejects invalid Huffman code lengths %j', (...lengths) => {
    const stream = new StreamWriter();
    stream.table(lengths);
    expect(() => new Etc1sBitReader(stream.result()).huffmanTable()).toThrow(/oversubscribed|incomplete|no codes/);
  });

  test('rejects previous-length repetition before the first length', () => {
    const stream = new StreamWriter();
    stream.tableHeader(3);
    stream.symbol(lengthAlphabet, 19);
    stream.bits(0, 2);
    expect(() => new Etc1sBitReader(stream.result()).huffmanTable()).toThrow('repeat is invalid');
  });

  test('rejects oversized alphabets before reading or allocating their lengths', () => {
    const stream = new StreamWriter();
    stream.bits(33, 14);
    expect(() => new Etc1sBitReader(stream.result()).huffmanTable(true, 32)).toThrow('codec range');
  });

  test('rejects undefined single-symbol codes and truncated required code bits', () => {
    const stream = new StreamWriter();
    stream.table([0, 16]);
    stream.bits(1, 16);
    const reader = new Etc1sBitReader(stream.result());
    const table = reader.huffmanTable();
    expect(() => table.decode(reader)).toThrow('undefined code');
    const truncated = new Etc1sBitReader(new Uint8Array(1));
    expect(() => table.decode(truncated)).toThrow('truncated');
  });

  test('bounds unterminated and oversized variable-length runs', () => {
    expect(() => new Etc1sBitReader(new Uint8Array(8).fill(255)).variableLength(4, Number.MAX_SAFE_INTEGER)).toThrow('overflows');
    expect(() => new Etc1sBitReader(new Uint8Array([31])).variableLength(4, 3)).toThrow('remaining image');
  });

  test('rejects truncated codebooks, empty histories and contradictory table ranges', () => {
    const source = streams(false);
    expect(() => new Etc1sCodebooks(4, source.endpoint.slice(0, 2), 4, source.selector, source.tables)).toThrow();
    expect(() => new Etc1sCodebooks(0, source.endpoint, 4, source.selector, source.tables)).toThrow('counts');
    expect(() => new Etc1sCodebooks(4, source.endpoint, 4, source.selector, source.tables.slice(0, -2))).toThrow('truncated');
    const tables = new StreamWriter();

    for (const alphabet of [predictions, deltas, selectors, runs]) {
      tables.table(alphabet);
    }

    tables.bits(0, 13);
    expect(() => new Etc1sCodebooks(4, source.endpoint, 4, source.selector, tables.result())).toThrow('history');
  });

  test('rejects predictors outside the first row or column and repeated predictors without a predecessor', () => {
    const source = streams(true);

    for (const predictor of [0, 1, 2, 256]) {
      const image = new StreamWriter();
      image.symbol(predictions, predictor);
      image.bits(0, 16);
      const bytes = container({ ...source, image: image.result() });
      expect(() => decode(bytes)).toThrow(/predictor|prediction repeat/);
    }
  });

  test('rejects selector runs beyond the remaining block count', () => {
    const source = streams(true);
    const image = new StreamWriter();
    image.symbol(predictions, 147);
    image.symbol(deltas, 0);
    image.symbol(selectors, 7);
    image.symbol(runs, 63);
    image.bits(127, 8);
    expect(() => decode(container({ ...source, image: image.result() }))).toThrow('remaining image');
  });

  test('deterministic entropy mutations either reject or match the independent reference', async () => {
    const source = container(streams(false));
    const view = new DataView(source.buffer);
    const globalOffset = view.getUint32(64, true);
    const first = globalOffset + 40;
    let state = 0x7d4a19b3;
    let accepted = 0;
    let rejected = 0;

    for (let mutation = 0; mutation < 192; mutation++) {
      state ^= state << 13;
      state ^= state >>> 17;
      state ^= state << 5;
      const bytes = source.slice();
      const offset = first + ((state >>> 0) % (bytes.length - first));
      bytes[offset] ^= 1 << (mutation & 7);
      let actual: Uint8Array;

      try {
        actual = decode(bytes);
      } catch {
        rejected++;
        continue;
      }

      const expected = await transcodeBasisReference(bytes, 13);
      expect(actual, `mutation ${mutation}, offset ${offset}`).toEqual(expected[0]);
      accepted++;
    }

    expect(accepted).toBeGreaterThan(0);
    expect(rejected).toBeGreaterThan(0);
  });
});
