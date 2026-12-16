import { AssetPackError } from './AssetPackError';
import type { AssetPackSource } from './AssetPackSource';

/** Reads bounded snapshots without copying the complete in-memory container. */
export class BufferAssetPackSource implements AssetPackSource {
  public readonly byteLength: number;
  private _bytes: Uint8Array<ArrayBuffer> | undefined;

  public constructor(bytes: ArrayBuffer | Uint8Array<ArrayBuffer>) {
    this._bytes = ArrayBuffer.isView(bytes) ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength) : new Uint8Array(bytes);
    this.byteLength = this._bytes.byteLength;
  }

  public read(offset: number, length: number, signal?: AbortSignal): Promise<Uint8Array<ArrayBuffer>> {
    return new Promise(resolve => {
      signal?.throwIfAborted();

      if (this._bytes === undefined) {
        throw new AssetPackError('state', 'The byte source is closed.');
      }

      if (
        !Number.isSafeInteger(offset) ||
        !Number.isSafeInteger(length) ||
        offset < 0 ||
        length < 0 ||
        offset > this.byteLength ||
        length > this.byteLength - offset
      ) {
        throw new AssetPackError('source', 'The requested byte range is outside the source.');
      }

      resolve(this._bytes.slice(offset, offset + length));
    });
  }

  public close(): void {
    this._bytes = undefined;
  }
}
