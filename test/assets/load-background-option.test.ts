import { AssetResidency } from '#assets/AssetResidency';
import { Assets } from '#assets/Assets';
import { coreAssetTypes } from '#assets/coreAssetTypes';
import { Loader, LoadPriority } from '#assets/Loader';
import { materializeAssetTypes } from '#core/extensions/materialize';
import { Texture } from '#rendering/texture/Texture';

/** Loader with all core asset bindings (mirrors createCoreLoader in the sibling adopt/background specs). */
const createCoreLoader = (): Loader => {
  const loader = new Loader();
  const owner = loader.createScope({ name: 'owner' });
  materializeAssetTypes(loader, coreAssetTypes);

  return loader;
};

const originalFetch = global.fetch;

const mockFetchImage = (): ReturnType<typeof vi.fn> => {
  const fetchMock = vi.fn(
    async (): Promise<Response> =>
      ({ ok: true, status: 200, statusText: 'OK', arrayBuffer: async () => new ArrayBuffer(8) }) as unknown as Response,
  );

  global.fetch = fetchMock as typeof fetch;

  return fetchMock;
};

const mockFetchJson = (payload: unknown): ReturnType<typeof vi.fn> => {
  const fetchMock = vi.fn(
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

  global.fetch = fetchMock as typeof fetch;

  return fetchMock;
};

/** Alias-keyed queue probe - avoids coupling the assertions to token identity. */
const isQueued = (loader: Loader, alias: string): boolean =>
  [
    ...(
      loader as unknown as { _residency: { _backgroundQueue: Map<string, { asset: { source: string } }> } }
    )._residency._backgroundQueue.values(),
  ].some(e => e.asset.source === alias);

describe('load(target, { priority: LoadPriority.Background })', () => {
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

  test('an open participation pins its own generated leaf only until settlement or cancellation', async () => {
    mockFetchImage();
    const loader = createCoreLoader();
    const owner = loader.createScope();
    const spy = vi.spyOn(AssetResidency.prototype, '_participate');

    try {
      loader.setConcurrency(0);
      const first = owner.load('weak.png', { priority: LoadPriority.Background });
      const second = owner.load('weak.png', { priority: LoadPriority.Background });
      const [a, b] = spy.mock.results.map(result => result.value);

      expect(a.pendingHandle).toBeInstanceOf(Texture);
      expect(b.pendingHandle).toBeInstanceOf(Texture);
      expect(a.pendingHandle).not.toBe(b.pendingHandle);
      second.cancel();
      await expect(Promise.resolve(second)).rejects.toMatchObject({ name: 'AbortError' });
      expect(b.pendingHandle).toBeUndefined();
      expect(a.pendingHandle).toBeInstanceOf(Texture);
      loader.setConcurrency(1);
      await loader.awaitBackground();
      expect((await first).width).toBe(4);
      expect(a.pendingHandle).toBeUndefined();
    } finally {
      spy.mockRestore();
      loader.destroy();
    }
  });

  test('a failed or cancelled background participation releases its pin without affecting another key', async () => {
    mockFetchImage();
    const fetch = vi.mocked(global.fetch).mockResolvedValueOnce(new Response(null, { status: 404 }));
    const loader = createCoreLoader().setConcurrency(0);
    const owner = loader.createScope();
    const spy = vi.spyOn(AssetResidency.prototype, '_participate');

    try {
      const options = { priority: LoadPriority.Background };
      const failed = owner.load('failed.png', options);
      const first = owner.load('cancel.png', options);
      const second = owner.load('cancel.png', options);
      const unrelated = owner.load('unrelated.png', options);
      const [a, b, c, d] = spy.mock.results.map(result => result.value);
      expect(a.pendingHandle).toBeInstanceOf(Texture);
      expect(b.pendingHandle).toBeInstanceOf(Texture);
      expect(c.pendingHandle).toBeInstanceOf(Texture);
      expect(d.pendingHandle).toBeInstanceOf(Texture);

      first.cancel();
      await expect(first).rejects.toMatchObject({ name: 'AbortError' });
      expect(b.pendingHandle).toBeUndefined();
      expect(c.pendingHandle).toBeInstanceOf(Texture);
      expect(isQueued(loader, 'cancel.png')).toBe(true);
      second.cancel();
      await expect(second).rejects.toMatchObject({ name: 'AbortError' });
      expect(c.pendingHandle).toBeUndefined();
      expect(isQueued(loader, 'cancel.png')).toBe(false);
      expect(loader.inspect().some(row => row.locator.endsWith('cancel.png'))).toBe(false);
      expect(d.pendingHandle).toBeInstanceOf(Texture);

      loader.setConcurrency(1);
      const drained = loader.awaitBackground();
      await expect(failed).rejects.toThrow();
      expect(a.pendingHandle).toBeUndefined();
      await expect(unrelated).resolves.toMatchObject({ width: 4 });
      expect(d.pendingHandle).toBeUndefined();
      expect(fetch).toHaveBeenCalledTimes(2);
      await drained;
      owner.destroy();
      expect(loader.inspect()).toHaveLength(0);
    } finally {
      spy.mockRestore();
      loader.destroy();
    }
  });

  test('claims + queues each catalog leaf instead of fetching immediately, then heals in place on drain', async () => {
    const fetchMock = mockFetchImage();
    const loader = createCoreLoader();
    const owner = loader.createScope({ name: 'owner' });

    loader.setConcurrency(0); // park the queue so the divert is observable

    const catalog = new Assets({ ship: { type: 'texture', source: 'ship.png' } });
    owner.load(catalog, { priority: LoadPriority.Background });

    // Adopted (registered + claimed) but NOT fetched - the leaf sits in the background queue.
    expect(catalog.ship.loadState).toBe('loading');
    expect(isQueued(loader, 'ship.png')).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();

    loader.setConcurrency(6);
    await loader.awaitBackground();

    expect(catalog.ship.loadState).toBe('ready');
    expect(catalog.ship.width).toBe(4);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    // The loader's own get() for the same source resolves to the adopted, healed leaf.
    expect(owner.get('ship.png')).toBe(catalog.ship);
  });

  test('get() on a background-queued source boosts it past the parked queue and heals the SAME leaf', async () => {
    const fetchMock = mockFetchImage();
    const loader = createCoreLoader();
    const owner = loader.createScope({ name: 'owner' });

    loader.setConcurrency(0); // keep the queue parked so boost is observable

    const catalog = new Assets({
      ship: { type: 'texture', source: 'ship.png' },
      logo: { type: 'texture', source: 'logo.png' },
    });
    owner.load(catalog, { priority: LoadPriority.Background });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(isQueued(loader, 'ship.png')).toBe(true);

    const ship = owner.get('ship.png'); // boosts ship past the parked queue

    await expect(ship.loaded).resolves.toBe(ship);
    expect(ship).toBe(catalog.ship); // the adopted handle healed, not a new instance
    expect(ship.loadState).toBe('ready');
    expect(fetchMock).toHaveBeenCalledTimes(1); // only the boosted source fetched so far
    expect(isQueued(loader, 'ship.png')).toBe(false); // dequeued by the boost
    expect(isQueued(loader, 'logo.png')).toBe(true); // logo stays parked
  });

  test('foreground load(catalog) (no option) still fetches immediately — unchanged', async () => {
    const fetchMock = mockFetchImage();
    const loader = createCoreLoader();
    const owner = loader.createScope({ name: 'owner' });

    loader.setConcurrency(0); // background parked, but the foreground path ignores concurrency

    const catalog = new Assets({ ship: { type: 'texture', source: 'ship.png' } });
    owner.load(catalog);

    expect(isQueued(loader, 'ship.png')).toBe(false);

    await catalog.ship.loaded; // resolves despite concurrency 0 → it never touched the queue
    expect(catalog.ship.loadState).toBe('ready');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test('onProgress reports across a background catalog load', async () => {
    mockFetchImage();
    const loader = createCoreLoader();
    const owner = loader.createScope({ name: 'owner' });
    const ticks: Array<[number, number]> = [];

    loader.onProgress.add((loaded, total) => ticks.push([loaded, total]));
    owner.load(Assets.from({ ship: 'ship.png', logo: 'logo.png' }), { priority: LoadPriority.Background });
    await loader.awaitBackground();

    expect(ticks.at(-1)).toEqual([2, 2]);
  });

  test('a value leaf (json) in a background catalog also defers then fills in place', async () => {
    const fetchMock = mockFetchJson({ hp: 9 });
    const loader = createCoreLoader();
    const owner = loader.createScope({ name: 'owner' });

    loader.setConcurrency(0);

    const catalog = new Assets({ config: { type: 'json', source: 'cfg.json' } });
    owner.load(catalog, { priority: LoadPriority.Background });

    expect(catalog.config.loadState).toBe('loading');
    expect(isQueued(loader, 'cfg.json')).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();

    loader.setConcurrency(6);
    await loader.awaitBackground();

    expect(catalog.config.loadState).toBe('ready');
    expect(catalog.config.value).toEqual({ hp: 9 });
  });

  test.each(['one', 'type', 'all'] as const)('hard unload %s removes queued work before it can start', async mode => {
    const fetchMock = mockFetchImage();
    const loader = createCoreLoader();
    const owner = loader.createScope({ name: 'owner' });
    loader.setConcurrency(0);
    const catalog = new Assets({ ship: { type: 'texture', source: 'ship.png' } });
    owner.load(catalog, { priority: LoadPriority.Background });
    const waiting = loader.awaitBackground();
    const internal = loader as unknown as {
      _residency: { _unloadOne(asset: unknown): void; unloadAll(type?: typeof Texture): void };
      _canonicalize(type: typeof Texture, source: string): unknown;
    };

    if (mode === 'one') {
      internal._residency._unloadOne(internal._canonicalize(Texture, 'ship.png'));
    } else {
      internal._residency.unloadAll(mode === 'type' ? Texture : undefined);
    }

    expect(isQueued(loader, 'ship.png')).toBe(false);
    await waiting;
    loader.setConcurrency(6);
    await loader.awaitBackground();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('typed hard unload leaves other queued types intact', async () => {
    mockFetchImage();
    const loader = createCoreLoader();
    const owner = loader.createScope({ name: 'owner' });
    loader.setConcurrency(0);
    const catalog = new Assets({ ship: { type: 'texture', source: 'ship.png' }, config: { type: 'json', source: 'config.json' } });
    owner.load(catalog, { priority: LoadPriority.Background });
    (loader as unknown as { _residency: { unloadAll(type: typeof Texture): void } })._residency.unloadAll(Texture);

    expect(isQueued(loader, 'ship.png')).toBe(false);
    expect(isQueued(loader, 'config.json')).toBe(true);
    owner.release(catalog.config);
    await loader.awaitBackground();
  });

  test('an abandoned background value queue still rejects for a later awaiter', async () => {
    const fetch = mockFetchImage();
    const loader = createCoreLoader().setConcurrency(0);
    const owner = loader.createScope();
    const queue = owner.load('config.json', { priority: LoadPriority.Background });

    try {
      owner.release('config.json');
      await loader.awaitBackground();
      await new Promise(resolve => setTimeout(resolve, 0));

      await expect(queue).rejects.toMatchObject({ name: 'AbortError' });
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      loader.destroy();
    }
  });

  test('releasing a background-queued catalog at refcount 0 drops the entry from the queue', async () => {
    mockFetchImage();
    const loader = createCoreLoader();
    const owner = loader.createScope({ name: 'owner' });

    loader.setConcurrency(0);

    const catalog = new Assets({ ship: { type: 'texture', source: 'ship.png' } });
    owner.load(catalog, { priority: LoadPriority.Background });

    expect(isQueued(loader, 'ship.png')).toBe(true);

    owner.release(catalog.ship); // last (root) claim released → refcount 0 → drop

    expect(isQueued(loader, 'ship.png')).toBe(false);
  });
});
