import { coreAssetTypes } from '#assets/coreAssetTypes';
import { Loader, LoadPriority } from '#assets/Loader';
import { WeakHandleSet } from '#assets/WeakHandleSet';
import { materializeAssetTypes } from '#core/extensions/materialize';
import { Texture } from '#rendering/texture/Texture';

import { createBuiltinLeaf } from './builtin-leaf';

/** Loader with all core asset bindings (mirrors createCoreLoader in the sibling suites). */
const createCoreLoader = (): Loader => {
  const loader = new Loader();
  const owner = loader.createScope({ name: 'owner' });
  materializeAssetTypes(loader, coreAssetTypes);

  return loader;
};

const originalFetch = global.fetch;

const mockFetchImage = (): void => {
  global.fetch = vi.fn(
    async (): Promise<Response> =>
      ({
        ok: true,
        status: 200,
        statusText: 'OK',
        arrayBuffer: async () => new ArrayBuffer(8),
      }) as unknown as Response,
  );
};

/** Typed introspection over the private deferred registry. */
const deferredHandles = (loader: Loader, key: string): WeakHandleSet | undefined =>
  (loader as unknown as { _residency: { _deferred: Map<string, { handles: WeakHandleSet }> } })._residency._deferred.get(key)?.handles;

const deferredHas = (loader: Loader, key: string): boolean =>
  (loader as unknown as { _residency: { _deferred: Map<string, unknown> } })._residency._deferred.has(key);

const evictedHas = (loader: Loader, key: string): boolean =>
  (loader as unknown as { _residency: { _evicted: Set<string> } })._residency._evicted.has(key);

const keyOf = (loader: Loader, source: string): string =>
  (loader as unknown as { _canonicalize(t: unknown, s: string): { key: string } })._canonicalize(Texture, source).key;

/**
 * Real major GC + macrotask hops so reclaimed WeakRefs settle. `--expose-gc` comes
 * from the shared vitest project factory, so an absent `gc` is a config regression
 * to surface rather than a reason to skip.
 */
const forceGc = async (): Promise<void> => {
  const gc = (globalThis as { gc?: () => void }).gc;

  if (!gc) {
    throw new Error('globalThis.gc is unavailable — the test project must pass --expose-gc to the fork pool');
  }

  for (let i = 0; i < 10; i++) {
    gc();
    await new Promise(resolve => setTimeout(resolve, 0));
  }
};

describe('deferred handle bookkeeping (audit A4 / A5)', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(async () => ({ width: 4, height: 4 })),
    );
    mockFetchImage();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    global.fetch = originalFetch;
  });

  test('a background load survives GC after another participant cancels during the fetch', async () => {
    const loader = createCoreLoader();
    const owner = loader.createScope();
    let markStarted!: () => void;
    const started = new Promise<void>(resolve => {
      markStarted = resolve;
    });
    let respond!: (response: Response) => void;
    const response = new Promise<Response>(resolve => {
      respond = resolve;
    });
    const fetch = vi.fn((_input: unknown, _init?: RequestInit) => {
      markStarted();

      return response;
    });
    global.fetch = fetch;
    const options = { priority: LoadPriority.Background };
    const cancelled = owner.load('shared.png', options);
    const result = vi.fn<(width: number) => void>();
    const failure = vi.fn<(error: unknown) => void>();
    void Promise.resolve(owner.load('shared.png', options)).then(texture => result(texture.width), failure);

    try {
      await started;
      cancelled.cancel();
      await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' });
      await forceGc();
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(fetch.mock.calls[0]?.[1]?.signal?.aborted).toBe(false);
      respond({ ok: true, arrayBuffer: async () => new ArrayBuffer(8) } as Response);
      await loader.awaitBackground();
      expect(loader.peek('shared.png')?.width).toBe(4);
      await vi.waitFor(() => expect(result).toHaveBeenCalledExactlyOnceWith(4));
      expect(failure).not.toHaveBeenCalled();
      owner.release('shared.png');
      expect(loader.inspect()).toHaveLength(0);
    } finally {
      respond(new Response(null, { status: 404 }));
      loader.destroy();
    }
  });

  // ── A4: evicted handles are held WEAKLY, not pinned for the loader's lifetime ──

  test('A4: an evicted handle is re-registered WEAKLY (WeakHandleSet), not in a strong Set', async () => {
    const loader = createCoreLoader();
    const owner = loader.createScope({ name: 'owner' });
    const key = keyOf(loader, 'x.png');

    const handle = owner.get('x.png');
    await handle.loaded;
    expect(handle.source).not.toBeNull();

    owner.release(handle); // refcount 0 → evict in place, re-arm for heal

    const handles = deferredHandles(loader, key);
    // The finding: before the fix the evicted handle sat in a strong Set for the
    // loader's lifetime. It must now live in a WeakHandleSet so the GC can
    // reclaim it once the game drops its last reference.
    expect(handles).toBeInstanceOf(WeakHandleSet);
    expect(handles?.has(handle)).toBe(true); // still healable while referenced
    expect(handle.source).toBeNull(); // payload actually dropped
  });

  test('A4: identity still heals in place after eviction (weak retention keeps the live handle)', async () => {
    const loader = createCoreLoader();
    const owner = loader.createScope({ name: 'owner' });

    const handle = owner.get('x.png');
    await handle.loaded;
    owner.release(handle);
    expect(handle.source).toBeNull();

    const again = owner.get('x.png');
    expect(again).toBe(handle); // SAME object — identity preserved across the heal
    await handle.loaded;
    expect(handle.source).not.toBeNull();
  });

  // GC-dependent proof that the A4 leak is actually closed: once the game drops
  // its last reference to an evicted handle, the deferred entry (and its evicted
  // marker) is reclaimed rather than accumulating forever. The structural test
  // above covers the wiring; only this one proves the reclamation happens.
  test('A4: a fully-released evicted handle is pruned from _deferred by the GC', async () => {
    const loader = createCoreLoader();
    const owner = loader.createScope({ name: 'owner' });
    const key = keyOf(loader, 'orphan.png');

    let handle: Texture | null = owner.get('orphan.png');
    await handle.loaded;

    owner.release(handle); // evict → re-registered weakly, no live claim
    expect(deferredHas(loader, key)).toBe(true);
    expect(evictedHas(loader, key)).toBe(true);

    // Drop the game's last reference so the evicted handle becomes GC-eligible.
    // eslint-disable-next-line no-useless-assignment -- intentional: releases the GC root under test
    handle = null;

    await forceGc();

    // FinalizationRegistry pruned the emptied entry - no unbounded growth.
    expect(deferredHas(loader, key)).toBe(false);
    expect(evictedHas(loader, key)).toBe(false);
  });

  // ── A5: a co-handle adopted from a stored donor joins the deferred set ──

  test('A5: a co-handle adopted from a stored donor appears in the deferred set', async () => {
    const loader = createCoreLoader();
    const owner = loader.createScope({ name: 'owner' });
    const key = keyOf(loader, 'x.png');

    // Donor stored first (loaded elsewhere before the co-handle is adopted).
    const donor = owner.get('x.png');
    await donor.loaded;
    expect(donor.source).not.toBeNull();

    // A distinct leaf for the SAME source (what Assets.from() hands back).
    const coHandle = createBuiltinLeaf('texture', 'x.png') as Texture;
    expect(coHandle).not.toBe(donor);

    loader._adopt(coHandle, loader.createScope({ name: 'adopter' }));

    // Filled in place from the stored donor...
    expect(coHandle.loadState).toBe('ready');
    expect(coHandle.source).not.toBeNull();
    // ...AND entered into the key's deferred set (the finding: previously it was
    // filled once but never tracked, so a later evict+heal skipped it).
    expect(deferredHandles(loader, key)?.has(coHandle)).toBe(true);
    expect(deferredHandles(loader, key)?.has(donor)).toBe(true);
  });

  test('A5: a co-handle is evicted AND healed alongside the donor across an eviction cycle', async () => {
    const loader = createCoreLoader();
    const owner = loader.createScope({ name: 'owner' });
    const key = keyOf(loader, 'x.png');
    const adopter = loader.createScope({ name: 'adopter' });

    const donor = owner.get('x.png'); // claims under the app-lifetime root scope
    await donor.loaded;

    const coHandle = createBuiltinLeaf('texture', 'x.png') as Texture;
    loader._adopt(coHandle, adopter); // claims under `adopter`
    expect(coHandle.source).not.toBeNull();

    // Drop BOTH claim scopes → refcount 0 → evict.
    owner.release(donor); // releases the root-scope claim
    loader._release(key, adopter); // releases the adopter-scope claim → eviction

    // The finding: previously only the donor was re-armed; the co-handle kept its
    // stale payload. Both must now drop in place.
    expect(donor.source).toBeNull();
    expect(coHandle.source).toBeNull();
    expect(coHandle.loadState).toBe('loading');

    // Re-claim → one re-fetch heals EVERY live consumer in place.
    const again = owner.get('x.png');
    expect(again).toBe(donor);
    await donor.loaded;

    expect(donor.source).not.toBeNull();
    expect(coHandle.source).not.toBeNull();
    expect(coHandle.loadState).toBe('ready');
  });
});
