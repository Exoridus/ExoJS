import { isKtx2 } from '#assets/factories/ktx2';
import { type Ktx2Descriptor, type Ktx2LevelRange, parseKtx2Descriptor } from '#assets/factories/ktx2Descriptor';

import { Etc1sTranscoder } from './etc1s/Etc1sTranscoder';
import { UastcTranscoder } from './uastc/UastcTranscoder';
import { NativeZstdDecoder } from './zstd/NativeZstdDecoder';

const byteBudget = 256 * 1024 * 1024;
const blocksPerBatch = 256;
const completed = Promise.resolve();
const noCheckpoint = (): Promise<void> => completed;
const targetBlockBytes = new Map<number, number>([
  [0, 8],
  [1, 16],
  [2, 8],
  [3, 16],
  [6, 16],
  [10, 16],
  [13, 64],
]);

interface LevelLayout {
  readonly range: Ktx2LevelRange;
  readonly width: number;
  readonly height: number;
  readonly blocksX: number;
  readonly blocksY: number;
  readonly bytes: number;
}

/** One texture's native codec state. Used internally by the bounded worker and qualification tools. */
export class NativeBasisTranscoder {
  public readonly descriptor: Ktx2Descriptor;
  private readonly _bytes: Uint8Array<ArrayBuffer>;
  private _running = false;

  public constructor(buffer: ArrayBuffer) {
    this._bytes = new Uint8Array(buffer);

    if (buffer.byteLength > byteBudget || !isKtx2(this._bytes)) {
      throw new Error('Basis container is invalid or exceeds the 256 MiB input budget.');
    }

    this.descriptor = parseKtx2Descriptor(buffer, 'Basis worker');

    if (this.descriptor.universal === undefined) {
      throw new Error('The native Basis transcoder accepts only validated ETC1S or UASTC containers.');
    }
  }

  /** Checkpoints must yield a worker task and reject when the request has been cancelled. */
  public async transcode(target: number, checkpoint: () => Promise<void> = noCheckpoint): Promise<Array<Uint8Array<ArrayBuffer>>> {
    if (this._running) {
      throw new Error('A Basis texture cannot be transcoded concurrently through the same instance.');
    }

    const blockBytes = targetBlockBytes.get(target);

    if (blockBytes === undefined || (this.descriptor.dfd.hasAlpha === true && (target === 0 || target === 2))) {
      throw new Error('Basis target is unsupported or would discard authored alpha.');
    }

    this._running = true;

    try {
      const layouts = this._layouts(target, blockBytes);
      await checkpoint();

      if (this.descriptor.universal === 'etc1s') {
        return await this._etc1s(target, layouts, checkpoint);
      }

      return await this._uastc(target, blockBytes, layouts, checkpoint);
    } finally {
      this._running = false;
    }
  }

  private _layouts(target: number, blockBytes: number): LevelLayout[] {
    let budget = 0;

    return this.descriptor.levels.map((range, level) => {
      const width = Math.max(1, Math.floor(this.descriptor.pixelWidth / 2 ** level));
      const height = Math.max(1, Math.floor(this.descriptor.pixelHeight / 2 ** level));
      const blocksX = Math.ceil(width / 4);
      const blocksY = Math.ceil(height / 4);
      const bytes = target === 13 ? width * height * 4 : blocksX * blocksY * blockBytes;
      budget += Math.max(bytes, blocksX * blocksY * 16);

      if (!Number.isSafeInteger(budget) || budget > byteBudget) {
        throw new Error('Basis output or intermediate data exceeds the 256 MiB decoding budget.');
      }

      return { range, width, height, blocksX, blocksY, bytes };
    });
  }

  private async _etc1s(
    target: number,
    layouts: readonly LevelLayout[],
    checkpoint: () => Promise<void>,
  ): Promise<Array<Uint8Array<ArrayBuffer>>> {
    const codec = new Etc1sTranscoder(this._bytes, this.descriptor);

    while (!codec.initializeBatch(blocksPerBatch)) {
      await checkpoint();
    }

    const levels: Array<Uint8Array<ArrayBuffer>> = [];

    for (const [level, layout] of layouts.entries()) {
      await checkpoint();
      const image = codec.startLevel(level, target);

      while (!image.nextBatch(blocksPerBatch)) {
        await checkpoint();
      }

      if (image.data.byteLength !== layout.bytes) {
        throw new Error('ETC1S output contradicts the validated level size.');
      }

      levels.push(image.data);
    }

    await checkpoint();

    return levels;
  }

  private async _uastc(
    target: number,
    blockBytes: number,
    layouts: readonly LevelLayout[],
    checkpoint: () => Promise<void>,
  ): Promise<Array<Uint8Array<ArrayBuffer>>> {
    const codec = new UastcTranscoder();
    const rgba = new Uint8Array(64);
    const levels: Array<Uint8Array<ArrayBuffer>> = [];

    for (const layout of layouts) {
      await checkpoint();
      const { range } = layout;
      let input = this._bytes.subarray(range.offset, range.offset + range.length);

      if (this.descriptor.supercompressionScheme === 2) {
        const decoder = new NativeZstdDecoder(input, range.uncompressedByteLength, byteBudget);

        while (decoder.decodeNextBlock()) {
          await checkpoint();
        }

        input = decoder.finish();
      }

      const count = layout.blocksX * layout.blocksY;

      if (input.length !== count * 16) {
        throw new Error('UASTC output contradicts the validated block count.');
      }

      const output = new Uint8Array(layout.bytes);

      for (let first = 0; first < count; first += blocksPerBatch) {
        const end = Math.min(count, first + blocksPerBatch);

        for (let block = first; block < end; block++) {
          if (target === 13) {
            codec.transcodeBlock(input, block * 16, target, rgba, 0);
            this._copyRgbaBlock(rgba, output, layout, block);
          } else {
            codec.transcodeBlock(input, block * 16, target, output, block * blockBytes);
          }
        }

        await checkpoint();
      }

      levels.push(output);
    }

    return levels;
  }

  private _copyRgbaBlock(block: Uint8Array, output: Uint8Array, layout: LevelLayout, index: number): void {
    const x = (index % layout.blocksX) * 4;
    const y = Math.floor(index / layout.blocksX) * 4;
    const rowBytes = Math.min(4, layout.width - x) * 4;
    const rows = Math.min(4, layout.height - y);

    for (let row = 0; row < rows; row++) {
      const destination = ((y + row) * layout.width + x) * 4;
      output.set(block.subarray(row * 16, row * 16 + rowBytes), destination);
    }
  }
}
