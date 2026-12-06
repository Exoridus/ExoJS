import { checkedValue } from './checkedValue';
// Adapted from the Apache-2.0 Basis Universal ETC1S reference; see README.md.
import { Etc1sBitReader } from './Etc1sBitReader';

/** Per-texture codebooks. Selector rows retain the ETC1S monotonically ordered indices. */
export class Etc1sCodebooks {
  public readonly endpoints: Uint8Array;
  public readonly selectors: Uint8Array;
  public readonly endpointPrediction: ReturnType<Etc1sBitReader['huffmanTable']>;
  public readonly endpointDelta: ReturnType<Etc1sBitReader['huffmanTable']>;
  public readonly selectorModel: ReturnType<Etc1sBitReader['huffmanTable']>;
  public readonly selectorRun: ReturnType<Etc1sBitReader['huffmanTable']>;
  public readonly historySize: number;
  private readonly endpointReader: Etc1sBitReader;
  private readonly selectorReader: Etc1sBitReader;
  private readonly colorModels: Array<ReturnType<Etc1sBitReader['huffmanTable']>>;
  private readonly intensityModel: ReturnType<Etc1sBitReader['huffmanTable']>;
  private readonly selectorDelta: ReturnType<Etc1sBitReader['huffmanTable']> | undefined;
  private readonly grayscale: boolean;
  private readonly rawSelectors: boolean;
  private readonly previousColors = new Uint8Array([16, 16, 16]);
  private readonly previousSelectors = new Uint8Array(4);
  private previousIntensity = 0;
  private chroma: Int16Array | undefined;
  private etc1Words: Uint32Array | undefined;
  private endpointPosition = 0;
  private selectorPosition = 0;

  public constructor(
    public readonly endpointCount: number,
    endpointBytes: Uint8Array,
    public readonly selectorCount: number,
    selectorBytes: Uint8Array,
    tableBytes: Uint8Array,
  ) {
    if (endpointCount < 1 || endpointCount > 65535 || selectorCount < 1 || selectorCount > 65535) {
      throw new Error('ETC1S codebook counts are invalid.');
    }

    this.endpointReader = new Etc1sBitReader(endpointBytes);
    this.colorModels = Array.from({ length: 3 }, () => this.endpointReader.huffmanTable(true, 32));
    this.intensityModel = this.endpointReader.huffmanTable(true, 8);
    this.grayscale = this.endpointReader.read(1) !== 0;
    this.selectorReader = new Etc1sBitReader(selectorBytes);

    if (this.selectorReader.read(1) !== 0 || this.selectorReader.read(1) !== 0) {
      throw new Error('ETC1S global and hybrid selector codebooks are unsupported.');
    }

    this.rawSelectors = this.selectorReader.read(1) !== 0;
    this.selectorDelta = this.rawSelectors ? undefined : this.selectorReader.huffmanTable(selectorCount > 1, 256);
    const tables = new Etc1sBitReader(tableBytes);
    this.endpointPrediction = tables.huffmanTable(true, 257);
    this.endpointDelta = tables.huffmanTable(true, endpointCount);
    this.selectorModel = tables.huffmanTable();
    this.selectorRun = tables.huffmanTable(true, 64);
    this.historySize = tables.read(13);

    if (this.historySize === 0 || this.selectorModel.symbolCount > selectorCount + this.historySize + 1) {
      throw new Error('ETC1S selector history or alphabet is invalid.');
    }

    this.endpoints = new Uint8Array(endpointCount * 4);
    this.selectors = new Uint8Array(selectorCount * 7);
  }

  /**
   * Exact BC7 postfilter chroma per endpoint, as integer pairs `r - b` and
   * `2g - r - b` of the expanded 8-bit color. Built once per texture after
   * initialization and shared by all of its mip jobs.
   */
  public bc7Chroma(): Int16Array {
    if (this.chroma === undefined) {
      const chroma = new Int16Array(this.endpointCount * 2);

      for (let index = 0; index < this.endpointCount; index++) {
        const r = checkedValue(this.endpoints[index * 4]);
        const g = checkedValue(this.endpoints[index * 4 + 1]);
        const b = checkedValue(this.endpoints[index * 4 + 2]);
        const red = (r << 3) | (r >>> 2);
        const green = (g << 3) | (g >>> 2);
        const blue = (b << 3) | (b >>> 2);
        chroma[index * 2] = red - blue;
        chroma[index * 2 + 1] = 2 * green - red - blue;
      }

      this.chroma = chroma;
    }

    return this.chroma;
  }

  /**
   * ETC1 selector bits per selector entry: the most significant selector bits
   * in the high 16 bits and the least significant in the low 16 bits, both in
   * ETC1's column-major pixel order. Built once per texture on first use.
   */
  public etc1Selectors(): Uint32Array {
    if (this.etc1Words === undefined) {
      const words = new Uint32Array(this.selectorCount);

      for (let index = 0; index < this.selectorCount; index++) {
        let low = 0;
        let high = 0;

        for (let y = 0; y < 4; y++) {
          const row = checkedValue(this.selectors[index * 7 + y]);

          for (let x = 0; x < 4; x++) {
            const value = (row >>> (x * 2)) & 3;
            const encoded = value < 2 ? 3 - value : value - 2;
            low |= (encoded & 1) << (x * 4 + y);
            high |= (encoded >>> 1) << (x * 4 + y);
          }
        }

        words[index] = ((high << 16) | low) >>> 0;
      }

      this.etc1Words = words;
    }

    return this.etc1Words;
  }

  public initializeBatch(maxEntries: number): boolean {
    let remaining = maxEntries;

    while (this.endpointPosition < this.endpointCount && remaining-- > 0) {
      const offset = this.endpointPosition++ * 4;
      this.previousIntensity = (this.previousIntensity + this.intensityModel.decode(this.endpointReader)) & 7;
      this.endpoints[offset + 3] = this.previousIntensity;

      for (let channel = 0; channel < (this.grayscale ? 1 : 3); channel++) {
        const previous = checkedValue(this.previousColors[channel]);
        let modelIndex = 2;

        if (previous <= 9) {
          modelIndex = 0;
        } else if (previous <= 21) {
          modelIndex = 1;
        }

        const model = checkedValue(this.colorModels[modelIndex]);
        const value = (previous + model.decode(this.endpointReader)) & 31;
        this.endpoints[offset + channel] = value;
        this.previousColors[channel] = value;
      }

      if (this.grayscale) {
        this.endpoints[offset + 1] = checkedValue(this.endpoints[offset]);
        this.endpoints[offset + 2] = checkedValue(this.endpoints[offset]);
      }
    }

    while (this.selectorPosition < this.selectorCount && remaining-- > 0) {
      const position = this.selectorPosition++;
      const offset = position * 7;
      let mask = 0;

      for (let row = 0; row < 4; row++) {
        const value =
          this.rawSelectors || position === 0
            ? this.selectorReader.read(8)
            : checkedValue(this.previousSelectors[row]) ^ checkedValue(this.selectorDelta).decode(this.selectorReader);

        if (value > 255) {
          throw new Error('ETC1S selector codebook delta is outside one byte.');
        }

        this.selectors[offset + row] = value;
        this.previousSelectors[row] = value;

        for (let column = 0; column < 4; column++) {
          mask |= 1 << ((value >>> (column * 2)) & 3);
        }
      }

      let low = 3;
      let high = 0;
      let count = 0;

      for (let selector = 0; selector < 4; selector++) {
        if ((mask & (1 << selector)) !== 0) {
          low = Math.min(low, selector);
          high = selector;
          count++;
        }
      }

      this.selectors[offset + 4] = low;
      this.selectors[offset + 5] = high;
      this.selectors[offset + 6] = count;
    }

    return this.endpointPosition === this.endpointCount && this.selectorPosition === this.selectorCount;
  }
}
