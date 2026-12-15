// @vitest-environment node
import { AssetPack } from '#assets/pack/AssetPack';
import type { AssetPackSource } from '#assets/pack/AssetPackSource';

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
