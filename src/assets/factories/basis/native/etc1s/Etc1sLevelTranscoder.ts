import { checkedValue } from './checkedValue';
import { Etc1sAstcWriter } from './Etc1sAstcWriter';
import { writeBc1Block, writeBc3Alpha } from './etc1sBc';
import { writeBc7Block } from './etc1sBc7';
import { Etc1sBc7Filter } from './Etc1sBc7Filter';
// Adapted from the Apache-2.0 Basis Universal ETC1S reference; see README.md.
import { writeEtc1Block, writeRgbaBlock } from './etc1sBlock';
import { type Etc1sCodebooks } from './Etc1sCodebooks';
import { writeEacAlpha } from './etc1sEac';
import { Etc1sSliceDecoder } from './Etc1sSliceDecoder';

/** One authored mip, advanced in bounded batches by its worker owner. */
export class Etc1sLevelTranscoder {
  public readonly data: Uint8Array<ArrayBuffer>;
  private readonly rgb: Etc1sSliceDecoder;
  private readonly alpha: Etc1sSliceDecoder | undefined;
  private readonly blockCount: number;
  private readonly astc: Etc1sAstcWriter | undefined;
  private readonly bc7Endpoints: Uint16Array | undefined;
  private readonly bc7Filter: Etc1sBc7Filter | undefined;
  private readonly rgbaPalette = new Uint8Array(16);
  private filterPosition = 0;
  private position = 0;

  public constructor(
    private readonly width: number,
    private readonly height: number,
    private readonly target: number,
    rgb: Uint8Array,
    alpha: Uint8Array | undefined,
    private readonly books: Etc1sCodebooks,
    private readonly greenSlice = false,
  ) {
    if (![0, 1, 2, 3, 4, 5, 6, 10, 13].includes(target)) {
      throw new Error(`Native ETC1S target ${target} is not implemented.`);
    }

    if ((target === 0 || target === 2) && alpha !== undefined) {
      throw new Error('ETC1S alpha requires an alpha-capable target.');
    }

    const blockWidth = Math.ceil(width / 4);
    const blockHeight = Math.ceil(height / 4);
    this.blockCount = blockWidth * blockHeight;
    const outputLength = target === 13 ? width * height * 4 : this.blockCount * (target === 0 || target === 2 || target === 4 ? 8 : 16);

    if (!Number.isSafeInteger(outputLength) || outputLength < 1 || outputLength > 256 * 1024 * 1024) {
      throw new Error('ETC1S output exceeds the decoding budget.');
    }

    this.rgb = new Etc1sSliceDecoder(rgb, blockWidth, blockHeight, books);
    this.alpha = alpha === undefined ? undefined : new Etc1sSliceDecoder(alpha, blockWidth, blockHeight, books);
    this.data = new Uint8Array(outputLength);
    this.astc = target === 10 ? new Etc1sAstcWriter() : undefined;
    this.bc7Endpoints = target === 6 ? new Uint16Array(this.blockCount) : undefined;
    this.bc7Filter =
      this.bc7Endpoints === undefined ? undefined : new Etc1sBc7Filter(this.data, blockWidth, blockHeight, this.bc7Endpoints, books);
  }

  public nextBatch(maxBlocks = 1024): boolean {
    if (!Number.isInteger(maxBlocks) || maxBlocks < 1 || maxBlocks > 65536) {
      throw new Error('ETC1S batch size must be an integer from 1 to 65536.');
    }

    const end = Math.min(this.position + maxBlocks, this.blockCount);

    for (; this.position < end; this.position++) {
      const rgb = this.rgb.next();
      const alpha = this.alpha?.next();

      if (this.target === 13) {
        writeRgbaBlock(this.data, this.width, this.height, this.position, rgb, alpha, this.books, this.rgbaPalette, this.greenSlice);
      } else if (this.target === 0) {
        writeEtc1Block(this.data, this.position * 8, rgb, this.books);
      } else if (this.target === 1) {
        writeEacAlpha(this.data, this.position * 16, alpha, this.books);
        writeEtc1Block(this.data, this.position * 16 + 8, rgb, this.books);
      } else if (this.target === 2) {
        writeBc1Block(this.data, this.position * 8, rgb, this.books, true);
      } else if (this.target === 3) {
        writeBc3Alpha(this.data, this.position * 16, alpha, this.books);
        writeBc1Block(this.data, this.position * 16 + 8, rgb, this.books, false);
      } else if (this.target === 4) {
        writeBc3Alpha(this.data, this.position * 8, rgb, this.books);
      } else if (this.target === 5) {
        // BC4 uses the same block encoding as the alpha portion of BC3.
        writeBc3Alpha(this.data, this.position * 16, rgb, this.books);
        writeBc3Alpha(this.data, this.position * 16 + 8, alpha, this.books);
      } else if (this.target === 6) {
        checkedValue(this.bc7Endpoints)[this.position] = rgb & 0xffff;
        writeBc7Block(this.data, this.position * 16, rgb, alpha, this.books);
      } else {
        checkedValue(this.astc).write(this.data, this.position * 16, rgb, alpha, this.books);
      }
    }

    if (this.position !== this.blockCount) {
      return false;
    }

    if (this.bc7Filter !== undefined) {
      const filterEnd = Math.min(this.filterPosition + maxBlocks, this.blockCount);

      for (; this.filterPosition < filterEnd; this.filterPosition++) {
        this.bc7Filter.process(this.filterPosition);
      }

      return this.filterPosition === this.blockCount;
    }

    return true;
  }
}
