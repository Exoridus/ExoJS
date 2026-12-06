import { checkedValue } from './checkedValue';
// Adapted from the Apache-2.0 Basis Universal ETC1S reference; see README.md.
import { astcNearest, astcSingle, astcSolutions48, astcTrits, astcUnquantized48 } from './etc1sAstcTables';
import { endpointColor } from './etc1sBlock';
import { type Etc1sCodebooks } from './Etc1sCodebooks';
import { bestRgbMapping, selectorMappings, selectorRange, setBlockBits } from './targetHelpers';

const tritWidths = new Uint8Array([2, 2, 1, 2, 1]);
/** Direct ETC1S endpoint/selector mapping; all block scratch belongs to one mip job. */
export class Etc1sAstcWriter {
  private readonly endpoints = new Uint8Array(8);
  private readonly weights = new Uint8Array(32);

  public write(output: Uint8Array, offset: number, rgb: number, alpha: number | undefined, books: Etc1sCodebooks): void {
    const colors = books.endpoints;
    const selectors = books.selectors;
    const endpoint = (rgb & 0xffff) * 4;
    const selector = (rgb >>> 16) * 7;
    const count = checkedValue(selectors[selector + 6]);
    const alphaSelector = alpha === undefined ? 0 : (alpha >>> 16) * 7;
    const alphaCount = alpha === undefined ? 1 : checkedValue(selectors[alphaSelector + 6]);
    const alphaEndpoint = alpha === undefined ? 0 : (alpha & 0xffff) * 4;
    let constantAlpha = 255;

    if (alpha !== undefined && alphaCount === 1) {
      constantAlpha = endpointColor(
        checkedValue(colors[alphaEndpoint + 1]),
        checkedValue(colors[alphaEndpoint + 3]),
        checkedValue(selectors[alphaSelector + 4]),
      );
    }

    this.endpoints.fill(0);
    this.weights.fill(0);
    output.fill(0, offset, offset + 16);

    if (count === 1 && alphaCount === 1) {
      output.fill(255, offset, offset + 8);
      output[offset] = 0xfc;
      output[offset + 1] = 0xfd;

      for (let channel = 0; channel < 4; channel++) {
        const value =
          channel === 3
            ? constantAlpha
            : endpointColor(
                checkedValue(colors[endpoint + channel]),
                checkedValue(colors[endpoint + 3]),
                checkedValue(selectors[selector + 4]),
              );
        output[offset + 8 + channel * 2] = value;
        output[offset + 9 + channel * 2] = value;
      }

      return;
    }

    if (count <= 2 && alphaCount <= 2) {
      for (let channel = 0; channel < 3; channel++) {
        this.endpoints[channel * 2] = endpointColor(
          checkedValue(colors[endpoint + channel]),
          checkedValue(colors[endpoint + 3]),
          checkedValue(selectors[selector + 4]),
        );
        this.endpoints[channel * 2 + 1] = endpointColor(
          checkedValue(colors[endpoint + channel]),
          checkedValue(colors[endpoint + 3]),
          checkedValue(selectors[selector + 5]),
        );
      }

      for (let pixel = 0; pixel < 16; pixel++) {
        const value = (checkedValue(selectors[selector + (pixel >>> 2)]) >>> ((pixel & 3) * 2)) & 3;
        this.weights[pixel * 2] = value === checkedValue(selectors[selector + 5]) ? 1 : 0;
      }

      this.orderRgb(false, 2, 1);

      if (alpha === undefined) {
        this.endpoints[6] = 255;
        this.endpoints[7] = 255;
      } else {
        this.mapAlpha(alpha, books, true);
      }

      this.pack(output, offset, 1);

      return;
    }

    // Match the shipped Emscripten profile: its optional larger opaque-quality tables are disabled.
    if (alpha === undefined) {
      this.endpoints[6] = 1;
      this.endpoints[7] = 1;
    } else {
      this.mapAlpha(alpha, books, false);
    }

    this.mapRgb(rgb, books);
    this.pack(output, offset, 2);
  }

  private mapAlpha(indices: number, books: Etc1sCodebooks, btc: boolean): void {
    const endpoint = (indices & 0xffff) * 4;
    const selector = (indices >>> 16) * 7;
    const base = checkedValue(books.endpoints[endpoint + 1]);
    const intensity = checkedValue(books.endpoints[endpoint + 3]);
    const low = checkedValue(books.selectors[selector + 4]);
    const high = checkedValue(books.selectors[selector + 5]);
    const count = checkedValue(books.selectors[selector + 6]);
    let mapping = 0;
    let simple = false;

    if (btc) {
      this.endpoints[6] = endpointColor(base, intensity, low);
      this.endpoints[7] = endpointColor(base, intensity, high);
      simple = true;
    } else if (count === 1) {
      const pair = checkedValue(astcSingle[endpointColor(base, intensity, low)]);
      this.endpoints[6] = pair & 255;
      this.endpoints[7] = pair >>> 8;

      for (let pixel = 0; pixel < 16; pixel++) {
        this.weights[pixel * 2 + 1] = 1;
      }

      return;
    } else if (intensity === 7 && count === 2 && low === 0 && high === 3) {
      this.endpoints[6] = checkedValue(astcNearest[endpointColor(base, intensity, low)]);
      this.endpoints[7] = checkedValue(astcNearest[endpointColor(base, intensity, high)]);
      simple = true;
    } else {
      const table = astcSolutions48();
      const position = (intensity * 32 + base) * 60 + selectorRange(low, high) * 10;
      mapping = bestRgbMapping(table, table, position, position, position);
      const pair = checkedValue(table[position + mapping]);
      this.endpoints[6] = pair & 255;
      this.endpoints[7] = (pair >>> 8) & 255;
    }

    for (let pixel = 0; pixel < 16; pixel++) {
      const value = (checkedValue(books.selectors[selector + (pixel >>> 2)]) >>> ((pixel & 3) * 2)) & 3;
      let weight = value === high ? 3 : 0;

      if (btc) {
        weight = value === high ? 1 : 0;
      } else if (!simple) {
        weight = checkedValue(selectorMappings[mapping * 4 + value]);
      }

      this.weights[pixel * 2 + 1] = weight;
    }
  }

  private mapRgb(indices: number, books: Etc1sCodebooks): void {
    const endpoint = (indices & 0xffff) * 4;
    const selector = (indices >>> 16) * 7;
    const intensity = checkedValue(books.endpoints[endpoint + 3]);
    const low = checkedValue(books.selectors[selector + 4]);
    const high = checkedValue(books.selectors[selector + 5]);
    const count = checkedValue(books.selectors[selector + 6]);
    let mapping = 0;
    const solid = count === 1;
    const outlier = intensity === 7 && count === 2 && low === 0 && high === 3;

    if (solid || outlier) {
      for (let channel = 0; channel < 3; channel++) {
        const base = checkedValue(books.endpoints[endpoint + channel]);

        if (solid) {
          const pair = checkedValue(astcSingle[endpointColor(base, intensity, low)]);
          this.endpoints[channel * 2] = pair & 255;
          this.endpoints[channel * 2 + 1] = pair >>> 8;
        } else {
          this.endpoints[channel * 2] = checkedValue(astcNearest[endpointColor(base, intensity, low)]);
          this.endpoints[channel * 2 + 1] = checkedValue(astcNearest[endpointColor(base, intensity, high)]);
        }
      }
    } else {
      const table = astcSolutions48();
      const range = selectorRange(low, high) * 10;
      const r = (intensity * 32 + checkedValue(books.endpoints[endpoint])) * 60 + range;
      const g = (intensity * 32 + checkedValue(books.endpoints[endpoint + 1])) * 60 + range;
      const b = (intensity * 32 + checkedValue(books.endpoints[endpoint + 2])) * 60 + range;
      mapping = bestRgbMapping(table, table, r, g, b);

      for (let channel = 0; channel < 3; channel++) {
        const position = (intensity * 32 + checkedValue(books.endpoints[endpoint + channel])) * 60 + range;
        const pair = checkedValue(table[position + mapping]);
        this.endpoints[channel * 2] = pair & 255;
        this.endpoints[channel * 2 + 1] = (pair >>> 8) & 255;
      }
    }

    for (let pixel = 0; pixel < 16; pixel++) {
      const value = (checkedValue(books.selectors[selector + (pixel >>> 2)]) >>> ((pixel & 3) * 2)) & 3;
      let weight = 1;

      if (outlier) {
        weight = value === low ? 0 : 3;
      } else if (!solid) {
        weight = checkedValue(selectorMappings[mapping * 4 + value]);
      }

      this.weights[pixel * 2] = weight;
    }

    this.orderRgb(true, 2, 3);
  }

  private orderRgb(quantized: boolean, stride: number, maximumWeight: number): void {
    let low = 0;
    let high = 0;

    for (let channel = 0; channel < 3; channel++) {
      low += quantized
        ? checkedValue(astcUnquantized48[checkedValue(this.endpoints[channel * 2])])
        : checkedValue(this.endpoints[channel * 2]);
      high += quantized
        ? checkedValue(astcUnquantized48[checkedValue(this.endpoints[channel * 2 + 1])])
        : checkedValue(this.endpoints[channel * 2 + 1]);
    }

    if (high < low) {
      for (let channel = 0; channel < 3; channel++) {
        const value = checkedValue(this.endpoints[channel * 2]);
        this.endpoints[channel * 2] = checkedValue(this.endpoints[channel * 2 + 1]);
        this.endpoints[channel * 2 + 1] = value;
      }

      for (let pixel = 0; pixel < 16; pixel++) {
        this.weights[pixel * stride] = maximumWeight - checkedValue(this.weights[pixel * stride]);
      }
    }
  }

  private pack(output: Uint8Array, offset: number, weightBits: number): void {
    output[offset] = weightBits === 1 ? 0x41 : 0x42;
    output[offset + 1] = 0x84;
    output[offset + 2] = 1;
    const count = 8;
    let bit = 17;

    setBlockBits(output, offset, 128 - 32 * weightBits - 2, 3, 2);

    if (weightBits === 2) {
      for (let start = 0; start < count; start += 5) {
        const bundle = Math.min(5, count - start);
        let trits = 0;
        let factor = 1;

        for (let index = 0; index < bundle; index++) {
          trits += (checkedValue(this.endpoints[start + index]) >>> 4) * factor;
          factor *= 3;
        }

        let encoded = checkedValue(astcTrits[trits]);

        for (let index = 0; index < bundle; index++) {
          setBlockBits(output, offset, bit, checkedValue(this.endpoints[start + index]) & 15, 4);
          bit += 4;
          const width = checkedValue(tritWidths[index]);
          setBlockBits(output, offset, bit, encoded & ((1 << width) - 1), width);
          bit += width;
          encoded >>>= width;
        }
      }
    } else {
      for (let index = 0; index < count; index++) {
        setBlockBits(output, offset, bit, checkedValue(this.endpoints[index]), 8);
        bit += 8;
      }
    }

    for (let index = 0; index < 32; index++) {
      const weight = checkedValue(this.weights[index]);
      const reversed = weightBits === 1 ? weight : ((weight & 1) << 1) | (weight >>> 1);
      setBlockBits(output, offset, 128 - (index + 1) * weightBits, reversed, weightBits);
    }
  }
}
