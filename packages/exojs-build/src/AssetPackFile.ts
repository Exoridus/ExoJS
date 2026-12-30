import { createHash } from 'node:crypto';
import { type FileHandle, open } from 'node:fs/promises';
import { inflateRawSync } from 'node:zlib';

import {
  type AssetPackBlock,
  type AssetPackEntry,
  type AssetPackHeader,
  type AssetPackManifest,
  decodeAssetPackHeader,
  decodeAssetPackIndex,
  packExtent,
  packHash,
  packKey,
} from './assetPackFormat.js';
import { type AssetPackVerificationOptions, decryptStoredPackBlock, verifyPackIndex } from './packCrypto.js';

/** Node tooling reader. Uses bounded file reads and owns its file handle. */
export class AssetPackFile {
  public readonly path: string;
  private readonly _options: AssetPackVerificationOptions;
  private _file: FileHandle | undefined;
  private _opening: Promise<void> | undefined;
  private _closing: Promise<void> | undefined;
  private _closed = false;
  private _header: AssetPackHeader | undefined;
  private _manifest: AssetPackManifest | undefined;
  private _metadata:
    | { readonly header: Uint8Array<ArrayBuffer>; readonly index: Uint8Array<ArrayBuffer>; readonly signature: Uint8Array<ArrayBuffer> }
    | undefined;
  private readonly _entries = new Map<string, AssetPackEntry>();

  public constructor(path: string, options: AssetPackVerificationOptions = {}) {
    this.path = path;
    this._options = options;
  }

  public get header(): AssetPackHeader {
    if (this._header === undefined) {
      throw new Error('Open ExoPack before inspecting its header');
    }

    return this._header;
  }

  public get manifest(): AssetPackManifest {
    if (this._manifest === undefined) {
      throw new Error('Open ExoPack before inspecting its manifest');
    }

    return this._manifest;
  }

  public get entries(): readonly AssetPackEntry[] {
    return this.manifest.entries;
  }

  /** Owned snapshots of the authenticated bytes from this pinned file handle. */
  public get metadata(): {
    readonly header: Uint8Array<ArrayBuffer>;
    readonly index: Uint8Array<ArrayBuffer>;
    readonly signature: Uint8Array<ArrayBuffer>;
  } {
    const metadata = this._metadata;

    if (metadata === undefined || this._closed) {
      throw new Error('Open ExoPack before reading its authenticated metadata');
    }

    return {
      header: new Uint8Array(metadata.header),
      index: new Uint8Array(metadata.index),
      signature: new Uint8Array(metadata.signature),
    };
  }

  public open(): Promise<void> {
    if (this._closed) {
      return Promise.reject(new Error('ExoPack file is closed'));
    }

    this._opening ??= this._open().catch(async (error: unknown) => {
      await this._release();

      throw error;
    });

    return this._opening;
  }

  public entry(key: string): AssetPackEntry | undefined {
    return this._entries.get(packKey(key));
  }

  public async storedBlock(index: number): Promise<Uint8Array<ArrayBuffer>> {
    const block = this._block(index);
    const bytes = await this._read(block.offset, block.storedSize);

    if (packHash(bytes) !== block.hash) {
      throw new Error(`ExoPack block ${index} integrity failure`);
    }

    return bytes;
  }

  public async readBlock(index: number): Promise<Uint8Array<ArrayBuffer>> {
    const block = this._block(index);
    const stored = await decryptStoredPackBlock(await this.storedBlock(index), block, this.manifest.domain, this._options);
    const decoded = block.codec === 'none' ? stored : Uint8Array.from(inflateRawSync(stored, { maxOutputLength: block.decodedSize }));

    if (decoded.length !== block.decodedSize || packHash(decoded) !== block.contentHash) {
      throw new Error(`ExoPack block ${index} decoded integrity failure`);
    }

    return decoded;
  }

  public async read(key: string, options: { readonly offset?: number; readonly length?: number } = {}): Promise<Uint8Array<ArrayBuffer>> {
    await this.open();
    const entry = this._requiredEntry(key);
    const offset = options.offset ?? 0;
    const length = options.length ?? entry.size - offset;

    packExtent(offset, length, entry.size, 'asset read');

    if (length > (this._options.maxReadBytes ?? 256 * 1024 * 1024)) {
      throw new Error('ExoPack read exceeds materialization limit; use stream');
    }

    const output = new Uint8Array(length);
    let written = 0;

    for await (const part of this.stream(key, options)) {
      output.set(part, written);
      written += part.length;
    }

    return output;
  }

  public async *stream(
    key: string,
    options: { readonly offset?: number; readonly length?: number } = {},
  ): AsyncGenerator<Uint8Array<ArrayBuffer>> {
    await this.open();
    const entry = this._requiredEntry(key);
    const offset = options.offset ?? 0;
    const length = options.length ?? entry.size - offset;
    const end = offset + length;

    packExtent(offset, length, entry.size, 'asset stream');
    const hash = offset === 0 && length === entry.size ? createHash('sha256') : undefined;
    let position = 0;

    for (const span of entry.spans) {
      const next = position + span.length;

      if (next > offset && position < end) {
        const block = await this.readBlock(span.block);
        const start = Math.max(offset - position, 0);
        const stop = Math.min(end - position, span.length);
        const part = block.subarray(span.offset + start, span.offset + stop);

        hash?.update(part);
        yield part;
      }

      position = next;

      if (position >= end) {
        break;
      }
    }

    if (hash !== undefined && hash.digest('hex') !== entry.hash) {
      throw new Error(`ExoPack asset ${JSON.stringify(key)} integrity failure`);
    }
  }

  public close(): Promise<void> {
    this._closed = true;
    this._closing ??= this._finishClose();

    return this._closing;
  }

  private async _finishClose(): Promise<void> {
    await this._opening?.catch(() => undefined);
    await this._release();
  }

  private async _release(): Promise<void> {
    const file = this._file;

    this._file = undefined;
    this._opening = undefined;
    this._header = undefined;
    this._manifest = undefined;
    this._metadata = undefined;
    this._entries.clear();
    await file?.close();
  }

  private async _open(): Promise<void> {
    this._file = await open(this.path, 'r');
    this._assertActive();

    const stat = await this._file.stat();

    if (!stat.isFile() || !Number.isSafeInteger(stat.size)) {
      throw new Error('ExoPack source must be a regular file with a safe length');
    }

    const bytes = await this._read(0, 160);
    const header = decodeAssetPackHeader(bytes, stat.size, this._options.maxIndexBytes);
    const index = await this._read(header.indexOffset, header.indexLength);

    if (packHash(index) !== header.indexHash) {
      throw new Error('ExoPack index integrity failure');
    }

    const envelope = header.signatureLength === 0 ? new Uint8Array() : await this._read(header.signatureOffset, header.signatureLength);

    await verifyPackIndex(bytes, index, envelope, this._options);
    const manifest = decodeAssetPackIndex(index, header);

    this._assertActive();

    for (const entry of manifest.entries) {
      this._entries.set(entry.key, entry);
    }

    this._header = header;
    this._manifest = manifest;
    this._metadata = { header: bytes, index, signature: envelope };
  }

  private _block(index: number): AssetPackBlock {
    this._assertActive();

    const block = this.manifest.blocks[index];

    if (!Number.isInteger(index) || block === undefined) {
      throw new Error('ExoPack block index is invalid');
    }

    return block;
  }

  private _requiredEntry(key: string): AssetPackEntry {
    const entry = this.entry(key);

    if (entry === undefined) {
      throw new Error(`ExoPack asset not found: ${JSON.stringify(key)}`);
    }

    return entry;
  }

  private _assertActive(): void {
    if (this._closed) {
      throw new Error('ExoPack file is closed');
    }
  }

  private async _read(offset: number, length: number): Promise<Uint8Array<ArrayBuffer>> {
    const file = this._file;

    if (file === undefined) {
      throw new Error('ExoPack file is not open');
    }

    const bytes = new Uint8Array(length);
    let read = 0;

    while (read < length) {
      const result = await file.read(bytes, read, length - read, offset + read);

      if (result.bytesRead === 0) {
        throw new Error('Truncated ExoPack file');
      }

      read += result.bytesRead;
    }

    return bytes;
  }
}
