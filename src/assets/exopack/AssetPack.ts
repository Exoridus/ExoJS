import type { ContainerBlockStore } from '#assets/container/containerBlockStore';

import { AssetPackIndex } from './AssetPackIndex';
import type { AssetPackSource } from './AssetPackSource';
import { BufferAssetPackSource } from './BufferAssetPackSource';
import { HttpAssetPackSource, type HttpAssetPackSourceOptions } from './HttpAssetPackSource';
import {
  ASSET_PACK_HEADER_SIZE,
  type AssetPackBlock,
  type AssetPackEntry,
  type AssetPackHeader,
  type AssetPackLimits,
  DEFAULT_ASSET_PACK_LIMITS,
  failAssetPack,
  normalizeAssetPackKey,
  packRange,
  packSafeInteger,
  readAssetPackHeader,
} from './packFormat';
import { decryptPackBlock, verifyPackHash, verifyPackSignature } from './packSecurity';

/** Keys are supplied by the application, never trusted from the container. */
export type AssetPackKeyProvider = (keyId: string, domain: string, signal?: AbortSignal) => Promise<CryptoKey>;

/** Configure the source, cache and read queue for one pack. By default up to four reads run at once and decoded blocks share a 16 MiB cache. */
export interface AssetPackOptions {
  readonly source?: HttpAssetPackSourceOptions;
  readonly limits?: AssetPackLimits;
  readonly store?: ContainerBlockStore;
  readonly cacheBytes?: number;
  readonly concurrency?: number;
  readonly maxPendingBlocks?: number;
  readonly keyProvider?: AssetPackKeyProvider;
  readonly trustedKeys?: ReadonlyMap<string, CryptoKey>;
  readonly requireSignature?: boolean;
}

/** Select a byte range within one entry. The offset defaults to zero. Omit length to read through the end of the entry. */
export interface AssetPackReadOptions {
  readonly offset?: number;
  readonly length?: number;
  readonly signal?: AbortSignal;
  /** Larger priorities are acquired first; already running reads are not interrupted. */
  readonly priority?: number;
}

/** Control the priority and cancellation of a prefetch. Set dependencies to true to include the entries it relies on. */
export interface AssetPackPrefetchOptions {
  readonly dependencies?: boolean;
  readonly signal?: AbortSignal;
  readonly priority?: number;
}

/** A snapshot of pack activity. Compare source traffic and cache hits with the number of active reads and pending blocks. */
export interface AssetPackStats {
  readonly sourceBytes: number;
  readonly fetchedBlocks: number;
  readonly persistentHits: number;
  readonly decodedHits: number;
  readonly decodedBytes: number;
  readonly activeReads: number;
  readonly pendingBlocks: number;
}

interface PendingBlock {
  readonly index: number;
  priority: number;
  readonly controller: AbortController;
  readonly promise: Promise<Uint8Array<ArrayBuffer>>;
  readonly resolve: (value: Uint8Array<ArrayBuffer>) => void;
  readonly reject: (error: unknown) => void;
  waiters: number;
}

const abortReason = (signal: AbortSignal): Error =>
  signal.reason instanceof Error ? signal.reason : new DOMException('Asset acquisition aborted', 'AbortError');

const waitFor = async <T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> => {
  signal?.throwIfAborted();

  if (signal === undefined) {
    return promise;
  }

  return new Promise<T>((resolve, reject) => {
    const abort = (): void => reject(abortReason(signal));

    signal.addEventListener('abort', abort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
};

/**
 * An explicitly owned, random-access content source for the ordinary Loader.
 * Opening reads and authenticates metadata only. Loader mounts borrow this
 * object; after unmounting and finishing acquisitions, close it explicitly.
 */
export class AssetPack {
  private readonly _source: AssetPackSource;
  private readonly _options: AssetPackOptions;
  private readonly _controller = new AbortController();
  private readonly _pending = new Map<number, PendingBlock>();
  private readonly _queue: PendingBlock[] = [];
  private readonly _decoded = new Map<number, Uint8Array<ArrayBuffer>>();
  private readonly _concurrency: number;
  private readonly _cacheLimit: number;
  private readonly _pendingLimit: number;
  private _opening: Promise<void> | undefined;
  private _index: AssetPackIndex | undefined;
  private _header: AssetPackHeader | undefined;
  private _closed = false;
  private _active = 0;
  private _decodedBytes = 0;
  private _sourceBytes = 0;
  private _fetchedBlocks = 0;
  private _persistentHits = 0;
  private _decodedHits = 0;

  public constructor(source: string | URL | ArrayBuffer | Uint8Array<ArrayBuffer> | AssetPackSource, options: AssetPackOptions = {}) {
    this._options = options;

    if (typeof source === 'string' || source instanceof URL) {
      this._source = new HttpAssetPackSource(source, options.source);
    } else if (source instanceof ArrayBuffer || source instanceof Uint8Array) {
      this._source = new BufferAssetPackSource(source);
    } else {
      this._source = source;
    }

    this._concurrency = packSafeInteger(options.concurrency ?? 4, 'concurrency', 64);
    this._cacheLimit = packSafeInteger(options.cacheBytes ?? 16 * 1024 * 1024, 'cache budget');
    this._pendingLimit = packSafeInteger(options.maxPendingBlocks ?? 1024, 'pending block budget', 1_000_000);

    if (this._concurrency === 0 || this._pendingLimit === 0) {
      failAssetPack('concurrency and pending block budget must be positive');
    }

    for (const name of ['maxIndexBytes', 'maxAssets', 'maxBlocks', 'maxReadBytes', 'maxBlockBytes'] as const) {
      const value = options.limits?.[name];

      if (value !== undefined) {
        packSafeInteger(value, name);
      }
    }
  }

  /** Metadata is available after open; no resource decoding occurs here. */
  public open(options: { readonly signal?: AbortSignal } = {}): Promise<void> {
    this._assertUsable();
    options.signal?.throwIfAborted();
    this._opening ??= this._open().catch((error: unknown) => {
      this._opening = undefined;

      throw error;
    });

    return waitFor(this._opening, options.signal);
  }

  public get count(): number {
    return this._requireIndex().count;
  }

  public get byteLength(): number {
    return this._source.byteLength;
  }

  public get indexHash(): string {
    this._requireIndex();

    return this._header?.indexHash ?? '';
  }

  /** Explicit inspection materializes the complete catalog. Prefer keys for mounting. */
  public get entries(): readonly AssetPackEntry[] {
    const index = this._requireIndex();

    return [...index.keys()].map(key => this._entryRequired(key));
  }

  public keys(): IterableIterator<string> {
    return this._requireIndex().keys();
  }

  public entry(key: string): AssetPackEntry | undefined {
    return this._requireIndex().entry(normalizeAssetPackKey(key));
  }

  public get stats(): AssetPackStats {
    return {
      sourceBytes: this._sourceBytes,
      fetchedBlocks: this._fetchedBlocks,
      persistentHits: this._persistentHits,
      decodedHits: this._decodedHits,
      decodedBytes: this._decodedBytes,
      activeReads: this._active,
      pendingBlocks: this._pending.size,
    };
  }

  /** Returns owned bytes; mutation cannot change cached authenticated content. */
  public async read(key: string, options: AssetPackReadOptions = {}): Promise<Uint8Array<ArrayBuffer>> {
    await this.open(options.signal === undefined ? {} : { signal: options.signal });
    const entry = this._entryRequired(key);
    const offset = options.offset ?? 0;
    const length = options.length ?? entry.size - offset;

    packRange(offset, length, entry.size, 'asset read');

    if (length > (this._options.limits?.maxReadBytes ?? DEFAULT_ASSET_PACK_LIMITS.maxReadBytes)) {
      failAssetPack('asset read exceeds materialization limit; use stream or a bounded range');
    }

    const output = new Uint8Array(length);
    let written = 0;

    for await (const part of this._parts(entry, offset, length, options)) {
      output.set(part, written);
      written += part.byteLength;
    }

    if (offset === 0 && length === entry.size) {
      await verifyPackHash(output, entry.hash);
    }

    options.signal?.throwIfAborted();
    this._assertUsable();

    return output;
  }

  /** Authenticates each independently addressed block before yielding owned bytes. */
  public async *stream(key: string, options: AssetPackReadOptions = {}): AsyncGenerator<Uint8Array<ArrayBuffer>> {
    await this.open(options.signal === undefined ? {} : { signal: options.signal });
    const entry = this._entryRequired(key);
    const offset = options.offset ?? 0;
    const length = options.length ?? entry.size - offset;

    packRange(offset, length, entry.size, 'asset stream');

    for await (const part of this._parts(entry, offset, length, options)) {
      yield new Uint8Array(part);
    }
  }

  /** Prefetches storage blocks, without creating resources or ownership claims. */
  public async prefetch(keys: Iterable<string>, options: AssetPackPrefetchOptions = {}): Promise<void> {
    await this.open(options.signal === undefined ? {} : { signal: options.signal });
    const work = [...new Set(keys)];
    const seen = new Set(work);
    const blocks = new Set<number>();

    for (let cursor = 0; cursor < work.length; cursor++) {
      const key = work[cursor];

      if (key === undefined) {
        continue;
      }

      const entry = this._entryRequired(key);

      for (const span of entry.spans) {
        blocks.add(span.block);
      }

      if (options.dependencies === true) {
        for (const dependency of entry.dependencies) {
          if (!seen.has(dependency) && this._requireIndex().entry(dependency) !== undefined) {
            seen.add(dependency);
            work.push(dependency);
          }
        }
      }
    }

    const iterator = blocks.values();

    const run = async (): Promise<void> => {
      for (;;) {
        options.signal?.throwIfAborted();
        const next = iterator.next();

        if (next.done === true) {
          return;
        }

        await this._block(next.value, options.signal, options.priority ?? 0);
      }
    };

    await Promise.all(Array.from({ length: Math.min(this._concurrency, blocks.size) }, run));
  }

  /** Terminal close cancels acquisition, releases caches and closes the source. */
  public async close(): Promise<void> {
    if (this._closed) {
      return;
    }

    this._closed = true;
    this._controller.abort(new DOMException('AssetPack closed', 'AbortError'));

    for (const pending of this._pending.values()) {
      pending.controller.abort(this._controller.signal.reason);
      pending.reject(this._controller.signal.reason);
    }

    this._queue.length = 0;
    this._pending.clear();
    this._decoded.clear();
    this._decodedBytes = 0;
    this._index = undefined;
    this._header = undefined;
    await this._source.close?.();
  }

  private async _open(): Promise<void> {
    if (this._source instanceof HttpAssetPackSource) {
      await this._source.open(this._controller.signal);
    }

    const fixed = new Uint8Array(await this._source.read(0, ASSET_PACK_HEADER_SIZE, this._controller.signal));
    const header = readAssetPackHeader(fixed, this._source.byteLength, this._options.limits);
    const index = new Uint8Array(await this._source.read(header.indexOffset, header.indexLength, this._controller.signal));

    this._sourceBytes += fixed.byteLength + index.byteLength;
    await verifyPackHash(index, header.indexHash);
    const signature =
      header.signatureLength === 0
        ? new Uint8Array()
        : new Uint8Array(await this._source.read(header.signatureOffset, header.signatureLength, this._controller.signal));

    this._sourceBytes += signature.byteLength;
    await verifyPackSignature(fixed, index, signature, {
      ...(this._options.trustedKeys === undefined ? {} : { trustedKeys: this._options.trustedKeys }),
      ...(this._options.requireSignature === undefined ? {} : { requireSignature: this._options.requireSignature }),
    });
    const parsed = new AssetPackIndex(index, header, this._options.limits);

    this._assertUsable();
    this._header = header;
    this._index = parsed;
  }

  private _assertUsable(): void {
    if (this._closed) {
      failAssetPack('pack is closed');
    }
  }

  private _requireIndex(): AssetPackIndex {
    this._assertUsable();

    if (this._index === undefined) {
      failAssetPack('open the pack before inspecting its index');
    }

    return this._index;
  }

  private _entryRequired(key: string): AssetPackEntry {
    const entry = this.entry(key);

    if (entry === undefined) {
      failAssetPack(`asset is not present: ${JSON.stringify(key)}`);
    }

    return entry;
  }

  private async *_parts(
    entry: AssetPackEntry,
    offset: number,
    length: number,
    options: AssetPackReadOptions,
  ): AsyncGenerator<Uint8Array<ArrayBuffer>> {
    let position = 0;
    const end = offset + length;

    for (const span of entry.spans) {
      const next = position + span.length;

      if (next > offset && position < end) {
        options.signal?.throwIfAborted();
        const block = await this._block(span.block, options.signal, options.priority ?? 0);
        const start = Math.max(offset - position, 0);
        const stop = Math.min(end - position, span.length);

        this._assertUsable();
        yield block.subarray(span.offset + start, span.offset + stop);
      }

      position = next;

      if (position >= end) {
        break;
      }
    }
  }

  private async _block(index: number, signal: AbortSignal | undefined, priority: number): Promise<Uint8Array<ArrayBuffer>> {
    signal?.throwIfAborted();
    this._assertUsable();

    if (!Number.isFinite(priority)) {
      failAssetPack('block priority must be finite');
    }

    const held = this._decoded.get(index);

    if (held !== undefined) {
      this._decodedHits++;
      this._decoded.delete(index);
      this._decoded.set(index, held);

      return held;
    }

    let pending = this._pending.get(index);

    if (pending === undefined) {
      if (this._pending.size >= this._pendingLimit) {
        failAssetPack('pending block budget is exhausted');
      }

      let resolveBlock: (value: Uint8Array<ArrayBuffer>) => void = () => undefined;
      let rejectBlock: (error: unknown) => void = () => undefined;
      const promise = new Promise<Uint8Array<ArrayBuffer>>((resolve, reject) => {
        resolveBlock = resolve;
        rejectBlock = reject;
      });

      pending = { index, priority, controller: new AbortController(), promise, resolve: resolveBlock, reject: rejectBlock, waiters: 0 };
      this._pending.set(index, pending);
      this._queue.push(pending);
      this._queue.sort((a, b) => b.priority - a.priority);
    } else if (priority > pending.priority) {
      pending.priority = priority;
      this._queue.sort((a, b) => b.priority - a.priority);
    }

    pending.waiters++;
    this._drain();

    try {
      return await waitFor(pending.promise, signal);
    } finally {
      pending.waiters--;

      if (pending.waiters === 0 && this._pending.get(index) === pending) {
        pending.controller.abort(new DOMException('No acquisition waiters remain', 'AbortError'));
        this._pending.delete(index);
        const queued = this._queue.indexOf(pending);

        if (queued !== -1) {
          this._queue.splice(queued, 1);
          pending.reject(pending.controller.signal.reason);
        }
      }
    }
  }

  private _drain(): void {
    while (!this._closed && this._active < this._concurrency && this._queue.length > 0) {
      const pending = this._queue.shift();

      if (pending === undefined) {
        break;
      }

      if (pending.controller.signal.aborted) {
        pending.reject(abortReason(pending.controller.signal));
        continue;
      }

      this._active++;
      void this._fetchBlock(pending.index, pending.controller.signal)
        .then(bytes => {
          if (!this._closed && !pending.controller.signal.aborted) {
            this._cache(pending.index, bytes);
            pending.resolve(bytes);
          } else {
            pending.reject(pending.controller.signal.reason ?? this._controller.signal.reason);
          }
        }, pending.reject)
        .finally(() => {
          this._active--;

          if (this._pending.get(pending.index) === pending) {
            this._pending.delete(pending.index);
          }

          this._drain();
        });
    }
  }

  private _cache(index: number, bytes: Uint8Array<ArrayBuffer>): void {
    if (bytes.byteLength > this._cacheLimit) {
      return;
    }

    while (this._decodedBytes + bytes.byteLength > this._cacheLimit) {
      const oldest = this._decoded.entries().next().value;

      if (oldest === undefined) {
        break;
      }

      this._decoded.delete(oldest[0]);
      this._decodedBytes -= oldest[1].byteLength;
    }

    this._decoded.set(index, bytes);
    this._decodedBytes += bytes.byteLength;
  }

  private async _fetchBlock(index: number, signal: AbortSignal): Promise<Uint8Array<ArrayBuffer>> {
    const table = this._requireIndex();
    const block = table.block(index);
    const store = this._options.store;
    let stored: Uint8Array<ArrayBuffer> | undefined;

    try {
      if (store !== undefined) {
        stored = await waitFor(store.get(block.hash), signal);
      }
    } catch {
      // Persistence is an optional cache; verified source acquisition remains authoritative.
    }

    if (stored !== undefined) {
      try {
        if (stored.byteLength !== block.storedSize) {
          failAssetPack('cached block has incorrect length');
        }

        stored = new Uint8Array(stored);
        await verifyPackHash(stored, block.hash);
        this._persistentHits++;
      } catch {
        stored = undefined;
      }
    }

    signal.throwIfAborted();

    if (stored === undefined) {
      stored = await this._source.read(block.offset, block.storedSize, signal);

      if (stored.byteLength !== block.storedSize) {
        failAssetPack('source returned an incorrect block length');
      }

      this._sourceBytes += stored.byteLength;
      this._fetchedBlocks++;
      await verifyPackHash(stored, block.hash);
      signal.throwIfAborted();

      try {
        if (store !== undefined) {
          await waitFor(store.put(block.hash, new Uint8Array(stored)), signal);
        }
      } catch {
        // Cache storage failures do not invalidate authenticated source bytes.
      }
    }

    signal.throwIfAborted();

    if (block.keyId !== undefined && block.nonce !== undefined) {
      const provider = this._options.keyProvider;

      if (provider === undefined) {
        failAssetPack(`no key provider for encrypted content key ${JSON.stringify(block.keyId)}`);
      }

      const key = await waitFor(provider(block.keyId, table.domain, signal), signal);

      stored = await decryptPackBlock(
        stored,
        {
          domain: table.domain,
          keyId: block.keyId,
          codec: block.codec,
          decodedSize: block.decodedSize,
          contentHash: block.contentHash,
          nonce: block.nonce,
        },
        key,
      );
    }

    signal.throwIfAborted();
    const decoded = block.codec === 'none' ? stored : await this._inflate(block, stored, signal);

    if (decoded.byteLength !== block.decodedSize) {
      failAssetPack('decoded block has incorrect length');
    }

    await verifyPackHash(decoded, block.contentHash);
    signal.throwIfAborted();

    return decoded;
  }

  private async _inflate(block: AssetPackBlock, stored: Uint8Array<ArrayBuffer>, signal: AbortSignal): Promise<Uint8Array<ArrayBuffer>> {
    if (typeof DecompressionStream === 'undefined') {
      failAssetPack('deflate-raw requires DecompressionStream support');
    }

    const stream = new ReadableStream<BufferSource>({
      start(controller) {
        controller.enqueue(stored);
        controller.close();
      },
    });
    const reader = stream.pipeThrough(new DecompressionStream('deflate-raw')).getReader();
    const output = new Uint8Array(block.decodedSize);
    let written = 0;

    const abort = (): void => {
      void reader.cancel(abortReason(signal)).catch(() => undefined);
    };

    signal.addEventListener('abort', abort, { once: true });

    try {
      for (;;) {
        signal.throwIfAborted();
        const { done, value } = await reader.read();

        if (done) {
          break;
        }

        if (value.byteLength > output.byteLength - written) {
          await reader.cancel();
          failAssetPack('decompression exceeds declared block size');
        }

        output.set(value, written);
        written += value.byteLength;
      }
    } finally {
      signal.removeEventListener('abort', abort);
      reader.releaseLock();
    }

    if (written !== output.byteLength) {
      failAssetPack('decompression did not produce the declared block size');
    }

    return output;
  }
}
