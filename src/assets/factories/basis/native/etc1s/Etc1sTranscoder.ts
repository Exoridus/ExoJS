// Adapted from the Apache-2.0 Basis Universal ETC1S reference; see README.md.
import { type Ktx2Descriptor } from '#assets/factories/ktx2Descriptor';

import { checkedValue } from './checkedValue';
import { Etc1sCodebooks } from './Etc1sCodebooks';
import { Etc1sLevelTranscoder } from './Etc1sLevelTranscoder';

const checkedBatch = (count: number): void => {
  if (!Number.isInteger(count) || count < 1 || count > 65536) {
    throw new Error('ETC1S batch size must be an integer from 1 to 65536.');
  }
};

/** Native ETC1S/BasisLZ state for one validated, two-dimensional KTX2 texture. */
export class Etc1sTranscoder {
  private readonly books: Etc1sCodebooks;
  private readonly slices: Array<{
    rgb: Uint8Array;
    alpha?: Uint8Array;
  }>;
  private initialized = false;

  public constructor(
    bytes: Uint8Array,
    private readonly descriptor: Ktx2Descriptor,
  ) {
    if (descriptor.universal !== 'etc1s' || descriptor.supercompressionScheme !== 1 || bytes.byteLength < 80) {
      throw new Error('ETC1S requires a validated BasisLZ KTX2 descriptor.');
    }

    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const globalOffset = view.getUint32(64, true) + view.getUint32(68, true) * 4294967296;
    const globalLength = view.getUint32(72, true) + view.getUint32(76, true) * 4294967296;
    const imageBytes = 20 + descriptor.levelCount * 20;

    if (!Number.isSafeInteger(globalOffset + globalLength) || globalLength < imageBytes || globalOffset + globalLength > bytes.length) {
      throw new Error('ETC1S global data lies outside the file.');
    }

    const endpointCount = view.getUint16(globalOffset, true);
    const selectorCount = view.getUint16(globalOffset + 2, true);
    const endpointLength = view.getUint32(globalOffset + 4, true);
    const selectorLength = view.getUint32(globalOffset + 8, true);
    const tableLength = view.getUint32(globalOffset + 12, true);
    const extendedLength = view.getUint32(globalOffset + 16, true);

    if (imageBytes + endpointLength + selectorLength + tableLength + extendedLength !== globalLength) {
      throw new Error('ETC1S global section lengths contradict their indexed range.');
    }

    this.slices = descriptor.levels.map((level, index) => {
      const offset = globalOffset + 20 + index * 20;
      const flags = view.getUint32(offset, true);
      const rgbOffset = view.getUint32(offset + 4, true);
      const rgbLength = view.getUint32(offset + 8, true);
      const alphaOffset = view.getUint32(offset + 12, true);
      const alphaLength = view.getUint32(offset + 16, true);
      const hasSecondSlice = descriptor.dfd.hasAlpha === true || descriptor.dfd.basisChannels === 'rg';

      if (
        flags !== 0 ||
        rgbLength === 0 ||
        rgbOffset + rgbLength > level.length ||
        level.offset + level.length > bytes.length ||
        (hasSecondSlice ? alphaLength === 0 || alphaOffset + alphaLength > level.length : alphaOffset !== 0 || alphaLength !== 0)
      ) {
        throw new Error('ETC1S image descriptors contain invalid or unsupported slices.');
      }

      return {
        rgb: bytes.subarray(level.offset + rgbOffset, level.offset + rgbOffset + rgbLength),
        ...(hasSecondSlice ? { alpha: bytes.subarray(level.offset + alphaOffset, level.offset + alphaOffset + alphaLength) } : {}),
      };
    });
    const endpointOffset = globalOffset + imageBytes;
    const selectorOffset = endpointOffset + endpointLength;
    const tableOffset = selectorOffset + selectorLength;
    this.books = new Etc1sCodebooks(
      endpointCount,
      bytes.subarray(endpointOffset, selectorOffset),
      selectorCount,
      bytes.subarray(selectorOffset, tableOffset),
      bytes.subarray(tableOffset, tableOffset + tableLength),
    );
  }

  public initializeBatch(maxEntries = 1024): boolean {
    checkedBatch(maxEntries);
    this.initialized = this.books.initializeBatch(maxEntries);

    return this.initialized;
  }

  public startLevel(level: number, target: number): Etc1sLevelTranscoder {
    if (!this.initialized || !Number.isInteger(level) || level < 0 || level >= this.slices.length) {
      throw new Error('ETC1S codebooks must be initialized before starting a valid mip level.');
    }

    const slices = checkedValue(this.slices[level]);

    return new Etc1sLevelTranscoder(
      Math.max(1, Math.floor(this.descriptor.pixelWidth / 2 ** level)),
      Math.max(1, Math.floor(this.descriptor.pixelHeight / 2 ** level)),
      target,
      slices.rgb,
      slices.alpha,
      this.books,
      this.descriptor.dfd.basisChannels === 'rg',
    );
  }
}
