// @vitest-environment node
import type { ContainerBlockStore } from '#assets/container/containerBlockStore';
import { AssetPack, type AssetPackKeyProvider } from '#assets/exopack/AssetPack';
import type { AssetPackSource } from '#assets/exopack/AssetPackSource';

import { encodeAssetPack } from '../../packages/exojs-build/src/assetPack';
import { decodeAssetPackHeader, decodeAssetPackIndex } from '../../packages/exojs-build/src/assetPackFormat';

const fixture = async (maxPendingBlocks = 8) => {
  const contents = ['a.bin', 'b.bin', 'c.bin'].map((key, index) => ({ key, type: 'binary', bytes: new Uint8Array(16).fill(index + 1) }));
  const bytes = await encodeAssetPack(contents, { blockSize: 16, compression: 'none' });
  const header = decodeAssetPackHeader(bytes.subarray(0, 160), bytes.length);
  const index = decodeAssetPackIndex(bytes.subarray(header.indexOffset, header.indexOffset + header.indexLength), header);
  const byOffset = new Map(index.blocks.map((block, ordinal) => [block.offset, contents[ordinal].key]));
  const starts: string[] = [];
  const aborted: string[] = [];
  const releases = new Map<string, () => void>();
  const source: AssetPackSource = {
    byteLength: bytes.length,
    read: vi.fn(async (offset, length, signal) => {
      signal?.throwIfAborted();
      const key = byOffset.get(offset);

      if (key !== undefined) {
        starts.push(key);
        await new Promise<void>((resolve, reject) => {
          const abort = (): void => {
            aborted.push(key);
            releases.delete(key);
            const reason: unknown = signal?.reason;
            reject(reason instanceof Error ? reason : new DOMException('Canceled test read', 'AbortError'));
          };

          releases.set(key, () => {
            signal?.removeEventListener('abort', abort);
            releases.delete(key);
            resolve();
          });
          signal?.addEventListener('abort', abort, { once: true });
        });
      }

      return bytes.subarray(offset, offset + length);
    }),
    close: vi.fn(),
  };
  const pack = new AssetPack(source, { concurrency: 1, maxPendingBlocks, cacheBytes: 0 });

  return {
    pack,
    source,
    starts,
    aborted,
    release: (key: string) => {
      const release = releases.get(key);

      if (release === undefined) {
        throw new Error(`No active read for ${key}`);
      }

      release();
    },
  };
};

const cacheFixture = async () => {
  const contents = ['a.bin', 'b.bin'].map((key, index) => ({ key, type: 'binary', bytes: new Uint8Array(16).fill(index + 1) }));
  const bytes = await encodeAssetPack(contents, { blockSize: 16, compression: 'none' });
  const store = {
    get: vi.fn<ContainerBlockStore['get']>(async () => undefined),
    put: vi.fn<ContainerBlockStore['put']>(async () => undefined),
  };
  const pack = new AssetPack(bytes, { store, concurrency: 1, cacheBytes: 0 });

  return { pack, store };
};

const protectedFixture = async () => {
  const rawKey = crypto.getRandomValues(new Uint8Array(32));
  const key = await crypto.subtle.importKey('raw', rawKey, 'AES-GCM', false, ['decrypt']);
  const bytes = await encodeAssetPack(
    [
      { key: 'protected.bin', type: 'binary', bytes: new Uint8Array(16).fill(1) },
      { key: 'public.bin', type: 'binary', bytes: new Uint8Array(16).fill(2), encrypt: false },
    ],
    {
      blockSize: 16,
      compression: 'none',
      // This fresh test key encrypts exactly one block; its nonce is used once.
      encryption: { keyId: 'test-key', key: rawKey, nonces: { next: async () => new Uint8Array(12) } },
    },
  );
  let releaseKey = (_key: CryptoKey): void => undefined;
  let rejectKey = (_reason: Error): void => undefined;
  const pendingKey = new Promise<CryptoKey>((resolve, reject) => {
    releaseKey = resolve;
    rejectKey = reject;
  });
  const provider = vi.fn<AssetPackKeyProvider>(() => pendingKey);
  const pack = new AssetPack(bytes, { keyProvider: provider, concurrency: 1, cacheBytes: 0 });

  return { pack, provider, release: () => releaseKey(key), reject: (error: Error) => rejectKey(error) };
};

describe('ExoPack bounded shared acquisitions', () => {
  test('canceling one caller keeps an acquisition needed by another caller alive', async () => {
    const { pack, starts, aborted, release } = await fixture();
    await pack.open();
    const controller = new AbortController();
    const canceled = pack.read('a.bin', { signal: controller.signal });
    const observed = canceled.catch(error => error as Error);
    const retained = pack.read('a.bin');
    await vi.waitFor(() => expect(starts).toEqual(['a.bin']));
    controller.abort();
    expect(await observed).toMatchObject({ name: 'AbortError' });
    expect(aborted).toEqual([]);
    release('a.bin');
    await expect(retained).resolves.toEqual(new Uint8Array(16).fill(1));
    expect(starts).toEqual(['a.bin']);
    await pack.close();
  });

  test('repeated queued cancellations release records while an active source remains stalled', async () => {
    const { pack, starts, release } = await fixture(2);
    await pack.open();
    const held = pack.read('a.bin');
    await vi.waitFor(() => expect(starts).toEqual(['a.bin']));

    for (let i = 0; i < 32; i++) {
      const controller = new AbortController();
      const queued = pack.read('b.bin', { signal: controller.signal });
      const observed = queued.catch(error => error as Error);
      await vi.waitFor(() => expect(pack.stats.pendingBlocks).toBe(2));
      controller.abort();
      expect(await observed).toMatchObject({ name: 'AbortError' });
      expect(pack.stats.pendingBlocks).toBe(1);
      // The public pending count alone missed the original bug: canceled
      // records were removed from its map but retained indefinitely by the
      // scheduler array. Inspect storage here to qualify the memory bound.
      expect((pack as unknown as { _queue: unknown[] })._queue).toHaveLength(0);
    }

    const next = pack.read('c.bin');
    await vi.waitFor(() => expect(pack.stats.pendingBlocks).toBe(2));
    release('a.bin');
    await held;
    await vi.waitFor(() => expect(starts).toEqual(['a.bin', 'c.bin']));
    release('c.bin');
    await expect(next).resolves.toEqual(new Uint8Array(16).fill(3));
    await pack.close();
  });

  test('a foreground join promotes an already queued prefetch without duplicating its read', async () => {
    const { pack, starts, release } = await fixture();
    await pack.open();
    const held = pack.read('a.bin');
    await vi.waitFor(() => expect(starts).toEqual(['a.bin']));
    const background = pack.prefetch(['b.bin'], { priority: -10 });
    const normal = pack.read('c.bin', { priority: 0 });
    await vi.waitFor(() => expect(pack.stats.pendingBlocks).toBe(3));
    const foreground = pack.read('b.bin', { priority: 10 });
    // Let the new caller join the existing queued block before the source is
    // released; the join itself performs no source I/O.
    await new Promise<void>(resolveTurn => setTimeout(resolveTurn, 0));
    release('a.bin');
    await held;
    await vi.waitFor(() => expect(starts).toEqual(['a.bin', 'b.bin']));
    release('b.bin');
    await Promise.all([background, foreground]);
    await vi.waitFor(() => expect(starts).toEqual(['a.bin', 'b.bin', 'c.bin']));
    release('c.bin');
    await normal;
    expect(starts.filter(key => key === 'b.bin')).toHaveLength(1);
    await pack.close();
  });

  test('already canceled open performs no source read or background acquisition', async () => {
    const { pack, source } = await fixture();
    const controller = new AbortController();
    controller.abort();
    await expect(async () => pack.open({ signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
    expect(source.read).not.toHaveBeenCalled();
    await pack.close();
    expect(source.close).toHaveBeenCalledOnce();
  });
});

describe('ExoPack optional persistent cache cancellation', () => {
  test.each(['get', 'put'] as const)('canceling a stalled %s releases the active slot and permits the next read', async stage => {
    const { pack, store } = await cacheFixture();
    const never = new Promise<never>(() => undefined);
    store[stage].mockImplementationOnce(() => never);
    const controller = new AbortController();

    try {
      const observed = pack.read('a.bin', { signal: controller.signal }).catch(error => error as Error);
      await vi.waitFor(() => expect(store[stage]).toHaveBeenCalledOnce());
      expect(pack.stats.activeReads).toBe(1);
      controller.abort();
      expect(await observed).toMatchObject({ name: 'AbortError' });
      await vi.waitFor(() => expect(pack.stats.activeReads).toBe(0));
      expect(pack.stats.pendingBlocks).toBe(0);
      await expect(pack.read('b.bin')).resolves.toEqual(new Uint8Array(16).fill(2));
      expect(store[stage]).toHaveBeenCalledTimes(2);
    } finally {
      await pack.close();
    }
  });

  test.each(['get', 'put'] as const)('canceling one waiter during %s preserves the shared acquisition', async stage => {
    const { pack, store } = await cacheFixture();
    let release = (): void => undefined;
    const stalled = new Promise<void>(resolve => {
      release = resolve;
    });
    store[stage].mockImplementationOnce(() => stalled.then<undefined>(() => undefined));
    const controller = new AbortController();

    try {
      await pack.open();
      const observed = pack.read('a.bin', { signal: controller.signal }).catch(error => error as Error);
      const retained = pack.read('a.bin');
      await vi.waitFor(() => expect(store[stage]).toHaveBeenCalledOnce());
      controller.abort();
      expect(await observed).toMatchObject({ name: 'AbortError' });
      expect(pack.stats.activeReads).toBe(1);
      expect(pack.stats.pendingBlocks).toBe(1);
      release();
      await expect(retained).resolves.toEqual(new Uint8Array(16).fill(1));
      expect(store.get).toHaveBeenCalledOnce();
      expect(store.put).toHaveBeenCalledOnce();
    } finally {
      release();
      await pack.close();
    }
  });

  test('rejects an oversized cached value before allocating a snapshot', async () => {
    const { pack, store } = await cacheFixture();
    const corrupt = new Uint8Array(32);
    store.get.mockResolvedValueOnce(corrupt);
    let corruptCopies = 0;
    vi.stubGlobal(
      'Uint8Array',
      new Proxy(Uint8Array, {
        construct(target, argumentsList) {
          if (argumentsList[0] === corrupt) {
            corruptCopies++;
          }

          return Reflect.construct(target, argumentsList) as Uint8Array<ArrayBuffer>;
        },
      }),
    );

    try {
      await expect(pack.read('a.bin')).resolves.toEqual(new Uint8Array(16).fill(1));
      expect(corruptCopies).toBe(0);
      expect(pack.stats.persistentHits).toBe(0);
      expect(pack.stats.fetchedBlocks).toBe(1);
    } finally {
      vi.unstubAllGlobals();
      await pack.close();
    }
  });
});

describe('ExoPack key provider cancellation', () => {
  test('the last canceled waiter releases a stalled key acquisition and handles a late provider failure', async () => {
    const { pack, provider, release, reject } = await protectedFixture();
    const controller = new AbortController();
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);

    try {
      const observed = pack.read('protected.bin', { signal: controller.signal }).catch(error => error as Error);
      await vi.waitFor(() => expect(provider).toHaveBeenCalledOnce());
      expect(pack.stats.activeReads).toBe(1);
      controller.abort();
      expect(await observed).toMatchObject({ name: 'AbortError' });
      expect(provider.mock.calls[0]?.[2]?.aborted).toBe(true);
      await vi.waitFor(() => expect(pack.stats.activeReads).toBe(0));
      expect(pack.stats.pendingBlocks).toBe(0);

      // The provider is still unresolved, but the only scheduler slot is free.
      await expect(pack.read('public.bin')).resolves.toEqual(new Uint8Array(16).fill(2));
      expect(provider).toHaveBeenCalledOnce();
      reject(new Error('Late key service failure'));
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(unhandled).not.toHaveBeenCalled();
      expect(pack.stats.activeReads).toBe(0);
      expect(pack.stats.pendingBlocks).toBe(0);
    } finally {
      release();
      await pack.close();
      process.off('unhandledRejection', unhandled);
    }
  });

  test('one canceled waiter leaves a shared key acquisition and authenticated read alive', async () => {
    const { pack, provider, release } = await protectedFixture();
    const controller = new AbortController();

    try {
      await pack.open();
      const observed = pack.read('protected.bin', { signal: controller.signal }).catch(error => error as Error);
      const retained = pack.read('protected.bin');
      await vi.waitFor(() => expect(provider).toHaveBeenCalledOnce());
      controller.abort();
      expect(await observed).toMatchObject({ name: 'AbortError' });
      expect(provider.mock.calls[0]?.[2]?.aborted).toBe(false);
      expect(pack.stats.activeReads).toBe(1);
      expect(pack.stats.pendingBlocks).toBe(1);
      release();
      await expect(retained).resolves.toEqual(new Uint8Array(16).fill(1));
      expect(provider).toHaveBeenCalledOnce();
      expect(pack.stats.fetchedBlocks).toBe(1);
      expect(pack.stats.activeReads).toBe(0);
    } finally {
      release();
      await pack.close();
    }
  });
});
