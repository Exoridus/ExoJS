import { webcrypto } from 'node:crypto';

import { encodeAssetPack } from '@codexo/exojs-build/asset-pack';

import { AssetRef } from '#assets/AssetRef';
import type { AssetResidency } from '#assets/AssetResidency';
import { coreAssetTypes } from '#assets/coreAssetTypes';
import { AssetPack } from '#assets/exopack/AssetPack';
import { Loader } from '#assets/Loader';
import { jsonType } from '#assets/types/data';
import { textureType } from '#assets/types/image';
import { materializeAssetTypes } from '#core/extensions/materialize';

import { testAssetType } from './test-asset-type';

const createCoreLoader = (): Loader => {
  const loader = new Loader();
  materializeAssetTypes(loader, coreAssetTypes);

  return loader;
};

const originalFetch = global.fetch;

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

const refEntries = (loader: Loader): Map<string, unknown> =>
  (loader as unknown as { _residency: { _refs: Map<string, unknown> } })._residency._refs;

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(settle => {
    resolve = settle;
  });

  return { promise, resolve };
};

const delayFetch = () => {
  const response = deferred<Response>();
  const started = deferred<void>();
  const fetch = vi.fn(() => {
    started.resolve();

    return response.promise;
  });
  global.fetch = fetch;

  return {
    fetch,
    started: started.promise,
    succeed: (payload: unknown) => response.resolve(Response.json(payload)),
    fail: () => response.resolve(new Response(null, { status: 404 })),
  };
};

const observe = <T>(promise: Promise<T>) => {
  const settled = vi.fn<(result: PromiseSettledResult<T>) => void>();
  void promise.then(
    value => settled({ status: 'fulfilled', value }),
    reason => settled({ status: 'rejected', reason }),
  );

  return settled;
};

/** Real major GC plus macrotask hops so reclaimed WeakRefs and finalizers settle (`--expose-gc` comes from the vitest project). */
const forceGc = async (): Promise<void> => {
  const gc = (globalThis as { gc?: () => void }).gc;

  if (!gc) {
    throw new Error('globalThis.gc is unavailable - the test project must pass --expose-gc to the fork pool');
  }

  for (let i = 0; i < 10; i++) {
    gc();
    await new Promise(resolve => setTimeout(resolve, 0));
  }
};

/** Subscribe a listener whose closure is the only owner of a scene-like object. */
const subscribeSceneListener = <T>(ref: AssetRef<T>): WeakRef<object> => {
  const scene = { name: 'gameplay' };

  ref.onChanged.add(() => void scene);

  return new WeakRef(scene);
};

describe('value-asset ref retention', () => {
  afterEach(() => {
    global.fetch = originalFetch;
  });

  test('settles a retained promise without the caller keeping the shared ref', async () => {
    const request = delayFetch();
    const loader = createCoreLoader();
    const second = loader.createScope();
    const pending = loader.get('cfg.json').loaded;
    expect((second.get('cfg.json') as AssetRef<unknown>).loaded).toBe(pending);

    try {
      await request.started;
      await forceGc();
      request.succeed({ hp: 3 });
      await vi.waitFor(() => {
        expect(loader.peek('cfg.json')).toEqual({ hp: 3 });
      });
      const result = observe(pending);
      await vi.waitFor(() => expect(result).toHaveBeenCalledExactlyOnceWith({ status: 'fulfilled', value: { hp: 3 } }));
      expect(request.fetch).toHaveBeenCalledTimes(1);
    } finally {
      loader.destroy();
    }
  });

  test('resumes a direct async await when nobody retains the inner promise', async () => {
    const request = delayFetch();
    const loader = createCoreLoader();
    const awaitValue = async () => await loader.get('cfg.json').loaded;
    const result = observe(awaitValue());

    try {
      await request.started;
      await forceGc();
      request.succeed({ hp: 3 });
      await vi.waitFor(() => expect(result).toHaveBeenCalledExactlyOnceWith({ status: 'fulfilled', value: { hp: 3 } }));
    } finally {
      loader.destroy();
    }
  });

  test('rejects a promise-only consumer after GC and settles a fresh retry', async () => {
    const request = delayFetch();
    const loader = createCoreLoader();
    const first = observe(loader.get('cfg.json').loaded);

    try {
      await request.started;
      await forceGc();
      request.fail();
      await vi.waitFor(() => expect(first).toHaveBeenCalledExactlyOnceWith({ status: 'rejected', reason: expect.any(Error) }));

      const retry = delayFetch();
      const second = observe(loader.get('cfg.json').loaded);
      await retry.started;
      await forceGc();
      retry.succeed({ hp: 5 });
      await vi.waitFor(() => expect(second).toHaveBeenCalledExactlyOnceWith({ status: 'fulfilled', value: { hp: 5 } }));
    } finally {
      loader.destroy();
    }
  });

  test('retries a failed parser against its resident source', async () => {
    const request = delayFetch();
    const loader = createCoreLoader();
    const parse = vi
      .fn(() => 'parsed')
      .mockImplementationOnce(() => {
        throw new Error('parser failed');
      });
    const ref = loader.get({ type: 'json', source: 'cfg.json', parse });
    const first = ref.loaded;

    try {
      await request.started;
      request.succeed({ hp: 3 });
      await expect(first).rejects.toThrow('parser failed');
      expect(loader.get('cfg.json')).toBe(ref);
      expect(ref.state).toBe('ready');
      await expect(ref.loaded).resolves.toBe('parsed');
      expect(request.fetch).toHaveBeenCalledTimes(1);
    } finally {
      loader.destroy();
    }
  });

  test('settles a late co-ref when retry is waiting for an aborted fetch to finish', async () => {
    const request = delayFetch();
    const loader = createCoreLoader();
    const scope = loader.createScope();
    const first = observe((scope.get('cfg.json') as AssetRef<unknown>).loaded);

    try {
      await request.started;
      scope.release('cfg.json');

      const retry = delayFetch();
      const second = observe((scope.get('cfg.json') as AssetRef<unknown>).loaded);
      const late = observe(scope.get({ type: 'json', source: 'cfg.json', parse: () => 'late' }).loaded);
      await forceGc();
      expect(first).toHaveBeenCalledExactlyOnceWith({ status: 'rejected', reason: expect.objectContaining({ name: 'AbortError' }) });
      expect(retry.fetch).not.toHaveBeenCalled();

      request.succeed({ hp: 0 });
      await retry.started;
      retry.succeed({ hp: 5 });
      await vi.waitFor(() => {
        expect(second).toHaveBeenCalledExactlyOnceWith({ status: 'fulfilled', value: { hp: 5 } });
        expect(late).toHaveBeenCalledExactlyOnceWith({ status: 'fulfilled', value: 'late' });
      });
      expect(retry.fetch).toHaveBeenCalledTimes(1);
    } finally {
      request.succeed(null);
      loader.destroy();
    }
  });

  test.each(['release', 'scope', 'loader'] as const)('rejects after GC when cancelled by %s', async cancellation => {
    const request = delayFetch();
    const loader = createCoreLoader();
    const scope = loader.createScope();

    const observeRef = () => {
      const ref = scope.get('cfg.json') as AssetRef<unknown>;

      return { result: observe(ref.loaded), handle: new WeakRef(ref), listener: subscribeSceneListener(ref) };
    };

    const { result, handle, listener } = observeRef();

    try {
      await request.started;
      await forceGc();

      if (cancellation === 'release') {
        scope.release('cfg.json');
      } else if (cancellation === 'scope') {
        scope.destroy();
      } else {
        loader.destroy();
      }

      // The mock ignores abort and stays pending until the test releases it.
      await vi.waitFor(() =>
        expect(result).toHaveBeenCalledExactlyOnceWith({ status: 'rejected', reason: expect.objectContaining({ name: 'AbortError' }) }),
      );
      await forceGc();
      expect(handle.deref()).toBeUndefined();
      expect(listener.deref()).toBeUndefined();
    } finally {
      request.succeed(null);
      loader.destroy();
    }
  });

  test('rejects a value ref when a seamless handle shares its failed acquisition', async () => {
    const request = delayFetch();
    const loader = createCoreLoader();

    const adopt = () => {
      const ref = new AssetRef(textureType, 'hero.png');
      loader._adopt(ref, loader.createScope());

      return observe(ref.loaded);
    };

    const result = adopt();
    const texture = loader.get('hero.png');

    try {
      await request.started;
      await forceGc();
      request.fail();
      await vi.waitFor(() => expect(result).toHaveBeenCalledExactlyOnceWith({ status: 'rejected', reason: expect.any(Error) }));
      expect(texture.loadState).toBe('failed');
      expect(request.fetch).toHaveBeenCalledTimes(1);
    } finally {
      loader.destroy();
    }
  });

  test('rejects a pre-observed idle ref if a shared acquisition is unloaded', async () => {
    const request = delayFetch();
    const loader = createCoreLoader();

    const reserve = () => {
      const ref = new AssetRef(jsonType, 'cfg.json');
      loader._reserveReferenceLeaves(new Map([['cfg', ref]]));

      return observe(ref.loaded);
    };

    const result = reserve();
    const fetch = observe(Promise.resolve(loader.load('cfg.json')));

    try {
      await request.started;
      await forceGc();
      (loader as unknown as { _residency: AssetResidency })._residency.unloadAll();
      request.succeed({ hp: 3 });
      await vi.waitFor(() => expect(result).toHaveBeenCalledExactlyOnceWith({ status: 'rejected', reason: expect.any(Error) }));
      expect(fetch).toHaveBeenCalledOnce();
      expect(loader.peek('cfg.json')).toBeUndefined();
    } finally {
      loader.destroy();
    }
  });

  test('rejects an observed background ref when release removes its queued fetch', async () => {
    const request = delayFetch();
    const loader = createCoreLoader().setConcurrency(0);
    const scope = loader.createScope();

    const enqueue = () => {
      const ref = new AssetRef(jsonType, 'cfg.json');
      loader._adopt(ref, scope, true);

      return observe(ref.loaded);
    };

    const result = enqueue();

    try {
      await forceGc();
      scope.destroy();
      await vi.waitFor(() =>
        expect(result).toHaveBeenCalledExactlyOnceWith({ status: 'rejected', reason: expect.objectContaining({ name: 'AbortError' }) }),
      );
      expect(request.fetch).not.toHaveBeenCalled();
    } finally {
      loader.destroy();
    }
  });

  test.each([false, true])('releases a dropped ref during mounted decoding (reacquired: %s)', async reacquire => {
    const entered = deferred<void>();
    const unpack = deferred<void>();
    vi.stubGlobal('crypto', webcrypto);
    const bytes = await encodeAssetPack([{ key: 'level.txt', type: 'text', bytes: new TextEncoder().encode('from pack') }]);
    const fetch = vi.fn(async () => new Response(bytes));
    global.fetch = fetch;
    const loader = new Loader();
    loader._installAssetTypes([
      testAssetType({
        id: 'text',
        extensions: ['txt'],
        create: async source => {
          entered.resolve();
          await unpack.promise;

          return source;
        },
      }),
    ]);
    const scope = loader.createScope();
    const pack = new AssetPack(bytes);
    await loader.mount(pack);
    const loading = Promise.allSettled([scope.load('level.txt')]);

    try {
      await entered.promise;

      const observed = () => {
        const ref = scope.get('level.txt');

        return { result: observe(ref.loaded), handle: new WeakRef(ref), listener: subscribeSceneListener(ref) };
      };

      const { result, handle, listener } = observed();
      scope.destroy();

      await vi.waitFor(() =>
        expect(result).toHaveBeenCalledExactlyOnceWith({ status: 'rejected', reason: expect.objectContaining({ name: 'AbortError' }) }),
      );

      const reclaim = () => {
        const ref = loader.get('level.txt');
        expect(ref).toBe(handle.deref());

        return observe(ref.loaded);
      };

      const replacement = reacquire ? reclaim() : undefined;
      await forceGc();

      if (!reacquire) {
        expect(handle.deref()).toBeUndefined();
        expect(listener.deref()).toBeUndefined();
      }

      unpack.resolve();
      expect(await loading).toEqual([{ status: 'rejected', reason: expect.objectContaining({ name: 'AbortError' }) }]);

      if (replacement !== undefined) {
        await vi.waitFor(() => expect(replacement).toHaveBeenCalledExactlyOnceWith({ status: 'fulfilled', value: 'from pack' }));
        await forceGc();
        expect(handle.deref()).toBeUndefined();
        expect(listener.deref()).toBeUndefined();
      }

      expect(loader.peek('level.txt')).toBe(reacquire ? 'from pack' : undefined);
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      unpack.resolve();
      await loading;
      loader.destroy();
      await pack.close();
      vi.unstubAllGlobals();
    }
  });

  test('keeps distinct observed parsers on one fetch while a released unobserved ref and its listener collect', async () => {
    const request = delayFetch();
    const loader = createCoreLoader();
    const scope = loader.createScope();

    const unobserved = () => {
      const ref = scope.get({ type: 'json', source: 'cfg.json' }) as AssetRef<unknown>;

      return { ref: new WeakRef(ref), listener: subscribeSceneListener(ref) };
    };

    const dropped = unobserved();
    const parsed = observe(loader.get({ type: 'json', source: 'cfg.json', parse: () => 'parsed' }).loaded);
    const failed = observe(
      loader.get({
        type: 'json',
        source: 'cfg.json',
        parse: () => {
          throw new Error('invalid config');
        },
      }).loaded,
    );

    try {
      await request.started;
      scope.destroy();
      await forceGc();
      expect(dropped.ref.deref()).toBeUndefined();
      expect(dropped.listener.deref()).toBeUndefined();
      request.succeed({ hp: 3 });
      await vi.waitFor(() => {
        expect(parsed).toHaveBeenCalledExactlyOnceWith({ status: 'fulfilled', value: 'parsed' });
        expect(failed).toHaveBeenCalledExactlyOnceWith({ status: 'rejected', reason: new Error('invalid config') });
      });
      expect(request.fetch).toHaveBeenCalledTimes(1);
    } finally {
      request.succeed(null);
      loader.destroy();
    }
  });

  test('a released value ref the game dropped is collectable together with its listeners', async () => {
    mockFetchJson({ hp: 3 });
    const loader = createCoreLoader();
    const owner = loader.createScope({ name: 'owner' });
    let ref: AssetRef<unknown> | null = owner.get('cfg.json') as AssetRef<unknown>;
    await ref.loaded;
    const listenerOwnerAlive = subscribeSceneListener(ref);

    owner.release(ref);
    // eslint-disable-next-line no-useless-assignment -- intentional: releases the GC roots under test
    ref = null;
    await forceGc();

    expect(listenerOwnerAlive.deref()).toBeUndefined();
    expect(refEntries(loader).size).toBe(0);
    loader.destroy();
  });

  test('a held value ref keeps its identity across release and reacquisition', async () => {
    mockFetchJson({ hp: 4 });
    const loader = createCoreLoader();
    const owner = loader.createScope({ name: 'owner' });
    const ref = owner.get('cfg.json') as AssetRef<unknown>;
    await ref.loaded;

    owner.release(ref);
    await forceGc();

    expect(owner.get('cfg.json')).toBe(ref);
    await expect(ref.loaded).resolves.toEqual({ hp: 4 });
    loader.destroy();
  });

  test('eviction frees the payload and a new acquisition settles after GC', async () => {
    const first = delayFetch();
    const loader = createCoreLoader();
    const scope = loader.createScope();

    const loadAndEvict = async () => {
      const ref = scope.get('cfg.json') as AssetRef<object>;
      await first.started;
      first.succeed({ hp: 3 });
      const payload = new WeakRef(await ref.loaded);
      scope.release(ref);

      return payload;
    };

    try {
      const payload = await loadAndEvict();
      await forceGc();
      expect(payload.deref()).toBeUndefined();
      expect(loader.peek('cfg.json')).toBeUndefined();

      const next = delayFetch();
      const result = observe((scope.get('cfg.json') as AssetRef<unknown>).loaded);
      await next.started;
      await forceGc();
      next.succeed({ hp: 5 });
      await vi.waitFor(() => expect(result).toHaveBeenCalledExactlyOnceWith({ status: 'fulfilled', value: { hp: 5 } }));
    } finally {
      loader.destroy();
    }
  });
});
