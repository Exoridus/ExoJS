import type { AssetFactory } from '#assets/AssetFactory';
import type { AssetRef } from '#assets/AssetRef';
import { AssetType } from '#assets/AssetType';
import { serializeCacheRecordKey } from '#assets/cache/CacheRecordKey';
import { coreAssetTypes } from '#assets/coreAssetTypes';
import { Loader } from '#assets/Loader';
import { jsonType } from '#assets/types/data';
import { materializeAssetTypes } from '#core/extensions/materialize';

import { createCacheStoreDouble } from './cache-test-doubles';

const gate = <T>(): { promise: Promise<T>; resolve(value: T): void } => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => {
    resolve = done;
  });

  return { promise, resolve };
};

const createLoader = (): Loader => {
  const loader = new Loader({ basePath: '/' });
  materializeAssetTypes(loader, coreAssetTypes);

  return loader;
};

const nextTurn = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 0));

let revision: string;
let transfer: Promise<void> | undefined;
let calls: string[];

beforeEach(() => {
  revision = '{"revision":1}';
  transfer = undefined;
  calls = [];
  vi.stubGlobal('fetch', async (input: RequestInfo | URL): Promise<Response> => {
    calls.push(input instanceof Request ? input.url : String(input));
    const body = revision;
    await transfer;

    return new Response(body, { headers: { 'Content-Type': 'application/json' } });
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('transactional asset reload', () => {
  test('keeps ready refs and raw snapshots usable until a new value commits', async () => {
    const loader = createLoader();
    const first = loader.createScope();
    const second = loader.createScope();
    const descriptor = { type: 'json', source: 'config.json' } as const;
    const ref = first.get(descriptor);
    const previous = await ref.loaded;
    await second.load(descriptor);
    const pending = gate<void>();
    transfer = pending.promise;
    revision = '{"revision":2}';
    const changes: unknown[] = [];
    ref.onChanged.add(value => changes.push(value));
    const operation = first.reload(descriptor);

    expect(ref.ready).toBe(true);
    expect(ref.value).toBe(previous);
    expect(loader.peek(descriptor)).toBe(previous);
    pending.resolve();
    const replacement = await operation;

    expect(replacement).toEqual({ revision: 2 });
    expect(ref.value).toBe(replacement);
    expect(previous).toEqual({ revision: 1 });
    expect(changes).toEqual([replacement]);
    expect(loader.inspect()).toHaveLength(1);
    expect(loader.inspect()[0]?.claims).toBe(2);
    first.destroy();
    expect(ref.value).toBe(replacement);
    second.destroy();
    expect(loader.inspect()).toHaveLength(0);
    loader.destroy();
  });

  test('invalid JSON preserves the last valid resource and permits a later retry', async () => {
    const loader = createLoader();
    const ref = loader.get('config.json');
    const previous = await ref.loaded;
    revision = '{broken';

    await expect(loader.reload('config.json')).rejects.toThrow();
    expect(ref.ready).toBe(true);
    expect(ref.value).toBe(previous);
    expect(await loader.load('config.json')).toBe(previous);
    revision = '{"revision":3}';
    await expect(loader.reload('config.json')).resolves.toEqual({ revision: 3 });
    expect(ref.value).toEqual({ revision: 3 });
    loader.destroy();
  });

  test('validates all value transforms before replacing any ref', async () => {
    const loader = createLoader();
    const first = loader.get({ type: 'json', source: 'config.json', parse: (raw: unknown) => raw });
    const second = loader.get({
      type: 'json',
      source: 'config.json',
      parse: (raw: unknown) => {
        const value = raw as { revision: number };

        if (value.revision > 1) {
          throw new Error('incompatible config');
        }

        return value.revision;
      },
    });
    const previous = await first.loaded;
    await second.loaded;
    revision = '{"revision":2}';

    await expect(loader.reload('config.json')).rejects.toThrow('incompatible config');
    expect(first.value).toBe(previous);
    expect(second.value).toBe(1);
    expect(first.ready && second.ready).toBe(true);
    loader.destroy();
  });

  test('a parser acquiring another reference cannot publish mixed generations', async () => {
    const loader = createLoader();
    let extra: AssetRef<unknown> | undefined;
    const first = loader.get({
      type: 'json',
      source: 'config.json',
      parse: (raw: unknown) => {
        if ((raw as { revision: number }).revision === 2 && extra === undefined) {
          extra = loader.get({ type: 'json', source: 'config.json' });
        }

        return raw;
      },
    });
    const previous = await first.loaded;
    revision = '{"revision":2}';

    await expect(loader.reload('config.json')).rejects.toThrow('consumers changed');
    expect(first.value).toBe(previous);
    expect(extra?.value).toBe(previous);
    await loader.reload('config.json');
    expect(first.value).toEqual({ revision: 2 });
    expect(extra?.value).toBe(first.value);
    loader.destroy();
  });

  test('coalesces overlapping requests for the same identity without adding claims', async () => {
    const loader = createLoader();
    await loader.load('config.json');
    const pending = gate<void>();
    transfer = pending.promise;
    revision = '{"revision":2}';
    const first = loader.reload('config.json');
    const second = loader.reload({ type: 'json', source: 'config.json' });
    pending.resolve();

    expect(await first).toBe(await second);
    expect(calls).toEqual(['/config.json', '/config.json']);
    expect(loader.inspect()[0]?.claims).toBe(1);
    loader.destroy();
  });

  test('cancelling one requester does not cancel a coalesced sibling', async () => {
    const loader = createLoader();
    await loader.load('config.json');
    const pending = gate<void>();
    transfer = pending.promise;
    revision = '{"revision":2}';
    const cancel = new AbortController();
    const first = loader.reload('config.json', { signal: cancel.signal });
    const rejected = Promise.allSettled([first]);
    const second = loader.reload('config.json');
    cancel.abort();
    pending.resolve();

    await expect(rejected).resolves.toMatchObject([{ status: 'rejected', reason: { name: 'AbortError' } }]);
    await expect(second).resolves.toEqual({ revision: 2 });
    loader.destroy();
  });

  test('a factory abort observer can immediately start a fresh reload', async () => {
    const loader = createLoader();
    const pending = gate<void>();
    const started = gate<void>();
    let creations = 0;
    let retry: Promise<Array<PromiseSettledResult<{ revision: number }>>> | undefined;

    class AbortRetryType extends AssetType<undefined, { revision: number }> {
      public readonly id = 'test.abort-observer-retry';

      public createFactory(): AssetFactory<undefined, { revision: number }> {
        return {
          reload: 'value',
          create: async (_source, context) => {
            const current = ++creations;

            if (current === 2) {
              context.signal?.addEventListener(
                'abort',
                () => {
                  retry = Promise.allSettled([loader.reload(descriptor)]);
                },
                { once: true },
              );
              started.resolve();
              await pending.promise;
            }

            return { revision: current };
          },
        };
      }
    }

    const type = new AbortRetryType();
    loader._installAssetTypes([type]);
    const descriptor = { type };
    const previous = await loader.load(descriptor);
    const cancel = new AbortController();
    const original = Promise.allSettled([loader.reload(descriptor, { signal: cancel.signal })]);

    try {
      await started.promise;
      cancel.abort();
      expect(loader.peek(descriptor)).toBe(previous);
      await expect(original).resolves.toMatchObject([{ status: 'rejected', reason: { name: 'AbortError' } }]);
      expect(retry).toBeDefined();
      await expect(retry).resolves.toEqual([{ status: 'fulfilled', value: { revision: 3 } }]);
      pending.resolve();
      await nextTurn();
      expect(loader.peek(descriptor)).toEqual({ revision: 3 });
      expect(loader.inspect()[0]).toMatchObject({ generation: 2, reloadPending: false });
    } finally {
      pending.resolve();
      await nextTurn();
      loader.destroy();
    }
  });

  test('an active requester settles when its abort reason cannot be converted to text', async () => {
    const loader = createLoader();
    const previous = await loader.load('config.json');
    const pending = gate<void>();
    transfer = pending.promise;
    revision = '{"revision":2}';
    const cancel = new AbortController();
    const reason: unknown = Object.create(null);
    const failures: unknown[] = [];
    const operation = loader.reload('config.json', { signal: cancel.signal });
    void operation.catch((error: unknown) => failures.push(error));

    try {
      await nextTurn();
      expect(calls).toHaveLength(2);
      cancel.abort(reason);
      await nextTurn();

      expect(failures).toHaveLength(1);
      expect(failures[0]).toBeInstanceOf(Error);
      expect((failures[0] as Error).cause).toBe(reason);
      expect(loader.inspect()[0]?.reloadPending).toBe(false);
      pending.resolve();
      await nextTurn();
      expect(loader.peek('config.json')).toBe(previous);
    } finally {
      pending.resolve();
      await nextTurn();
      loader.destroy();
    }
  });

  test('a persistence waiter settles when its abort reason rejects prototype and name inspection', async () => {
    const store = createCacheStoreDouble();
    const loader = new Loader({ basePath: '/', cache: store });
    materializeAssetTypes(loader, coreAssetTypes);
    await loader.load('config.json');
    const writing = gate<void>();
    const finishWrite = gate<void>();
    store.set.mockImplementation(async (key, value) => {
      writing.resolve();
      await finishWrite.promise;
      store.records.set(serializeCacheRecordKey(key), value);
    });
    revision = '{"revision":2}';
    const active = loader.reload('config.json');
    await writing.promise;
    const cancel = new AbortController();
    const reason = new Proxy(
      {},
      {
        getPrototypeOf: () => {
          throw new Error('Prototype inspection refused.');
        },
        get: (target, key, receiver) => {
          if (key === 'name') {
            throw new Error('Name inspection refused.');
          }

          return Reflect.get(target, key, receiver);
        },
      },
    );
    const failures: unknown[] = [];
    const queued = loader.reload('config.json', { signal: cancel.signal });
    void queued.catch((error: unknown) => failures.push(error));

    try {
      expect(loader.peek('config.json')).toEqual({ revision: 2 });
      cancel.abort(reason);
      await nextTurn();

      expect(failures).toHaveLength(1);
      expect(failures[0]).toBeInstanceOf(Error);
      expect((failures[0] as Error).cause).toBe(reason);
      finishWrite.resolve();
      await active;
      expect(calls).toHaveLength(2);
    } finally {
      finishWrite.resolve();
      await active;
      loader.destroy();
    }
  });

  test('destroying one scope cancels its request while a sibling owner finishes the shared reload', async () => {
    const loader = createLoader();
    const first = loader.createScope();
    const second = loader.createScope();
    await first.load('config.json');
    await second.load('config.json');
    const pending = gate<void>();
    transfer = pending.promise;
    revision = '{"revision":2}';
    const abandoned = first.reload('config.json');
    const rejected = Promise.allSettled([abandoned]);
    const accepted = second.reload('config.json');
    first.destroy();
    pending.resolve();

    await expect(rejected).resolves.toMatchObject([{ status: 'rejected', reason: { name: 'AbortError' } }]);
    await expect(accepted).resolves.toEqual({ revision: 2 });
    expect(loader.inspect()[0]?.claims).toBe(1);
    second.destroy();
    loader.destroy();
  });

  test('different resource options over one source remain distinct through replacement', async () => {
    const loader = createLoader();
    revision = 'one,two;three';
    const comma = { type: 'csv', source: 'table.csv', delimiter: ',' } as const;
    const semicolon = { type: 'csv', source: 'table.csv', delimiter: ';' } as const;
    const first = await loader.load(comma);
    const second = await loader.load(semicolon);
    revision = 'four,five;six';

    expect(await loader.reload(comma)).toEqual([['four', 'five;six']]);
    expect(loader.peek(comma)).not.toBe(first);
    expect(loader.peek(semicolon)).toBe(second);
    expect(second).toEqual([['one,two', 'three']]);
    expect(loader.inspect()).toHaveLength(2);
    loader.destroy();
  });

  test('cancelled optional dependencies do not prohibit dependency-free value reload', async () => {
    let creations = 0;
    class OptionalType extends AssetType<undefined, { revision: number }> {
      public readonly id = 'test.optional-dependency-value';

      public createFactory(): AssetFactory<undefined, { revision: number }> {
        return {
          reload: 'value',
          create: async (_source, context) => {
            const optional = context.dependencies.load({ type: 'text', source: 'optional.txt' });
            optional.cancel();
            await optional.catch(() => undefined);

            return { revision: ++creations };
          },
        };
      }
    }
    const loader = createLoader();
    const type = new OptionalType();
    loader._installAssetTypes([type]);
    const descriptor = { type };
    expect(await loader.load(descriptor)).toEqual({ revision: 1 });
    expect(loader.inspect().find(row => row.canonicalKey === loader.identify(descriptor).resourceKey)?.dependencies ?? []).toEqual([]);

    await expect(loader.reload(descriptor)).resolves.toEqual({ revision: 2 });
    expect(loader.inspect()).toHaveLength(1);
    loader.destroy();
  });

  test('source-free regeneration preserves descriptor identity and a stale raw release cannot evict its successor', async () => {
    class GeneratedType extends AssetType<undefined, { revision: number }> {
      public readonly id = 'test.generated-reload';
      private _revision = 0;

      public createFactory(): AssetFactory<undefined, { revision: number }> {
        return { reload: 'value', create: async () => ({ revision: ++this._revision }) };
      }
    }

    const loader = createLoader();
    const type = new GeneratedType();
    loader._installAssetTypes([type]);
    const owner = loader.createScope();
    const descriptor = { type };
    const previous = await owner.load(descriptor);
    const current = await owner.reload(descriptor);
    owner.release(previous);

    expect(current).toEqual({ revision: 2 });
    expect(loader.peek(descriptor)).toBe(current);
    expect(loader.inspect()[0]?.claims).toBe(1);
    expect(calls).toHaveLength(0);
    owner.release(current);
    expect(loader.inspect()).toHaveLength(0);
    owner.destroy();
    loader.destroy();
  });

  test('last-owner release prevents an outstanding candidate from publishing', async () => {
    const loader = createLoader();
    const owner = loader.createScope();
    await owner.load('config.json');
    const pending = gate<void>();
    transfer = pending.promise;
    revision = '{"revision":2}';
    const operation = owner.reload('config.json');
    const rejected = Promise.allSettled([operation]);
    owner.destroy();
    pending.resolve();

    await expect(rejected).resolves.toMatchObject([{ status: 'rejected', reason: { name: 'AbortError' } }]);
    expect(loader.inspect()).toHaveLength(0);
    expect(loader.peek('config.json')).toBeUndefined();
    loader.destroy();
  });

  test('loader destruction cancels reload without republishing into destroyed state', async () => {
    const loader = createLoader();
    await loader.load('config.json');
    const pending = gate<void>();
    transfer = pending.promise;
    const operation = loader.reload('config.json');
    const rejected = Promise.allSettled([operation]);
    loader.destroy();
    pending.resolve();

    await expect(rejected).resolves.toMatchObject([{ status: 'rejected', reason: { name: 'AbortError' } }]);
    expect(loader.inspect()).toHaveLength(0);
  });

  test('an unclaimed scope cannot start reload and an unloaded asset is not implicitly loaded', async () => {
    const loader = createLoader();
    const owner = loader.createScope();

    await expect(loader.reload('unknown.json')).rejects.toThrow(/loaded|resident/);
    expect(calls).toHaveLength(0);
    await loader.load('config.json');
    await expect(owner.reload('config.json')).rejects.toThrow(/claim|own/);
    expect(calls).toHaveLength(1);
    owner.destroy();
    loader.destroy();
  });

  test('repeated valid and invalid revisions retain one identity and one owner', async () => {
    const loader = createLoader();
    const ref = loader.get('config.json');
    await ref.loaded;

    for (let index = 2; index < 12; index++) {
      revision = '{broken';
      await expect(loader.reload('config.json')).rejects.toThrow();
      revision = JSON.stringify({ revision: index });
      await loader.reload('config.json');
      expect(ref.value).toEqual({ revision: index });
      expect(loader.inspect()).toHaveLength(1);
      expect(loader.inspect()[0]?.claims).toBe(1);
    }

    loader.destroy();
    expect(loader.inspect()).toHaveLength(0);
  });

  test('structured sources are regenerated without fetching and preserve their direct-source identity', async () => {
    const loader = createLoader();
    const owner = loader.createScope();
    const source = { revision: 1 };
    const descriptor = { type: jsonType, source } as const;
    const previous = await owner.load(descriptor);
    source.revision = 2;

    const replacement = await owner.reload(descriptor);

    expect(replacement).toBe(source);
    expect(calls).toHaveLength(0);
    // Direct JSON intentionally preserves input object identity; releasing the current value is its normal claim release.
    expect(previous).toBe(source);
    owner.destroy();
    expect(loader.inspect()).toHaveLength(0);
    loader.destroy();
  });

  test('unsupported factories decline before constructing a candidate', async () => {
    class UnsupportedType extends AssetType<undefined, object> {
      public readonly id = 'test.unsupported';
      public creations = 0;

      public createFactory(): AssetFactory<undefined, object> {
        return { create: async () => ({ revision: ++this.creations }) };
      }
    }

    const loader = createLoader();
    const type = new UnsupportedType();
    const descriptor = { type };
    loader._installAssetTypes([type]);
    const previous = await loader.load(descriptor);

    await expect(loader.reload(descriptor)).rejects.toThrow(/support|opt.in/);
    expect(type.creations).toBe(1);
    expect(loader.peek(descriptor)).toBe(previous);
    loader.destroy();
  });
});
