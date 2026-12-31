import type { AssetFactory } from '#assets/AssetFactory';
import { type AssetSourceCodec, jsonSourceCodec } from '#assets/AssetSourceCodec';
import { type AssetRequest, AssetType } from '#assets/AssetType';
import { AssetCache, type CacheAcquisition } from '#assets/cache/AssetCache';
import { AssetCacheMissError } from '#assets/cache/AssetCacheMissError';
import type { CacheLayout } from '#assets/cache/CacheLayout';
import { CacheOnlyPolicy, NetworkFirstPolicy, NetworkOnlyPolicy } from '#assets/cache/cachePolicies';
import { cacheHit, cacheMiss } from '#assets/cache/CacheReadResult';
import { serializeCacheRecordKey } from '#assets/cache/CacheRecordKey';
import { SingleEntryLayout } from '#assets/cache/SingleEntryLayout';
import { coreAssetTypes } from '#assets/coreAssetTypes';
import { Loader } from '#assets/Loader';
import { Connectivity, unrestrictedNetwork } from '#core/Connectivity';
import { materializeAssetTypes } from '#core/extensions/materialize';

import { createCacheStoreDouble } from './cache-test-doubles';

let body: string;
let fetchSpy: ReturnType<typeof vi.fn>;

const gate = (): { promise: Promise<void>; resolve(): void } => {
  let resolve!: () => void;
  const promise = new Promise<void>(done => {
    resolve = done;
  });

  return { promise, resolve };
};

const acquisition = (overrides: Partial<CacheAcquisition<string>> = {}): CacheAcquisition<string> => ({
  namespace: 'test.source-order',
  sourceKey: 'url:/shared.json',
  layout: SingleEntryLayout.version<string>(1),
  network: unrestrictedNetwork,
  fetch: () => Promise.resolve('revision-3'),
  report: () => {},
  ...overrides,
});

beforeEach(() => {
  body = '{"revision":1}';
  fetchSpy = vi.fn(async () => new Response(body));
  vi.stubGlobal('fetch', fetchSpy);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('reload source caching', () => {
  test('refreshes bytes without changing query parameters, source identity or request credentials', async () => {
    const store = createCacheStoreDouble();
    const loader = new Loader({
      basePath: '/assets/',
      cache: store,
      fetchOptions: { credentials: 'same-origin', headers: { Accept: 'application/json' } },
    });
    materializeAssetTypes(loader, coreAssetTypes);
    const descriptor = { type: 'json', source: 'config.json?variant=night' } as const;
    const identity = loader.identify(descriptor);
    await loader.load(descriptor);
    const storedKeys = [...store.records.keys()];
    body = '{"revision":2}';

    expect(await loader.reload(descriptor)).toEqual({ revision: 2 });
    expect(loader.identify(descriptor)).toEqual(identity);
    expect([...store.records.keys()]).toEqual(storedKeys);
    expect([...store.records.values()]).toEqual([body]);
    expect(fetchSpy).toHaveBeenLastCalledWith(
      '/assets/config.json?variant=night',
      expect.objectContaining({
        credentials: 'same-origin',
        headers: { Accept: 'application/json' },
        cache: 'reload',
      }),
    );
    loader.destroy();
  });

  test('invalid bytes and rejected parser candidates cannot poison a valid source cache', async () => {
    const store = createCacheStoreDouble();
    const loader = new Loader({ basePath: '/', cache: store });
    materializeAssetTypes(loader, coreAssetTypes);
    const descriptor = { type: 'json', source: 'config.json' } as const;
    const owner = loader.createScope();
    const previous = await owner.load(descriptor);
    const original = [...store.records.values()];
    body = '{broken';

    await expect(loader.reload(descriptor)).rejects.toThrow();
    expect([...store.records.values()]).toEqual(original);
    body = '{"revision":2}';
    await expect(
      loader.reload({
        ...descriptor,
        parse: () => {
          throw new Error('Rejected schema');
        },
      }),
    ).rejects.toThrow('Rejected schema');
    expect([...store.records.values()]).toEqual(original);
    expect(loader.peek(descriptor)).toBe(previous);
    owner.release(descriptor);
    expect(await owner.load(descriptor)).toEqual({ revision: 1 });
    loader.destroy();
  });

  test('cache-only routes refuse fresh reload without returning stale bytes as success', async () => {
    const store = createCacheStoreDouble();
    const seed = new Loader({ basePath: '/', cache: store });
    materializeAssetTypes(seed, coreAssetTypes);
    await seed.load('config.json');
    seed.destroy();
    const loader = new Loader({ basePath: '/', cache: new AssetCache({ stores: store, policy: new CacheOnlyPolicy() }) });
    materializeAssetTypes(loader, coreAssetTypes);
    const previous = await loader.load('config.json');

    await expect(loader.reload('config.json')).rejects.toBeInstanceOf(AssetCacheMissError);
    expect(loader.peek('config.json')).toBe(previous);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    loader.destroy();
  });

  test('network-only routes do not gain cache writes during reload', async () => {
    const store = createCacheStoreDouble();
    const loader = new Loader({ basePath: '/', cache: new AssetCache({ stores: store, policy: new NetworkOnlyPolicy() }) });
    materializeAssetTypes(loader, coreAssetTypes);
    await loader.load('config.json');
    body = '{"revision":2}';

    await loader.reload('config.json');
    expect(store.set).not.toHaveBeenCalled();
    expect(store.get).not.toHaveBeenCalled();
    loader.destroy();
  });

  test('explicit offline mode blocks fresh acquisitions even without a source cache', async () => {
    const connectivity = new Connectivity();
    const loader = new Loader({ basePath: '/', connectivity });
    materializeAssetTypes(loader, coreAssetTypes);
    const previous = await loader.load('config.json');
    connectivity.mode = 'offline';

    await expect(loader.reload('config.json')).rejects.toBeInstanceOf(AssetCacheMissError);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(loader.peek('config.json')).toBe(previous);
    loader.destroy();
    connectivity.destroy();
  });

  test('a cache write failure reports a diagnostic without falsely rejecting an accepted resource', async () => {
    const store = createCacheStoreDouble();
    const loader = new Loader({ basePath: '/', cache: store });
    materializeAssetTypes(loader, coreAssetTypes);
    await loader.load('config.json');
    const errors: unknown[] = [];
    loader.onCacheError.add(error => errors.push(error));
    store.set.mockRejectedValue(new Error('disk full'));
    body = '{"revision":2}';

    await expect(loader.reload('config.json')).resolves.toEqual({ revision: 2 });
    expect(loader.peek('config.json')).toEqual({ revision: 2 });
    expect(errors).toHaveLength(1);
    expect(loader.inspect()[0]).toMatchObject({ generation: 2, reloadPending: false });
    loader.destroy();
  });

  test('an admitted old cache write cannot overwrite a newer reload after release and reacquisition', async () => {
    const store = createCacheStoreDouble();
    const loader = new Loader({ basePath: '/', cache: store });
    materializeAssetTypes(loader, coreAssetTypes);
    const first = loader.createScope();
    await first.load('config.json');
    const writing = gate();
    const finishWrite = gate();
    store.set.mockImplementation(async (key, value) => {
      if (value === '{"revision":2}') {
        writing.resolve();
        await finishWrite.promise;
      }

      store.records.set(serializeCacheRecordKey(key), value);
    });
    body = '{"revision":2}';
    const old = first.reload('config.json');
    const rejected = Promise.allSettled([old]);
    await writing.promise;
    first.destroy();
    await expect(rejected).resolves.toMatchObject([{ status: 'rejected', reason: { name: 'AbortError' } }]);
    const second = loader.createScope();
    await second.load('config.json');
    body = '{"revision":3}';
    const next = second.reload('config.json');
    await new Promise(resolve => setTimeout(resolve, 0));
    finishWrite.resolve();
    await next;

    expect([...store.records.values()]).toEqual(['{"revision":3}']);
    second.release('config.json');
    expect(await second.load('config.json')).toEqual({ revision: 3 });
    loader.destroy();
  });

  test('an ordinary network-first variant write cannot overwrite a newer accepted reload of its shared source', async () => {
    interface Value {
      revision: number;
    }
    interface Options {
      variant: 'a' | 'b';
    }
    class VariantType extends AssetType<Value, Value, Options, string> {
      public readonly id = 'test.ordinary-cache-write';
      public override readonly codec = jsonSourceCodec as AssetSourceCodec<Value, string>;

      public override resourceIdentity(request: AssetRequest<Options>): string {
        return request.options?.variant ?? '';
      }

      public createFactory(): AssetFactory<Value, Value, Options> {
        return { reload: 'value', create: async source => source };
      }
    }
    const store = createCacheStoreDouble();
    const cache = new AssetCache({ stores: store, policy: new NetworkFirstPolicy() });
    const loader = new Loader({ basePath: '/', cache });
    const type = new VariantType();
    loader._installAssetTypes([type]);
    const a = { type, source: 'shared.json', variant: 'a' } as const;
    const b = { type, source: 'shared.json', variant: 'b' } as const;
    await loader.load(b);
    const writing = gate();
    const finishWrite = gate();
    store.set.mockImplementation(async (key, value) => {
      if (value === '{"revision":2}') {
        writing.resolve();
        await finishWrite.promise;
      }

      store.records.set(serializeCacheRecordKey(key), value);
    });
    body = '{"revision":2}';
    const ordinary = loader.load(a);
    await writing.promise;
    body = '{"revision":3}';
    const refreshed = loader.reload(b);
    await vi.waitFor(() => expect(loader.peek(b)).toEqual({ revision: 3 }));
    finishWrite.resolve();
    await Promise.all([ordinary, refreshed]);

    expect([...store.records.values()]).toEqual(['{"revision":3}']);
    expect(loader.peek(a)).toEqual({ revision: 2 });
    loader.destroy();
  });

  test('callers waiting on persistence cancel promptly by signal or released scope and do not resurrect', async () => {
    const store = createCacheStoreDouble();
    const loader = new Loader({ basePath: '/', cache: store });
    materializeAssetTypes(loader, coreAssetTypes);
    const first = loader.createScope();
    const second = loader.createScope();
    await first.load('config.json');
    await second.load('config.json');
    const writing = gate();
    const finishWrite = gate();
    store.set.mockImplementation(async (key, value) => {
      writing.resolve();
      await finishWrite.promise;
      store.records.set(serializeCacheRecordKey(key), value);
    });
    body = '{"revision":2}';
    const active = first.reload('config.json');
    await writing.promise;
    const cancel = new AbortController();
    const failures: string[] = [];
    const bySignal = first.reload('config.json', { signal: cancel.signal }).catch((error: Error) => {
      failures.push(error.name);
    });
    const byScope = second.reload('config.json').catch((error: Error) => {
      failures.push(error.name);
    });
    cancel.abort();
    second.release('config.json');
    await second.load('config.json');
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(failures).toEqual(['AbortError', 'AbortError']);
    finishWrite.resolve();
    await Promise.all([active, bySignal, byScope]);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    loader.destroy();
  });

  test.each([false, true])('shared source ordering keeps the latest accepted source when newer candidate fails=%s', async failNewer => {
    interface Value {
      revision: number;
    }
    interface Options {
      variant: 'a' | 'b';
    }
    const paused = gate();
    const resume = gate();
    class VariantType extends AssetType<Value, Value, Options, string> {
      public readonly id = 'test.cached-reload';
      public override readonly codec = jsonSourceCodec as AssetSourceCodec<Value, string>;

      public override resourceIdentity(request: AssetRequest<Options>): string {
        return request.options?.variant ?? '';
      }

      public createFactory(): AssetFactory<Value, Value, Options> {
        return {
          reload: 'value',
          create: async (source, context) => {
            if (context.options?.variant === 'a' && source.revision === 2) {
              paused.resolve();
              await resume.promise;
            }

            return source;
          },
        };
      }
    }
    const store = createCacheStoreDouble();
    const loader = new Loader({ basePath: '/', cache: store });
    const type = new VariantType();
    loader._installAssetTypes([type]);
    const a = { type, source: 'shared.json', variant: 'a' } as const;
    const b = { type, source: 'shared.json', variant: 'b' } as const;
    await loader.load(a);
    await loader.load(b);
    body = '{"revision":2}';
    const older = loader.reload(a);
    await paused.promise;
    body = failNewer ? '{broken' : '{"revision":3}';

    if (failNewer) {
      await expect(loader.reload(b)).rejects.toThrow();
    } else {
      await loader.reload(b);
    }

    resume.resolve();
    await older;

    expect([...store.records.values()]).toEqual([failNewer ? '{"revision":2}' : '{"revision":3}']);
    expect(loader.peek(a)).toEqual({ revision: 2 });
    expect(loader.peek(b)).toEqual({ revision: failNewer ? 1 : 3 });
    loader.destroy();
  });
});

describe('shared source store operations', () => {
  test.each([false, true])('a delayed ordinary fetch respects a newer refresh, discarded=%s', async discarded => {
    const store = createCacheStoreDouble();
    const cache = new AssetCache({ stores: store, policy: new NetworkFirstPolicy() });
    const fetching = gate();
    const resume = gate();
    const ordinary = cache.resolve(
      acquisition({
        fetch: async () => {
          fetching.resolve();
          await resume.promise;

          return 'revision-2';
        },
      }),
    );
    await fetching.promise;
    const fresh = await cache._refresh(acquisition());

    if (discarded) {
      fresh.discard();
    } else {
      await fresh.persist();
    }

    resume.resolve();
    await ordinary;

    expect([...store.records.values()]).toEqual([discarded ? 'revision-2' : 'revision-3']);
    cache.destroy();
  });

  test.each(['read', 'promotion'])('a delayed cache-hit %s cannot promote stale data over a fresh source', async phase => {
    const memory = createCacheStoreDouble('memory');
    const persistent = createCacheStoreDouble('persistent');
    const cache = new AssetCache({ read: [memory, persistent], write: [memory, persistent], promote: true });
    const key = { namespace: 'test.source-order', source: 'url:/shared.json', version: 1, record: 'value' };
    persistent.records.set(serializeCacheRecordKey(key), 'revision-1');
    const paused = gate();
    const resume = gate();

    if (phase === 'read') {
      persistent.get.mockImplementationOnce(async () => {
        paused.resolve();
        await resume.promise;

        return cacheHit('revision-1');
      });
    } else {
      memory.set.mockImplementation(async (record, value) => {
        if (value === 'revision-1') {
          paused.resolve();
          await resume.promise;
        }

        memory.records.set(serializeCacheRecordKey(record), value);
      });
    }

    const ordinary = cache.resolve(acquisition());
    await paused.promise;
    const fresh = await cache._refresh(acquisition());
    const persisted = fresh.persist();

    if (phase === 'read') {
      await persisted;
    } else {
      await new Promise(resolve => setTimeout(resolve, 0));
    }

    resume.resolve();
    await expect(ordinary).resolves.toBe('revision-1');
    await persisted;

    expect([...memory.records.values()]).toEqual(['revision-3']);
    expect([...persistent.records.values()]).toEqual(['revision-3']);
    cache.destroy();
  });

  test('a cache hit started before persistence does not wait behind a stalled fresh write merely to skip promotion', async () => {
    const memory = createCacheStoreDouble('memory');
    const persistent = createCacheStoreDouble('persistent');
    const cache = new AssetCache({ read: [memory, persistent], write: [memory, persistent], promote: true });
    const reading = gate();
    const resumeRead = gate();
    persistent.get.mockImplementationOnce(async () => {
      reading.resolve();
      await resumeRead.promise;

      return cacheHit('revision-1');
    });
    const writing = gate();
    const resumeWrite = gate();
    memory.set.mockImplementation(async (key, value) => {
      writing.resolve();
      await resumeWrite.promise;
      memory.records.set(serializeCacheRecordKey(key), value);
    });
    let hitResolved = false;
    const ordinary = cache.resolve(acquisition()).then(value => {
      hitResolved = true;

      return value;
    });
    await reading.promise;
    const fresh = await cache._refresh(acquisition());
    const persisted = fresh.persist();
    await writing.promise;
    resumeRead.resolve();
    await new Promise(resolve => setTimeout(resolve, 0));
    const resolvedBeforeWriteFinished = hitResolved;
    resumeWrite.resolve();
    await expect(ordinary).resolves.toBe('revision-1');
    await persisted;

    expect(resolvedBeforeWriteFinished).toBe(true);
    expect([...memory.records.values()]).toEqual(['revision-3']);
    cache.destroy();
  });

  test('serializes every layout record and permits nested reads without waiting on its own write', async () => {
    const memory = createCacheStoreDouble('memory');
    const persistent = createCacheStoreDouble('persistent');
    const cache = new AssetCache({
      read: [memory, persistent],
      write: [memory, persistent],
      promote: true,
      policy: new NetworkFirstPolicy(),
    });
    const layout: CacheLayout<string> = {
      version: 1,
      read: async context => {
        const head = await context.read('head');
        const body = await context.read('body');

        return head.hit && body.hit && head.value === body.value ? cacheHit(String(head.value)) : cacheMiss;
      },
      write: async (value, context) => {
        await context.read('head');
        await context.write('head', value);
        await context.write('body', value);
      },
    };
    const record = (name: string): string =>
      serializeCacheRecordKey({ namespace: 'test.source-order', source: 'url:/shared.json', version: 1, record: name });
    persistent.records.set(record('head'), 'revision-1');
    persistent.records.set(record('body'), 'revision-1');
    const writing = gate();
    const resume = gate();
    memory.set.mockImplementation(async (key, value) => {
      if (key.record === 'head' && value === 'revision-2') {
        writing.resolve();
        await resume.promise;
      }

      memory.records.set(serializeCacheRecordKey(key), value);
    });
    const ordinary = cache.resolve(acquisition({ layout, fetch: () => Promise.resolve('revision-2') }));
    await writing.promise;
    const fresh = await cache._refresh(acquisition({ layout }));
    const persisted = fresh.persist();
    await new Promise(resolve => setTimeout(resolve, 0));
    resume.resolve();
    await Promise.all([ordinary, persisted]);

    for (const store of [memory, persistent]) {
      expect(store.records.get(record('head'))).toBe('revision-3');
      expect(store.records.get(record('body'))).toBe('revision-3');
    }

    cache.destroy();
  });

  test('an aborted ordinary write does not suppress an older valid refresh candidate', async () => {
    const store = createCacheStoreDouble();
    const cache = new AssetCache({ stores: store, policy: new NetworkFirstPolicy() });
    const older = await cache._refresh(acquisition({ fetch: () => Promise.resolve('revision-2') }));
    const controller = new AbortController();
    controller.abort();

    await cache.resolve(acquisition({ signal: controller.signal }));
    await older.persist();

    expect([...store.records.values()]).toEqual(['revision-2']);
    cache.destroy();
  });
});
