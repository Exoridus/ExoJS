import type { AssetLoadHandle } from '#assets/assetLoadGroup';
import { _readMeta } from '#assets/assetMeta';
import { type AssetRef } from '#assets/AssetRef';
import { Assets } from '#assets/Assets';
import { coreAssetTypes } from '#assets/coreAssetTypes';
import { Loader, LoadPriority } from '#assets/Loader';
import type { LoaderScope } from '#assets/LoaderScope';
import type { LoadingQueue } from '#assets/LoadingQueue';
import { JsonAsset } from '#assets/tokens';
import { Application } from '#core/Application';
import { logger } from '#core/Logger';
import { materializeAssetTypes } from '#core/extensions/materialize';
import { Sprite } from '#rendering/sprite/Sprite';
import { Texture } from '#rendering/texture/Texture';
import { ScaleModes } from '#rendering/types';

import { createBuiltinLeaf } from './builtin-leaf';

/** Loader with all core asset bindings (mirrors createCoreLoader in loader-seamless.test.ts / asset-ref.test.ts). */
const createCoreLoader = (): Loader => {
  const loader = new Loader();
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

const mockFetchJson = (payload: unknown): void => {
  global.fetch = vi.fn(
    async (): Promise<Response> =>
      ({
        ok: true,
        status: 200,
        statusText: 'OK',
        json: async () => payload,
        text: async () => JSON.stringify(payload),
        arrayBuffer: async () => new ArrayBuffer(0),
      }) as unknown as Response,
  );
};

/**
 * A SINGLE persistent fetch mock that starts failing (404) and switches to
 * succeeding once `succeed()` is called - unlike `mockFetchImage`/`mockFetchJson`
 * (which install a brand-new `vi.fn()` per call), this keeps one mock alive
 * across a failure→retry cycle so the call count can prove "exactly one new
 * fetch per retry, never zero, never two".
 */
const togglableImageFetch = (): { readonly fetchMock: ReturnType<typeof vi.fn>; succeed(): void } => {
  let ok = false;
  const fetchMock = vi.fn(async (): Promise<Response> =>
    ok
      ? ({ ok: true, status: 200, statusText: 'OK', arrayBuffer: async () => new ArrayBuffer(8) } as unknown as Response)
      : ({ ok: false, status: 404, statusText: 'Not Found' } as Response),
  );

  global.fetch = fetchMock as unknown as typeof fetch;

  return {
    fetchMock,
    succeed(): void {
      ok = true;
    },
  };
};

/** Value-asset (json) twin of {@link togglableImageFetch}. */
const togglableJsonFetch = (payload: unknown): { readonly fetchMock: ReturnType<typeof vi.fn>; succeed(): void } => {
  let ok = false;
  const fetchMock = vi.fn(async (): Promise<Response> =>
    ok
      ? ({
          ok: true,
          status: 200,
          statusText: 'OK',
          json: async () => payload,
          text: async () => JSON.stringify(payload),
          arrayBuffer: async () => new ArrayBuffer(0),
        } as unknown as Response)
      : ({ ok: false, status: 404, statusText: 'Not Found' } as Response),
  );

  global.fetch = fetchMock as unknown as typeof fetch;

  return {
    fetchMock,
    succeed(): void {
      ok = true;
    },
  };
};

/** Alias-keyed background-queue probe (mirrors load-background-option.test.ts). */
const isQueued = (loader: Loader, alias: string): boolean =>
  [
    ...(
      loader as unknown as { _residency: { _backgroundQueue: Map<string, { asset: { source: string } }> } }
    )._residency._backgroundQueue.values(),
  ].some(e => e.asset.source === alias);

describe('Loader._adopt', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(async () => ({ width: 4, height: 4 })),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    global.fetch = originalFetch;
  });

  test('fills an externally-created placeholder Texture in place after fetch (identity preserved)', async () => {
    mockFetchImage();
    const loader = createCoreLoader();
    const owner = loader.createScope({ name: 'owner' });

    // Built with NO loader at all - mirrors what Assets.from() hands back.
    const leaf = createBuiltinLeaf('texture', 'ship.png') as Texture;

    expect(leaf.loadState).toBe('idle');
    expect(leaf.width).toBe(0);

    loader._adopt(leaf, loader.createScope({ name: 'claimer' }));

    await expect(leaf.loaded).resolves.toBe(leaf); // heals in place — SAME object
    expect(leaf.loadState).toBe('ready');
    expect(leaf).toBeInstanceOf(Texture);
    expect(leaf.width).toBe(4);

    // The loader's own get() for the same source resolves to the adopted handle.
    expect(owner.get('ship.png')).toBe(leaf);
  });

  test('adopting the same handle twice does not restart the fetch (idempotent)', async () => {
    mockFetchImage();
    const loader = createCoreLoader();
    const owner = loader.createScope({ name: 'owner' });
    const leaf = createBuiltinLeaf('texture', 'ship.png') as Texture;
    const claimer = loader.createScope({ name: 'claimer' });
    const warnSpy = vi.spyOn(logger, 'warn');

    loader._adopt(leaf, claimer);
    loader._adopt(leaf, claimer);

    await expect(leaf.loaded).resolves.toBe(leaf);
    expect(leaf.loadState).toBe('ready');
    expect(global.fetch).toHaveBeenCalledTimes(1);
    // Idempotent re-adopt of the SAME handle must stay a silent no-op.
    expect(warnSpy).not.toHaveBeenCalled();

    warnSpy.mockRestore();
  });

  test('duplicate source, two distinct handles adopted while in flight: BOTH heal from ONE fetch, no warn (multi-handle fill)', async () => {
    mockFetchImage();
    const loader = createCoreLoader();
    const owner = loader.createScope({ name: 'owner' });
    const warnSpy = vi.spyOn(logger, 'warn');

    const a = createBuiltinLeaf('texture', 'x.png') as Texture;
    const b = createBuiltinLeaf('texture', 'x.png') as Texture;

    loader._adopt(a, loader.createScope({ name: 'claimer-a' }));
    loader._adopt(b, loader.createScope({ name: 'claimer-b' })); // second distinct handle, first still in flight

    await Promise.all([a.loaded, b.loaded]);

    expect(a.loadState).toBe('ready');
    expect(b.loadState).toBe('ready');
    expect(a).not.toBe(b); // distinct objects, both filled in place
    expect(a.width).toBe(4);
    expect(b.width).toBe(4);
    expect(global.fetch).toHaveBeenCalledTimes(1); // ONE decode shared across both handles
    // Same (default) sampler on both, so the duplicate-source hang warning must NOT fire.
    expect(warnSpy).not.toHaveBeenCalled();

    warnSpy.mockRestore();
  });

  test('a live load group preserves tuple and plain object results with one fetch', async () => {
    mockFetchImage();
    const loader = createCoreLoader();
    const a = createBuiltinLeaf('texture', 'hero.png') as Texture;
    const b = createBuiltinLeaf('texture', 'hero.png') as Texture;

    try {
      const queue = loader._applicationScope.load([a, b]);
      expect(queue.progress.total).toBe(2);
      await expect(queue).resolves.toEqual([a, b]);
      const key = Symbol('a');
      await expect(loader._applicationScope.load({ a, [key]: b })).resolves.toEqual({ a, [key]: b });
      await expect(loader._applicationScope.load(a)).resolves.toBe(a);
      expect(queue.progress).toEqual({ total: 2, loaded: 2, pending: 0, failed: 0 });
      expect(global.fetch).toHaveBeenCalledTimes(1);
    } finally {
      loader.destroy();
    }
  });

  test('Application.load claims a group and releases it at application destruction', async () => {
    class DecodedBitmap {
      public readonly width = 4;
      public readonly height = 4;
      public closes = 0;

      public close(): void {
        this.closes++;
      }
    }

    const bitmap = new DecodedBitmap();
    vi.stubGlobal('ImageBitmap', DecodedBitmap);
    vi.stubGlobal('createImageBitmap', async () => bitmap);
    mockFetchImage();
    const app = new Application({ backend: { type: 'webgpu' }, hello: false });
    const a = createBuiltinLeaf('texture', 'hero.png') as Texture;
    const b = createBuiltinLeaf('texture', 'hero.png') as Texture;
    const readiness = [a.loaded, b.loaded];
    const releases: Texture[] = [];

    try {
      await expect(app.assets.load([a, b])).resolves.toEqual([a, b]);
      expect(a.source).toBe(bitmap);
      expect(b.source).toBe(bitmap);
      expect(global.fetch).toHaveBeenCalledTimes(1);
      a.addReleaseListener(() => releases.push(a));
      b.addReleaseListener(() => releases.push(b));
    } finally {
      await app.destroy();
    }

    expect(app.destroyOutcome?.status).toBe('completed');
    expect(app.loader.inspect()).toHaveLength(0);
    expect(releases).toEqual([a, b]);
    expect(bitmap.closes).toBe(1);
    expect(a.source).not.toBe(bitmap);
    expect(b.source).not.toBe(bitmap);
    expect(a._decodedAssetBitmap).toBeNull();
    expect(b._decodedAssetBitmap).toBeNull();
    expect(a.loaded).not.toBe(readiness[0]);
    expect(b.loaded).not.toBe(readiness[1]);
    await expect(Promise.all(readiness)).resolves.toEqual([a, b]);
    await expect(a.loaded).rejects.toMatchObject({ name: 'AbortError' });
    await expect(b.loaded).rejects.toMatchObject({ name: 'AbortError' });
  });

  test('live aliases can share pixels while retaining their logical frame sizes', async () => {
    mockFetchImage();
    const loader = createCoreLoader();
    loader.variants.profile = { textureFormats: [], resolution: 2 };
    const physical = new Texture('hero@2x.png');
    const logical = new Texture('hero@{1,2}x.png');
    const sprite = new Sprite(logical);

    try {
      await loader._applicationScope.load([physical, logical]);
      expect(global.fetch).toHaveBeenCalledTimes(1);
      expect(logical.source).toBe(physical.source);
      expect(logical.width).toBe(4);
      expect(logical.logicalWidth).toBe(2);
      expect(physical.logicalWidth).toBe(4);
      expect(sprite.width).toBe(2);
      expect(sprite.textureFrame.width).toBe(4);
      expect(sprite.getLocalBounds().width).toBe(2);
    } finally {
      sprite.destroy();
      loader.destroy();
    }
  });

  test('cancelling a live load group leaves a sibling claim on the same handle in flight', async () => {
    const loader = createCoreLoader();
    const a = createBuiltinLeaf('texture', 'hero.png') as Texture;
    let complete!: (response: Response) => void;
    global.fetch = vi.fn(
      () =>
        new Promise<Response>(resolve => {
          complete = resolve;
        }),
    );

    try {
      const abandoned = loader._applicationScope.load([a]);
      const wanted = loader._applicationScope.load([a]);
      abandoned.cancel();
      await expect(abandoned).rejects.toMatchObject({ name: 'AbortError' });
      await vi.waitFor(() => expect(complete).toBeDefined());
      complete(new Response(new ArrayBuffer(8)));
      await expect(wanted).resolves.toEqual([a]);
      expect(global.fetch).toHaveBeenCalledTimes(1);
    } finally {
      loader.destroy();
    }
  });

  test.each(['texture', 'text'] as const)('foreground demand promotes a parked %s without counting it twice', async kind => {
    if (kind === 'texture') {
      mockFetchImage();
    } else {
      global.fetch = vi.fn(async () => new Response('hero'));
    }

    const loader = createCoreLoader().setConcurrency(0);
    const scope = loader.createScope();
    const asset = createBuiltinLeaf(kind, kind === 'texture' ? 'hero.png' : 'hero.txt');
    const foreground = vi.fn();
    scope.onLoadStart.add(foreground);

    try {
      const background = scope.load([asset as AssetLoadHandle], { priority: LoadPriority.Background });
      const startsBeforeDemand = foreground.mock.calls.length;
      expect(global.fetch).not.toHaveBeenCalled();
      const demand = scope.load([asset as AssetLoadHandle]);
      const finished = Promise.all([background, demand]);
      void finished.catch(() => undefined);
      await vi.waitFor(() => expect(global.fetch).toHaveBeenCalledTimes(1), { timeout: 500 });
      const expected = kind === 'texture' ? asset : 'hero';
      await expect(finished).resolves.toEqual([[expected], [expected]]);
      expect(startsBeforeDemand).toBe(0);
      expect(foreground).toHaveBeenCalledTimes(1);
      expect(global.fetch).toHaveBeenCalledTimes(1);
    } finally {
      scope.destroy();
      loader.destroy();
    }
  });

  test('cancels a pending group for an already resident handle without releasing another owner', async () => {
    mockFetchImage();
    const loader = createCoreLoader();
    const owner = loader.createScope();
    const other = loader.createScope();
    const asset = createBuiltinLeaf('texture', 'hero.png') as Texture;

    try {
      await owner.load([asset]);
      const queued = other.load([asset]);
      queued.cancel();
      await expect(queued).rejects.toMatchObject({ name: 'AbortError' });
      expect(queued.progress.loaded).toBe(0);
      expect(asset.ready).toBe(true);
      expect(global.fetch).toHaveBeenCalledTimes(1);
    } finally {
      other.destroy();
      owner.destroy();
      loader.destroy();
    }
  });

  test('duplicate source, two handles with DIFFERENT textureOptions: one fetch, independent per-handle samplers', async () => {
    mockFetchImage();
    const loader = createCoreLoader();
    const owner = loader.createScope({ name: 'owner' });

    const a = createBuiltinLeaf('texture', 'x.png', { textureOptions: { scaleMode: ScaleModes.Nearest } }) as Texture;
    const b = createBuiltinLeaf('texture', 'x.png', { textureOptions: { scaleMode: ScaleModes.Linear } }) as Texture;

    expect(a.scaleMode).toBe(ScaleModes.Nearest); // applied at createPlaceholder
    expect(b.scaleMode).toBe(ScaleModes.Linear);

    loader._adopt(a, loader.createScope({ name: 'claimer-a' }));
    loader._adopt(b, loader.createScope({ name: 'claimer-b' }));

    await Promise.all([a.loaded, b.loaded]);

    expect(a.loadState).toBe('ready');
    expect(b.loadState).toBe('ready');
    expect(a.width).toBe(4); // shared decode reached both
    expect(b.width).toBe(4);
    // fill transplanted ONLY the decoded source - each handle kept its OWN sampler.
    expect(a.scaleMode).toBe(ScaleModes.Nearest);
    expect(b.scaleMode).toBe(ScaleModes.Linear);
    expect(a.scaleMode).not.toBe(b.scaleMode);
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  test('duplicate source in flight: a failing fetch fails BOTH co-handles', async () => {
    global.fetch = vi.fn(async () => ({ ok: false, status: 404, statusText: 'Not Found' }) as unknown as Response);
    const loader = createCoreLoader();
    const owner = loader.createScope({ name: 'owner' });

    const a = createBuiltinLeaf('texture', 'x.png') as Texture;
    const b = createBuiltinLeaf('texture', 'x.png') as Texture;

    loader._adopt(a, loader.createScope({ name: 'claimer-a' }));
    loader._adopt(b, loader.createScope({ name: 'claimer-b' }));

    await expect(a.loaded).rejects.toThrow();
    await expect(b.loaded).rejects.toThrow();
    expect(a.loadState).toBe('failed');
    expect(b.loadState).toBe('failed');
  });

  test('duplicate source, two value refs (json) adopted while in flight: BOTH fill from ONE fetch', async () => {
    mockFetchJson({ hp: 5 });
    const loader = createCoreLoader();
    const owner = loader.createScope({ name: 'owner' });

    const a = createBuiltinLeaf('json', 'cfg.json') as AssetRef<unknown>;
    const b = createBuiltinLeaf('json', 'cfg.json') as AssetRef<unknown>;

    loader._adopt(a, loader.createScope({ name: 'claimer-a' }));
    loader._adopt(b, loader.createScope({ name: 'claimer-b' }));

    await Promise.all([a.loaded, b.loaded]);

    expect(a.value).toEqual({ hp: 5 });
    expect(b.value).toEqual({ hp: 5 });
    expect(a).not.toBe(b);
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  test('duplicate source with a differing identity-relevant option (mimeType) yields two independent assets', async () => {
    mockFetchImage();
    const loader = createCoreLoader();
    const owner = loader.createScope({ name: 'owner' });
    const warnSpy = vi.spyOn(logger, 'warn');

    const a = createBuiltinLeaf('texture', 'x.png', { mimeType: 'image/png' }) as Texture;
    const b = createBuiltinLeaf('texture', 'x.png', { mimeType: 'image/webp' }) as Texture;

    loader._adopt(a, loader.createScope({ name: 'claimer-a' }));
    loader._adopt(b, loader.createScope({ name: 'claimer-b' }));

    await Promise.all([a.loaded, b.loaded]);

    // mimeType decides how the bytes are decoded, so the two requests are two
    // resources: each gets its own canonical key, fetch and residency row -
    // where the old alias-keyed model silently handed the second the first's
    // decode and warned about it.
    expect(loader['_canonicalize'](Texture, 'x.png', { mimeType: 'image/png' }).key).not.toBe(
      loader['_canonicalize'](Texture, 'x.png', { mimeType: 'image/webp' }).key,
    );
    expect(global.fetch).toHaveBeenCalledTimes(2);
    expect(loader.inspect()).toHaveLength(2);
    expect(warnSpy).not.toHaveBeenCalled();

    warnSpy.mockRestore();
  });

  test('resource already stored elsewhere before adopt: fills the adopted handle in place, preserves per-catalog identity, and release() finds its claim', async () => {
    mockFetchImage();
    const loader = createCoreLoader();
    const owner = loader.createScope({ name: 'owner' });

    // "Loaded elsewhere earlier" - the core catalog scenario: some other
    // consumer already claimed and fully loaded this source under its own
    // scope, well before this leaf is ever adopted.
    const stored = owner.get('x.png');
    await stored.loaded;
    expect(stored.loadState).toBe('ready');
    expect(stored.width).toBe(4);

    // Built with NO loader at all - mirrors what Assets.from() hands back -
    // and is a DISTINCT object from the already-stored resource.
    const leaf = createBuiltinLeaf('texture', 'x.png') as Texture;
    expect(leaf.loadState).toBe('idle');
    expect(leaf).not.toBe(stored);

    const claimer = loader.createScope({ name: 'adopter' });
    loader._adopt(leaf, claimer);

    // Bug: previously only _claim() ran for the already-stored branch, so the
    // adopted leaf never healed and stayed 'loading' forever.
    expect(leaf.loadState).toBe('ready');
    await expect(leaf.loaded).resolves.toBe(leaf);
    expect(leaf.width).toBe(4);
    expect(leaf).not.toBe(stored); // filled in place, not swapped — identity preserved

    // Bug: _handleKeys was never registered for this branch, so release(handle)
    // silently couldn't resolve the key and the claim leaked - release(handle)
    // must resolve the very key this scope claimed above.
    const key = loader['_canonicalize'](Texture, 'x.png').key;
    expect(loader['_residency']['_claims'].get(key)?.scopes.has(owner)).toBe(true);

    owner.release(leaf);

    expect(loader['_residency']['_claims'].get(key)?.scopes.has(owner)).toBe(false);
    expect(stored.loadState).toBe('ready'); // adopter's own claim still holds it alive
    expect(stored.width).toBe(4);

    // Releasing the adopter's own claim too drops the last scope → eviction.
    loader._release(key, claimer);
    expect(stored.loadState).toBe('loading');
    expect(stored.width).toBe(0);
  });

  test('fills an externally-created value leaf (AssetRef) in place after fetch', async () => {
    mockFetchJson({ hp: 3 });
    const loader = createCoreLoader();
    const owner = loader.createScope({ name: 'owner' });

    const leaf = createBuiltinLeaf('json', 'cfg.json') as AssetRef<unknown>;

    expect(leaf.loadState).toBe('idle');
    expect(() => leaf.value).toThrow("'idle'");

    loader._adopt(leaf, loader.createScope({ name: 'claimer' }));

    await expect(leaf.loaded).resolves.toEqual({ hp: 3 });
    expect(leaf.loadState).toBe('ready');
    expect(leaf.value).toEqual({ hp: 3 });
  });

  test('value already stored elsewhere before adopt: fills the adopted AssetRef in place and release() finds its claim', async () => {
    mockFetchJson({ hp: 3 });
    const loader = createCoreLoader();
    const owner = loader.createScope({ name: 'owner' });

    // "Loaded elsewhere earlier" - the core catalog scenario: a bulk load()
    // (not get()) already resolved this value under its own scope, well
    // before this leaf is ever adopted, and - crucially - WITHOUT ever
    // creating an AssetRef for the key (load() never touches `_refs`), so
    // this exercises the exact stored-raw-value fast path `_getRef` uses.
    await owner.load('cfg.json');

    const leaf = createBuiltinLeaf('json', 'cfg.json') as AssetRef<unknown>;
    expect(leaf.loadState).toBe('idle');

    const claimer = loader.createScope({ name: 'adopter' });
    loader._adopt(leaf, claimer);

    // Bug: previously only _claim() ran, so the adopted ref never filled and
    // .value stayed stuck throwing "'loading'" forever.
    expect(leaf.loadState).toBe('ready');
    await expect(leaf.loaded).resolves.toEqual({ hp: 3 });
    expect(leaf.value).toEqual({ hp: 3 });

    // Bug: release(handle) couldn't resolve the key for this branch either.
    const key = loader['_canonicalize'](JsonAsset, 'cfg.json').key;
    expect(loader['_residency']['_claims'].get(key)?.scopes.has(owner)).toBe(true);

    owner.release(leaf);

    expect(loader['_residency']['_claims'].get(key)?.scopes.has(owner)).toBe(false);
  });

  test('throws for a value with no assetMeta stamp', () => {
    const loader = createCoreLoader();
    const owner = loader.createScope({ name: 'owner' });

    expect(() => loader._adopt({}, loader.createScope({ name: 'claimer' }))).toThrow('no assetMeta');
  });
});

describe('Loader._adopt — retrying a failed catalog leaf (hardening)', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(async () => ({ width: 4, height: 4 })),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    global.fetch = originalFetch;
  });

  // ── seamless (Texture) ────────────────────────────────────────────────────

  test('re-adopting a failed seamless leaf retries and heals the SAME handle: failed → loading → ready (foreground)', async () => {
    const { fetchMock, succeed } = togglableImageFetch();
    const loader = createCoreLoader();
    const owner = loader.createScope({ name: 'owner' });
    const leaf = createBuiltinLeaf('texture', 'flaky.png') as Texture;
    const claimer = loader.createScope({ name: 'claimer' });

    loader._adopt(leaf, claimer);
    await expect(leaf.loaded).rejects.toThrow();
    expect(leaf.loadState).toBe('failed');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    succeed();
    loader._adopt(leaf, claimer); // re-adopt the SAME failed leaf

    expect(leaf.loadState).toBe('loading'); // re-armed synchronously — a valid retry request

    await expect(leaf.loaded).resolves.toBe(leaf);
    expect(leaf.loadState).toBe('ready');
    expect(leaf.width).toBe(4);
    expect(fetchMock).toHaveBeenCalledTimes(2); // exactly ONE retry fetch — no duplicate
  });

  test('re-adopting one of several failed co-handles heals ALL of them from ONE retry fetch (seamless)', async () => {
    const { fetchMock, succeed } = togglableImageFetch();
    const loader = createCoreLoader();
    const owner = loader.createScope({ name: 'owner' });

    const a = createBuiltinLeaf('texture', 'x.png') as Texture;
    const b = createBuiltinLeaf('texture', 'x.png') as Texture;

    loader._adopt(a, loader.createScope({ name: 'claimer-a' }));
    loader._adopt(b, loader.createScope({ name: 'claimer-b' }));

    await expect(a.loaded).rejects.toThrow();
    await expect(b.loaded).rejects.toThrow();
    expect(a.loadState).toBe('failed');
    expect(b.loadState).toBe('failed');
    expect(fetchMock).toHaveBeenCalledTimes(1); // the ONE shared fetch failed both

    succeed();
    loader._adopt(a, loader.createScope({ name: 'claimer-a' })); // re-adopt only `a`

    // The co-handle `b` - never touched directly - heals too.
    expect(a.loadState).toBe('loading');
    expect(b.loadState).toBe('loading');

    await expect(a.loaded).resolves.toBe(a);
    await expect(b.loaded).resolves.toBe(b);
    expect(a.loadState).toBe('ready');
    expect(b.loadState).toBe('ready');
    expect(a).not.toBe(b);
    expect(fetchMock).toHaveBeenCalledTimes(2); // exactly ONE retry fetch heals both — no duplicate
  });

  test('adopting a BRAND-NEW leaf for a key whose earlier load FAILED retries the key instead of stranding the new leaf', async () => {
    const { fetchMock, succeed } = togglableImageFetch();
    const loader = createCoreLoader();
    const owner = loader.createScope({ name: 'owner' });

    const first = createBuiltinLeaf('texture', 'scene-handoff.png') as Texture;

    loader._adopt(first, loader.createScope({ name: 'scene-a' }));
    await expect(first.loaded).rejects.toThrow();
    expect(first.loadState).toBe('failed');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // A second scene claiming the same catalog hands over a leaf that was never
    // adopted before: 'idle', never 'failed'. What failed is the KEY, and
    // nothing else will ever restart it - no fetch is in flight and
    // `_storeResource` never runs for it - so the joining leaf must drive the
    // retry off its FAILED SIBLING, not off its own prior state.
    succeed();

    const fresh = createBuiltinLeaf('texture', 'scene-handoff.png') as Texture;

    loader._adopt(fresh, loader.createScope({ name: 'scene-b' }));

    expect(fresh.loadState).toBe('loading');
    expect(fetchMock).toHaveBeenCalledTimes(2); // re-armed AND refetched — never 'loading' with nothing in flight
    expect(loader.inspect().find(r => r.aliases.includes('scene-handoff.png'))).toMatchObject({ state: 'loading', inFlight: true });

    // A THIRD brand-new leaf joining in the SAME tick must not fetch again: the
    // adopt above already re-armed every sibling, so no handle reads 'failed'.
    const alsoFresh = createBuiltinLeaf('texture', 'scene-handoff.png') as Texture;

    loader._adopt(alsoFresh, loader.createScope({ name: 'scene-c' }));
    expect(fetchMock).toHaveBeenCalledTimes(2);

    await expect(fresh.loaded).resolves.toBe(fresh);
    expect(fresh.loadState).toBe('ready');
    expect(alsoFresh.loadState).toBe('ready');
    expect(first.loadState).toBe('ready'); // the originally-failed leaf heals in place too
    expect(fetchMock).toHaveBeenCalledTimes(2); // exactly ONE retry fetch served all three
    expect(loader.inspect().find(r => r.aliases.includes('scene-handoff.png'))).toMatchObject({ state: 'ready', inFlight: false });
  });

  test('a BRAND-NEW leaf adopted onto a still-broken failed key fails honestly again instead of hanging in loading', async () => {
    const { fetchMock } = togglableImageFetch();
    const loader = createCoreLoader();
    const owner = loader.createScope({ name: 'owner' });

    const first = createBuiltinLeaf('texture', 'still-down.png') as Texture;

    loader._adopt(first, loader.createScope({ name: 'scene-a' }));
    await expect(first.loaded).rejects.toThrow();

    const fresh = createBuiltinLeaf('texture', 'still-down.png') as Texture;

    loader._adopt(fresh, loader.createScope({ name: 'scene-b' })); // source is still down

    await expect(fresh.loaded).rejects.toThrow();
    expect(fresh.loadState).toBe('failed'); // an honest re-failure, not a silent hang
    expect(first.loadState).toBe('failed');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(loader.inspect().find(r => r.aliases.includes('still-down.png'))).toMatchObject({ state: 'failed', inFlight: false });
  });

  test('re-adopting a failed seamless leaf with { priority: LoadPriority.Background } queues the retry instead of fetching immediately', async () => {
    const { fetchMock, succeed } = togglableImageFetch();
    const loader = createCoreLoader();
    const owner = loader.createScope({ name: 'owner' });
    const leaf = createBuiltinLeaf('texture', 'flaky-bg.png') as Texture;
    const claimer = loader.createScope({ name: 'claimer' });

    loader._adopt(leaf, claimer);
    await expect(leaf.loaded).rejects.toThrow();
    expect(leaf.loadState).toBe('failed');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    succeed();
    loader.setConcurrency(0); // park the queue so the divert is observable
    loader._adopt(leaf, claimer, true); // background retry

    expect(leaf.loadState).toBe('loading'); // re-armed even though the fetch hasn't started yet
    expect(isQueued(loader, 'flaky-bg.png')).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1); // NOT fetched yet — queued, not immediate

    loader.setConcurrency(6);
    await loader.awaitBackground();

    expect(leaf.loadState).toBe('ready');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  test('re-adopting an already-ready leaf is untouched — retryingFailedLeaf must not misfire on a settled success', async () => {
    const { fetchMock, succeed } = togglableImageFetch();
    const loader = createCoreLoader();
    const owner = loader.createScope({ name: 'owner' });
    const leaf = createBuiltinLeaf('texture', 'ship2.png') as Texture;
    const claimer = loader.createScope({ name: 'claimer' });

    succeed(); // this leaf's fetch succeeds on the very first attempt

    loader._adopt(leaf, claimer);
    await expect(leaf.loaded).resolves.toBe(leaf);
    expect(leaf.loadState).toBe('ready');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    loader._adopt(leaf, claimer); // re-adopt the SAME already-ready leaf

    expect(leaf.loadState).toBe('ready'); // untouched — never re-armed
    expect(fetchMock).toHaveBeenCalledTimes(1); // no duplicate fetch
  });

  test('retrying a failed leaf under a NEW claimer adds that claim without disturbing the original scope', async () => {
    const { succeed } = togglableImageFetch();
    const loader = createCoreLoader();
    const owner = loader.createScope({ name: 'owner' });
    const leaf = createBuiltinLeaf('texture', 'owned.png') as Texture;
    const original = loader.createScope({ name: 'original' });
    const retryClaimer = loader.createScope({ name: 'retry' });

    loader._adopt(leaf, original);
    await expect(leaf.loaded).rejects.toThrow();

    const key = loader['_canonicalize'](Texture, 'owned.png').key;
    const claims = (): Set<LoaderScope> | undefined => loader['_residency']['_claims'].get(key)?.scopes;

    expect(claims()?.has(original)).toBe(true);

    succeed();
    loader._adopt(leaf, retryClaimer); // a DIFFERENT scope retries the SAME failed leaf

    expect(claims()?.has(original)).toBe(true); // original claim preserved
    expect(claims()?.has(retryClaimer)).toBe(true); // new claim added, not swapped in

    await expect(leaf.loaded).resolves.toBe(leaf);

    // Releasing only the retry scope must NOT evict - the original scope still holds it.
    loader._release(key, retryClaimer);
    expect(leaf.loadState).toBe('ready');
    expect(loader['_residency']['_claims'].has(key)).toBe(true);

    // Releasing the last remaining scope evicts.
    loader._release(key, original);
    expect(loader['_residency']['_claims'].has(key)).toBe(false);
  });

  test('a second failure after a retry fails every co-handle again and the leaf stays retryable', async () => {
    const { fetchMock, succeed } = togglableImageFetch();
    const loader = createCoreLoader();
    const owner = loader.createScope({ name: 'owner' });

    const a = createBuiltinLeaf('texture', 'flip-flop.png') as Texture;
    const b = createBuiltinLeaf('texture', 'flip-flop.png') as Texture;

    loader._adopt(a, loader.createScope({ name: 'a1' }));
    loader._adopt(b, loader.createScope({ name: 'b1' }));

    await expect(a.loaded).rejects.toThrow();
    expect(a.loadState).toBe('failed');
    expect(b.loadState).toBe('failed');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Retry - but the source is STILL down.
    loader._adopt(a, loader.createScope({ name: 'a2' }));
    expect(a.loadState).toBe('loading');
    expect(b.loadState).toBe('loading');

    await expect(a.loaded).rejects.toThrow();
    expect(a.loadState).toBe('failed'); // second failure
    expect(b.loadState).toBe('failed'); // co-handle updated too, not orphaned
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // Still retryable - the source recovers on the NEXT attempt.
    succeed();
    loader._adopt(a, loader.createScope({ name: 'a3' }));

    await expect(a.loaded).resolves.toBe(a);
    expect(a.loadState).toBe('ready');
    expect(b.loadState).toBe('ready');
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  // ── value/ref (AssetRef via json) ────────────────────────────────────────

  test('re-adopting a failed value ref retries and heals the SAME ref: failed → loading → ready (foreground)', async () => {
    const { fetchMock, succeed } = togglableJsonFetch({ hp: 5 });
    const loader = createCoreLoader();
    const owner = loader.createScope({ name: 'owner' });
    const leaf = createBuiltinLeaf('json', 'flaky.json') as AssetRef<unknown>;
    const claimer = loader.createScope({ name: 'claimer' });

    loader._adopt(leaf, claimer);
    await expect(leaf.loaded).rejects.toThrow();
    expect(leaf.loadState).toBe('failed');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    succeed();
    loader._adopt(leaf, claimer); // re-adopt the SAME failed ref

    expect(leaf.loadState).toBe('loading');

    await expect(leaf.loaded).resolves.toEqual({ hp: 5 });
    expect(leaf.loadState).toBe('ready');
    expect(leaf.value).toEqual({ hp: 5 });
    expect(fetchMock).toHaveBeenCalledTimes(2); // exactly ONE retry fetch — no duplicate
  });

  test('re-adopting one of several failed co-refs heals ALL of them from ONE retry fetch (value/ref)', async () => {
    const { fetchMock, succeed } = togglableJsonFetch({ hp: 9 });
    const loader = createCoreLoader();
    const owner = loader.createScope({ name: 'owner' });

    const a = createBuiltinLeaf('json', 'cfg.json') as AssetRef<unknown>;
    const b = createBuiltinLeaf('json', 'cfg.json') as AssetRef<unknown>;

    loader._adopt(a, loader.createScope({ name: 'claimer-a' }));
    loader._adopt(b, loader.createScope({ name: 'claimer-b' }));

    await expect(a.loaded).rejects.toThrow();
    await expect(b.loaded).rejects.toThrow();
    expect(a.loadState).toBe('failed');
    expect(b.loadState).toBe('failed');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    succeed();
    loader._adopt(a, loader.createScope({ name: 'claimer-a' })); // re-adopt only `a`

    expect(a.loadState).toBe('loading');
    expect(b.loadState).toBe('loading'); // co-ref healed too

    await expect(a.loaded).resolves.toEqual({ hp: 9 });
    await expect(b.loaded).resolves.toEqual({ hp: 9 });
    expect(a.loadState).toBe('ready');
    expect(b.loadState).toBe('ready');
    expect(a).not.toBe(b);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  test('adopting a BRAND-NEW value ref for a key whose earlier load FAILED retries the key instead of stranding the new ref', async () => {
    const { fetchMock, succeed } = togglableJsonFetch({ hp: 7 });
    const loader = createCoreLoader();
    const owner = loader.createScope({ name: 'owner' });

    const first = createBuiltinLeaf('json', 'scene-handoff.json') as AssetRef<unknown>;

    loader._adopt(first, loader.createScope({ name: 'scene-a' }));
    await expect(first.loaded).rejects.toThrow();
    expect(first.loadState).toBe('failed');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Value twin of the seamless case: a second scene hands over a ref that was
    // never adopted before - 'idle', never 'failed'. What failed is the KEY, so
    // the joining ref must drive the retry off its FAILED SIBLING, not off its
    // own prior state. Nothing else would restart the key: its fetch already
    // settled into failure, so `_storeResource` never runs for it.
    succeed();

    const fresh = createBuiltinLeaf('json', 'scene-handoff.json') as AssetRef<unknown>;

    loader._adopt(fresh, loader.createScope({ name: 'scene-b' }));

    expect(fresh.loadState).toBe('loading');
    expect(fetchMock).toHaveBeenCalledTimes(2); // re-armed AND refetched — never 'loading' with nothing in flight
    expect(loader.inspect().find(r => r.aliases.includes('scene-handoff.json'))).toMatchObject({ state: 'loading', inFlight: true });

    // A THIRD brand-new ref joining in the SAME tick must not fetch again: the
    // adopt above already re-armed every sibling, so none reads 'failed'.
    const alsoFresh = createBuiltinLeaf('json', 'scene-handoff.json') as AssetRef<unknown>;

    loader._adopt(alsoFresh, loader.createScope({ name: 'scene-c' }));
    expect(fetchMock).toHaveBeenCalledTimes(2);

    await expect(fresh.loaded).resolves.toEqual({ hp: 7 });
    expect(fresh.loadState).toBe('ready');
    expect(alsoFresh.loadState).toBe('ready');
    expect(first.loadState).toBe('ready'); // the originally-failed ref heals in place too
    expect(fetchMock).toHaveBeenCalledTimes(2); // exactly ONE retry fetch served all three
    expect(loader.inspect().find(r => r.aliases.includes('scene-handoff.json'))).toMatchObject({ state: 'ready', inFlight: false });
  });

  test('a BRAND-NEW value ref adopted onto a still-broken failed key fails honestly again instead of hanging in loading', async () => {
    const { fetchMock } = togglableJsonFetch({ hp: 0 });
    const loader = createCoreLoader();
    const owner = loader.createScope({ name: 'owner' });

    const first = createBuiltinLeaf('json', 'still-down.json') as AssetRef<unknown>;

    loader._adopt(first, loader.createScope({ name: 'scene-a' }));
    await expect(first.loaded).rejects.toThrow();

    const fresh = createBuiltinLeaf('json', 'still-down.json') as AssetRef<unknown>;

    loader._adopt(fresh, loader.createScope({ name: 'scene-b' })); // source is still down

    await expect(fresh.loaded).rejects.toThrow();
    expect(fresh.loadState).toBe('failed'); // an honest re-failure, not a silent hang
    expect(first.loadState).toBe('failed');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(loader.inspect().find(r => r.aliases.includes('still-down.json'))).toMatchObject({ state: 'failed', inFlight: false });
  });

  test('re-adopting a failed value ref with { priority: LoadPriority.Background } queues the retry instead of fetching immediately', async () => {
    const { fetchMock, succeed } = togglableJsonFetch({ ready: true });
    const loader = createCoreLoader();
    const owner = loader.createScope({ name: 'owner' });
    const leaf = createBuiltinLeaf('json', 'flaky-bg.json') as AssetRef<unknown>;
    const claimer = loader.createScope({ name: 'claimer' });

    loader._adopt(leaf, claimer);
    await expect(leaf.loaded).rejects.toThrow();
    expect(leaf.loadState).toBe('failed');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    succeed();
    loader.setConcurrency(0);
    loader._adopt(leaf, claimer, true); // background retry

    expect(leaf.loadState).toBe('loading');
    expect(isQueued(loader, 'flaky-bg.json')).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1); // still queued, not fetched

    loader.setConcurrency(6);
    await loader.awaitBackground();

    expect(leaf.loadState).toBe('ready');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  test('a second failure after a retry fails every co-ref again and the ref stays retryable', async () => {
    const { fetchMock, succeed } = togglableJsonFetch({ hp: 1 });
    const loader = createCoreLoader();
    const owner = loader.createScope({ name: 'owner' });

    const a = createBuiltinLeaf('json', 'flip-flop.json') as AssetRef<unknown>;
    const b = createBuiltinLeaf('json', 'flip-flop.json') as AssetRef<unknown>;

    loader._adopt(a, loader.createScope({ name: 'a1' }));
    loader._adopt(b, loader.createScope({ name: 'b1' }));

    await expect(a.loaded).rejects.toThrow();
    expect(a.loadState).toBe('failed');
    expect(b.loadState).toBe('failed');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    loader._adopt(a, loader.createScope({ name: 'a2' })); // retry — still down
    expect(a.loadState).toBe('loading');
    expect(b.loadState).toBe('loading');

    await expect(a.loaded).rejects.toThrow();
    expect(a.loadState).toBe('failed');
    expect(b.loadState).toBe('failed');
    expect(fetchMock).toHaveBeenCalledTimes(2);

    succeed();
    loader._adopt(a, loader.createScope({ name: 'a3' }));

    await expect(a.loaded).resolves.toEqual({ hp: 1 });
    expect(a.loadState).toBe('ready');
    expect(b.loadState).toBe('ready');
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  test('re-adopting an already-ready ref is untouched — retryingFailedLeaf must not misfire on a settled success (value/ref)', async () => {
    const { fetchMock, succeed } = togglableJsonFetch({ hp: 2 });
    const loader = createCoreLoader();
    const owner = loader.createScope({ name: 'owner' });
    const leaf = createBuiltinLeaf('json', 'ready.json') as AssetRef<unknown>;
    const claimer = loader.createScope({ name: 'claimer' });

    succeed(); // this ref's fetch succeeds on the very first attempt

    loader._adopt(leaf, claimer);
    await expect(leaf.loaded).resolves.toEqual({ hp: 2 });
    expect(leaf.loadState).toBe('ready');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    loader._adopt(leaf, claimer); // re-adopt the SAME already-ready ref

    expect(leaf.loadState).toBe('ready'); // untouched — never re-armed
    expect(leaf.value).toEqual({ hp: 2 }); // value still intact, not cleared
    expect(fetchMock).toHaveBeenCalledTimes(1); // no duplicate fetch
  });

  test('retrying a failed ref under a NEW claimer adds that claim without disturbing the original scope (value/ref)', async () => {
    const { succeed } = togglableJsonFetch({ hp: 3 });
    const loader = createCoreLoader();
    const owner = loader.createScope({ name: 'owner' });
    const leaf = createBuiltinLeaf('json', 'owned.json') as AssetRef<unknown>;
    const original = loader.createScope({ name: 'original' });
    const retryClaimer = loader.createScope({ name: 'retry' });

    loader._adopt(leaf, original);
    await expect(leaf.loaded).rejects.toThrow();

    const key = loader['_canonicalize'](JsonAsset, 'owned.json').key;
    const claims = (): Set<LoaderScope> | undefined => loader['_residency']['_claims'].get(key)?.scopes;

    expect(claims()?.has(original)).toBe(true);

    succeed();
    loader._adopt(leaf, retryClaimer); // a DIFFERENT scope retries the SAME failed ref

    expect(claims()?.has(original)).toBe(true); // original claim preserved
    expect(claims()?.has(retryClaimer)).toBe(true); // new claim added, not swapped in

    await expect(leaf.loaded).resolves.toEqual({ hp: 3 });

    // Releasing only the retry scope must NOT evict - the original scope still holds it.
    loader._release(key, retryClaimer);
    expect(leaf.loadState).toBe('ready');
    expect(loader['_residency']['_claims'].has(key)).toBe(true);

    // Releasing the last remaining scope evicts.
    loader._release(key, original);
    expect(loader['_residency']['_claims'].has(key)).toBe(false);
  });

  // Minor #2 (review follow-up): the generic re-arm at the top of `_adopt` only
  // re-enters 'loading' on the shared `_loadState` - it does not clear a value
  // ref's OWN `_value`/`_hasValue` (only `AssetRef._begin()` does). `_fail()`
  // never clears them either, so a ref that was 'ready' before a LATER failure
  // (`_onTrackedFailure` fails every ref of a key regardless of its prior state)
  // must have its stale internal value actually cleared on retry - not merely
  // hidden behind the `state !== 'ready'` guard on `.value`.
  test('a ref that was ready, then failed, has its stale value actually cleared on retry (not just gated by state)', async () => {
    const { fetchMock, succeed } = togglableJsonFetch({ hp: 42 });
    const loader = createCoreLoader();
    const owner = loader.createScope({ name: 'owner' });
    const leaf = createBuiltinLeaf('json', 'stale.json') as AssetRef<unknown>;
    const claimer = loader.createScope({ name: 'claimer' });

    succeed();
    loader._adopt(leaf, claimer);
    await expect(leaf.loaded).resolves.toEqual({ hp: 42 });
    expect(leaf.value).toEqual({ hp: 42 });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // A LATER failure on this already-'ready' ref (mirrors `_onTrackedFailure`,
    // which fails every ref of a key regardless of its current state), paired
    // with invalidating the stored value directly - value-ref eviction has no
    // public path yet ("an accepted gap", per AssetResidency._evictKey's own
    // comment), so this reaches into internals to set up the precondition
    // rather than exercising a real eviction API that does not exist.
    leaf._fail(new Error('later failure'));
    (loader as unknown as { _residency: { _resources: Map<string, unknown> } })._residency._resources.delete(
      loader['_canonicalize'](JsonAsset, 'stale.json').key,
    );

    expect(leaf.loadState).toBe('failed');
    expect(() => leaf.value).toThrow("'failed'"); // gated by state, as expected

    // `_fail()` alone does NOT clear the stale value - confirms the precondition
    // this test is guarding against actually holds before the retry runs.
    const internalsBeforeRetry = leaf as unknown as { _value: unknown; _hasValue: boolean };

    expect(internalsBeforeRetry._hasValue).toBe(true);
    expect(internalsBeforeRetry._value).toEqual({ hp: 42 });

    loader._adopt(leaf, claimer); // retry

    expect(leaf.loadState).toBe('loading');
    expect(() => leaf.value).toThrow("'loading'"); // still gated by state either way…

    // ...but the INTERNAL value must actually be cleared too, not merely hidden
    // behind the state guard: re-arming through the generic `LoadState.begin()`
    // alone (bypassing `AssetRef._begin()`) would leave the stale `{hp:42}`
    // sitting in `_value`/`_hasValue` behind that gate.
    const internals = leaf as unknown as { _value: unknown; _hasValue: boolean };

    expect(internals._hasValue).toBe(false);
    expect(internals._value).toBeUndefined();

    await expect(leaf.loaded).resolves.toEqual({ hp: 42 });
    expect(leaf.value).toEqual({ hp: 42 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe('Loader.get / load — Assets catalog adoption (end-to-end)', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(async () => ({ width: 4, height: 4 })),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    global.fetch = originalFetch;
  });

  test('get(catalog) adopts every leaf, returns the SAME leaf objects, and they heal after fetch', async () => {
    mockFetchImage();
    const loader = createCoreLoader();
    const owner = loader.createScope({ name: 'owner' });
    const catalog = new Assets({
      ship: { type: 'texture', source: 'ship.png' },
      logo: { type: 'texture', source: 'logo.png' },
    });

    const got = owner.get(catalog);

    // Per-catalog identity: the returned map holds the catalog's own leaves.
    expect(got.ship).toBe(catalog.ship);
    expect(got.logo).toBe(catalog.logo);
    expect(catalog.ship.loadState).toBe('loading');

    await Promise.all([catalog.ship.loaded, catalog.logo.loaded]);

    expect(catalog.ship.loadState).toBe('ready');
    expect(catalog.ship.width).toBe(4);
    // The loader's own get() for the same source resolves to the adopted leaf.
    expect(owner.get('ship.png')).toBe(catalog.ship);
  });

  test('load(catalog) resolves to a map of loaded values, forwards onProgress, and heals the SAME leaves as get', async () => {
    mockFetchImage();
    const loader = createCoreLoader();
    const owner = loader.createScope({ name: 'owner' });
    const catalog = new Assets({
      ship: { type: 'texture', source: 'ship.png' },
      logo: { type: 'texture', source: 'logo.png' },
    });

    const progress: number[] = [];
    const queue = owner.load(catalog);
    queue.onProgress.add(p => progress.push(p.loaded));

    const result = await queue;

    // A resource leaf's `.loaded` resolves to the handle itself → the resolved
    // map holds the catalog's own leaves, which have healed in place.
    expect(result.ship).toBe(catalog.ship);
    expect(result.logo).toBe(catalog.logo);
    expect(catalog.ship.loadState).toBe('ready');
    expect(progress.at(-1)).toBe(2);
  });

  test('load(catalog) resolves a value leaf to its raw parsed value while healing its ref in place', async () => {
    mockFetchJson({ hp: 7 });
    const loader = createCoreLoader();
    const owner = loader.createScope({ name: 'owner' });
    const catalog = new Assets({ config: { type: 'json', source: 'cfg.json' } });

    const result = await owner.load(catalog);

    expect(result.config).toEqual({ hp: 7 }); // raw value in the resolved map
    expect(catalog.config.value).toEqual({ hp: 7 }); // the ref healed in place
  });

  // M1: `load(leaf)` had a single generic overload (`<T extends object>(leaf: T):
  // LoadingQueue<T>`) that types a value leaf's result as the AssetRef itself,
  // while at runtime `AssetRef.loaded` resolves to the raw parsed value (see the
  // `_createAdoptedQueue` "value leaf" case above `LoadingQueue<T>` is right for a
  // resource leaf, but wrong for `AssetRef<T>`). A discriminating `load<T>(leaf:
  // AssetRef<T>): LoadingQueue<T>` overload must be declared first so it wins.
  test('type-level: load(AssetRef leaf) resolves LoadingQueue<T>, not LoadingQueue<AssetRef<T>>', () => {
    const loader = createCoreLoader();
    const owner = loader.createScope({ name: 'owner' });
    const catalog = new Assets({ config: { type: 'json', source: 'cfg.json' } });
    const textureCatalog = new Assets({ ship: { type: 'texture', source: 'ship.png' } });

    // Each assertion is wrapped in an uncalled arrow so only the overload
    // resolution is checked - invoking `load()` for real here would fire an
    // unmocked fetch.
    //
    // catalog.config: AssetRef<unknown> - load() must resolve to the raw value
    // type (`unknown`), never to `LoadingQueue<AssetRef<unknown>>`.
    expectTypeOf(() => owner.load(catalog.config)).returns.toEqualTypeOf<LoadingQueue<unknown>>();

    // A resource leaf (Texture) is unaffected: it still resolves to itself.
    expectTypeOf(() => owner.load(textureCatalog.ship)).returns.toEqualTypeOf<LoadingQueue<Texture>>();
  });

  test('two catalogs with the same source get DISTINCT leaf objects that both heal from ONE fetch (source-keyed dedup)', async () => {
    mockFetchImage();
    const loader = createCoreLoader();
    const owner = loader.createScope({ name: 'owner' });
    const a = new Assets({ ship: { type: 'texture', source: 'ship.png' } });
    const b = new Assets({ ship: { type: 'texture', source: 'ship.png' } });

    expect(a.ship).not.toBe(b.ship); // per-catalog identity

    owner.get(a);
    await a.ship.loaded;
    expect(a.ship.loadState).toBe('ready');

    // Adopting b's leaf fills it in place from the already-stored payload.
    owner.get(b);
    await b.ship.loaded;

    expect(b.ship.loadState).toBe('ready');
    expect(b.ship.width).toBe(4);
    expect(b.ship).not.toBe(a.ship); // still distinct objects
    expect(global.fetch).toHaveBeenCalledTimes(1); // one network fetch for the shared source
  });

  // A single catalog with two fields pointing at the same source produces two
  // DIFFERENT leaves for the same key. The first leaf registers and starts the fetch; the second distinct leaf is added to the key's
  // in-flight handle set, so ONE decode heals BOTH leaves in place - no hang,
  // no warn (same sampler).
  test('duplicate source within one catalog: both leaves heal from ONE fetch (no hang, no warn)', async () => {
    mockFetchImage();
    const loader = createCoreLoader();
    const owner = loader.createScope({ name: 'owner' });
    const warnSpy = vi.spyOn(logger, 'warn');
    const catalog = new Assets({
      a: { type: 'texture', source: 'x.png' },
      b: { type: 'texture', source: 'x.png' },
    });

    owner.get(catalog);

    await Promise.all([catalog.a.loaded, catalog.b.loaded]);

    expect(catalog.a.loadState).toBe('ready');
    expect(catalog.b.loadState).toBe('ready');
    expect(catalog.a).not.toBe(catalog.b);
    expect(catalog.a.width).toBe(4);
    expect(catalog.b.width).toBe(4);
    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(warnSpy).not.toHaveBeenCalled();

    warnSpy.mockRestore();
  });

  // The runtime contract the loader's single-leaf TYPE overloads mirror: a leaf
  // is exactly an object carrying the `_assetMeta` stamp. A catalog property is
  // stamped (it comes from `createLeaf`); a bare-path `get(path)` handle is NOT
  // - that branch resolves through the source-keyed dedup instead. This is why
  // `LeafForPath` (the `get(path)` result) stays unbranded while the catalog
  // twin is branded: branding both would let `load(owner.get('x.png'))`
  // compile into the record fallback.
  test('catalog leaves carry the meta stamp; a bare-path get() handle does not', async () => {
    mockFetchImage();
    const loader = createCoreLoader();
    const owner = loader.createScope({ name: 'owner' });
    const catalog = new Assets({ ship: 'ship.png' });

    const catalogLeaf = owner.get(catalog).ship;
    const barePathHandle = owner.get('other.png');

    expect(_readMeta(catalogLeaf)).toEqual({ kind: 'texture', src: 'ship.png', opts: undefined });
    expect(_readMeta(barePathHandle)).toBeUndefined();

    await Promise.all([catalog.ship.loaded, (barePathHandle as Texture).loaded]);
  });
});
