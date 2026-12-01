import { describe, expect, test, vi } from 'vitest';

import type { AssetConstructor } from '#assets/AssetConstructor';
import { AssetDecoder } from '#assets/AssetDecoder';
import type { AssetResidencySignals } from '#assets/AssetResidency';
import { AssetResidency } from '#assets/AssetResidency';
import { AssetTypeRegistry } from '#assets/AssetTypeRegistry';
import { AssetVariantSet } from '#assets/AssetVariantSet';
import { AssetCache } from '#assets/cache/AssetCache';
import type { CacheContext, CachePolicy } from '#assets/cache/CachePolicy';
import { type CanonicalAsset, canonicalizeSource, resourceKey, sourceKey } from '#assets/canonicalKey';
import type { Loader } from '#assets/Loader';
import { LoaderScope } from '#assets/LoaderScope';
import type { SeamlessAdapter } from '#assets/seamless';
import type { WeakHandleSet } from '#assets/WeakHandleSet';
import { Signal } from '#core/Signal';

import { testAssetType } from './test-asset-type';

class TypeA {}

const fakeLoader = { variants: new AssetVariantSet() } as Loader;

const createScope = (residency: AssetResidency, kind: 'scope' | 'dependency', name?: string): LoaderScope =>
  new LoaderScope({ ...fakeLoader, _releaseScope: (scope: LoaderScope) => residency._releaseScope(scope) } as Loader, kind, name);

/**
 * Installs `TypeA` as an acquiring text type, which is what makes a bare
 * constructor loadable for these AssetResidency-level tests. `leaf` supplies the
 * seamless adapter for the cases that need one; `dispose` the per-resource
 * teardown for the cases that assert it.
 */
const installTypeA = (typeRegistry: AssetTypeRegistry, options: { leaf?: unknown; dispose?: (resource: unknown) => void } = {}): void => {
  typeRegistry.installAll([
    testAssetType<string, unknown>({
      id: 'typeA',
      token: TypeA,
      ...(options.leaf !== undefined && { leaf: options.leaf as never }),
      ...(options.dispose !== undefined && { dispose: options.dispose }),
      create: async source => source,
    }),
  ]);
};

/** Fake cache whose policy resolves to a canned value (or rejects, via mockRejectedValueOnce on .resolve). */
const createFakeCache = (
  resolveTo: (context: CacheContext<unknown>) => unknown = () => 'resolved',
): {
  cache: AssetCache;
  resolve: ReturnType<typeof vi.fn>;
} => {
  const resolve = vi.fn(async (context: CacheContext<unknown>) => resolveTo(context));

  return { cache: new AssetCache({ policy: { resolve } as unknown as CachePolicy }), resolve };
};

/** A minimal seamless-handle: a plain object whose identity IS the handle, tracked via a WeakMap-backed state. */
const createFakeSeamlessAdapter = (): SeamlessAdapter<unknown> & { states: WeakMap<object, 'loading' | 'ready' | 'failed'> } => {
  const states = new WeakMap<object, 'loading' | 'ready' | 'failed'>();

  return {
    states,
    createPlaceholder: vi.fn((): object => {
      const handle = {};
      states.set(handle, 'loading');

      return handle;
    }),
    stateOf: vi.fn((handle: object) => states.get(handle) ?? 'loading'),
    begin: vi.fn((handle: object) => states.set(handle, 'loading')),
    fill: vi.fn((handle: object) => states.set(handle, 'ready')),
    fail: vi.fn((handle: object) => states.set(handle, 'failed')),
    evict: vi.fn((handle: object) => states.set(handle, 'loading')),
  };
};

const createResidency = (overrides: { cache?: AssetCache; concurrency?: number } = {}) => {
  const typeRegistry = new AssetTypeRegistry();
  const decoder = new AssetDecoder(fakeLoader, typeRegistry, {
    basePath: '',
    fetchOptions: {},
    cache: overrides.cache ?? createFakeCache().cache,
    ownsCache: true,
    connectivity: null,
  });
  const onProgress = new Signal<[number, number]>();
  const onLoaded = new Signal<[unknown, string, unknown]>();
  const onError = new Signal<[unknown, string, Error]>();

  vi.spyOn(onProgress, 'dispatchIsolated');
  vi.spyOn(onLoaded, 'dispatchIsolated');
  vi.spyOn(onError, 'dispatchIsolated');

  // Several cases here drive the residency with no type installed at all, which
  // is a legitimate state for it: the identity is spelled out rather than looked
  // up so those cases still get a stable key.
  const canonical = (type: AssetConstructor, source: string, options?: unknown): CanonicalAsset => ({
    key: resourceKey('typeA', canonicalizeSource('', source), typeRegistry._identityDiscriminator(type, source, options)),
    sourceKey: sourceKey(canonicalizeSource('', source), typeRegistry._sourceDiscriminator(type, source, options)),
    locator: canonicalizeSource('', source),
    type,
    source,
  });

  const residency = new AssetResidency(
    typeRegistry,
    decoder,
    { onProgress, onLoaded, onError } as unknown as AssetResidencySignals,
    overrides.concurrency ?? 6,
    {
      canonicalize: canonical,
      createDependencyScope: asset => createScope(residency, 'dependency', asset.source),
    },
  );

  decoder._bindResourceStore((asset, resource) => residency._storeResource(asset, resource));

  return { residency, typeRegistry, decoder, onProgress, onLoaded, onError, canonical };
};

describe('AssetResidency', () => {
  test.each([-1, NaN, Infinity, 1.5])('rejects invalid background concurrency %s at construction and assignment', concurrency => {
    expect(() => createResidency({ concurrency })).toThrow(RangeError);

    const { residency } = createResidency();

    expect(() => residency.setConcurrency(concurrency)).toThrow(RangeError);
    expect(() => residency.setConcurrency(1)).not.toThrow();
    residency.destroy();
  });

  test('a throwing value disposer still re-arms refs and permits a fresh claim', async () => {
    const { residency, typeRegistry, canonical } = createResidency({ cache: createFakeCache(() => 'reloaded').cache });
    const failure = new Error('dispose failed');

    installTypeA(typeRegistry, {
      dispose: () => {
        throw failure;
      },
    });

    const scope = createScope(residency, 'scope', 'scope');
    const asset = canonical(TypeA, 'a.json');
    const ref = residency._getRef(asset);

    residency._claim(asset, scope);
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(ref.state).toBe('ready');
    expect(() => residency._release(asset.key, scope)).not.toThrow();
    expect(ref.state).toBe('loading');
    expect(residency._peekResource(asset.key)).toBeNull();

    residency._claim(asset, scope);
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(ref.value).toBe('reloaded');
    residency.destroy();
  });

  test.each([false, true])('a load retains its options through a later ref and reclaim (get while loading=%s)', async duringLoad => {
    const seen: unknown[] = [];
    const { residency, typeRegistry, canonical } = createResidency();
    typeRegistry.installAll([
      testAssetType<string, unknown>({
        id: 'typeA',
        token: TypeA,
        create: async (_source, context) => {
          seen.push(context.options);

          return 'value';
        },
      }),
    ]);
    const options = { quality: 'first' };
    const asset = { ...canonical(TypeA, 'options.txt'), options };
    const scope = createScope(residency, 'scope');
    residency._claim(asset, scope);
    const loading = residency._loadSingle(asset, options);

    if (!duringLoad) {
      await loading;
    }

    const ref = residency._getRef(asset, { quality: 'later' });
    await loading;
    residency._release(asset.key, scope);
    residency._claim(asset, scope);
    await ref.loaded;
    expect(seen).toEqual([options, options]);
    residency.destroy();
  });

  test('a bare seamless load retains its options when reclaimed', async () => {
    const seen: unknown[] = [];
    const { residency, typeRegistry, canonical } = createResidency();
    const adapter = createFakeSeamlessAdapter();
    typeRegistry.installAll([
      testAssetType<string, unknown>({
        id: 'typeA',
        token: TypeA,
        leaf: adapter as never,
        create: async (_source, context) => {
          seen.push(context.options);

          return {};
        },
      }),
    ]);
    const options = { colorSpace: 'srgb' };
    const asset = { ...canonical(TypeA, 'texture.png'), options };
    const scope = createScope(residency, 'scope');
    residency._claim(asset, scope);
    await residency._loadSingle(asset, options);
    residency._release(asset.key, scope);
    residency._claim({ ...asset, options: undefined }, scope);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(seen).toEqual([options, options]);
    residency.destroy();
  });

  describe('claim / release / eviction', () => {
    test('claim then release at refcount 0 evicts a stored, seamless-adapted resource', async () => {
      const { residency, typeRegistry, canonical } = createResidency();
      const adapter = createFakeSeamlessAdapter();
      installTypeA(typeRegistry, { leaf: adapter });

      const scope = createScope(residency, 'scope', 'scope');
      const handle = residency._getSeamless(canonical(TypeA, 'a.png'), adapter);
      residency._claim(canonical(TypeA, 'a.png'), scope);

      residency._storeResource(canonical(TypeA, 'a.png'), handle);
      expect(residency._peekResource(canonical(TypeA, 'a.png').key)).toBe(handle);

      residency._release(canonical(TypeA, 'a.png').key, scope);

      expect(residency._peekResource(canonical(TypeA, 'a.png').key)).toBeNull();
      expect(adapter.evict).toHaveBeenCalledWith(handle);
    });

    test('evicting a seamless resource disposes it while the handle still holds its payload, and the handle heals again', async () => {
      const { cache } = createFakeCache(() => 'decoded');
      const { residency, typeRegistry, canonical } = createResidency({ cache });
      const adapter = createFakeSeamlessAdapter();
      const disposedPayloads: unknown[] = [];
      installTypeA(typeRegistry, { leaf: adapter, dispose: resource => disposedPayloads.push((resource as { payload: unknown }).payload) });

      const scope = createScope(residency, 'scope', 'scope');
      const handle = residency._getSeamless(canonical(TypeA, 'a.png'), adapter) as { payload?: string };

      handle.payload = 'original';
      vi.mocked(adapter.evict).mockImplementation(resource => {
        delete (resource as { payload?: string }).payload;
        adapter.states.set(resource as object, 'loading');
      });
      residency._claim(canonical(TypeA, 'a.png'), scope);
      residency._storeResource(canonical(TypeA, 'a.png'), handle);
      adapter.fill(handle, handle);

      residency._release(canonical(TypeA, 'a.png').key, scope);

      expect(disposedPayloads).toEqual(['original']);
      expect(handle.payload).toBeUndefined();
      expect(adapter.stateOf(handle)).toBe('loading');

      residency._claim(canonical(TypeA, 'a.png'), scope);
      await new Promise(r => setTimeout(r, 0));

      expect(adapter.fill).toHaveBeenLastCalledWith(handle, 'decoded');
      expect(residency._peekResource(canonical(TypeA, 'a.png').key)).toBe(handle);
      expect(disposedPayloads).toEqual(['original']);
    });

    test('claim on an evicted key re-drives the fetch and heals the same handle', async () => {
      const { cache, resolve } = createFakeCache(() => 'decoded');
      const { residency, typeRegistry, canonical } = createResidency({ cache });
      const adapter = createFakeSeamlessAdapter();
      installTypeA(typeRegistry, { leaf: adapter });

      const scope = createScope(residency, 'scope', 'scope');
      const key = canonical(TypeA, 'a.png').key;
      const handle = residency._getSeamless(canonical(TypeA, 'a.png'), adapter);
      residency._claim(canonical(TypeA, 'a.png'), scope);
      residency._storeResource(canonical(TypeA, 'a.png'), handle);
      residency._release(key, scope);

      expect(residency._peekResource(canonical(TypeA, 'a.png').key)).toBeNull();

      // The first `_getSeamless(...)` call above already started (and completed) an
      // acquisition, so the policy has already run by this point - snapshot the
      // count right before the re-claim so the assertion below can only pass if
      // the re-claim itself drove a NEW acquisition, not just the original one.
      const acquisitionsBeforeReclaim = resolve.mock.calls.length;

      residency._claim(canonical(TypeA, 'a.png'), scope);
      await new Promise(r => setTimeout(r, 0));

      expect(resolve.mock.calls.length).toBeGreaterThan(acquisitionsBeforeReclaim);
      // The SAME handle heals in place: eviction re-armed it to 'loading' (not
      // 'failed'), so the re-fetch's arrival goes straight to fill(), and the
      // healed handle becomes the resident resource again.
      expect(adapter.fill).toHaveBeenCalledWith(handle, 'decoded');
      expect(residency._peekResource(canonical(TypeA, 'a.png').key)).toBe(handle);
    });

    test('claim then release at refcount 0 disposes and frees a stored value asset', () => {
      const { residency, typeRegistry, canonical } = createResidency();
      const dispose = vi.fn();
      installTypeA(typeRegistry, { dispose });

      const scope = createScope(residency, 'scope', 'scope');
      const key = canonical(TypeA, 'a.json').key;
      const ref = residency._getRef(canonical(TypeA, 'a.json'));
      residency._claim(canonical(TypeA, 'a.json'), scope);

      const resource = { hp: 3 };
      residency._storeResource(canonical(TypeA, 'a.json'), resource);

      expect(residency._peekResource(canonical(TypeA, 'a.json').key)).toBe(resource);
      expect(ref.state).toBe('ready');

      residency._release(key, scope);

      // The bound handler's per-resource teardown ran on the exact payload...
      expect(dispose).toHaveBeenCalledWith(resource);
      // ...the payload left the resident store...
      expect(residency._peekResource(canonical(TypeA, 'a.json').key)).toBeNull();
      // ...and the ref was re-armed in place, so it neither hands out nor pins
      // the value that was just disposed.
      expect(ref.state).toBe('loading');
      expect(() => ref.value).toThrow("'loading'");
    });

    test('a value asset whose handler implements no dispose is still freed at refcount 0', () => {
      const { residency, typeRegistry, canonical } = createResidency();
      installTypeA(typeRegistry);

      const scope = createScope(residency, 'scope', 'scope');
      const key = canonical(TypeA, 'a.json').key;
      residency._claim(canonical(TypeA, 'a.json'), scope);
      residency._storeResource(canonical(TypeA, 'a.json'), { hp: 3 });

      expect(() => residency._release(key, scope)).not.toThrow();
      expect(residency._peekResource(canonical(TypeA, 'a.json').key)).toBeNull();
    });

    test('claim on an evicted value key re-drives the fetch and heals the same ref', async () => {
      const { residency, typeRegistry, canonical } = createResidency({ cache: createFakeCache(() => 'decoded').cache });
      installTypeA(typeRegistry);

      const scope = createScope(residency, 'scope', 'scope');
      const key = canonical(TypeA, 'a.json').key;
      const ref = residency._getRef(canonical(TypeA, 'a.json'));
      residency._claim(canonical(TypeA, 'a.json'), scope);

      await new Promise(r => setTimeout(r, 0));
      expect(ref.state).toBe('ready');

      residency._release(key, scope);
      expect(residency._peekResource(canonical(TypeA, 'a.json').key)).toBeNull();

      residency._claim(canonical(TypeA, 'a.json'), scope);
      await new Promise(r => setTimeout(r, 0));

      // Same ref identity, healed in place from a fresh fetch.
      expect(residency._getRef(canonical(TypeA, 'a.json'))).toBe(ref);
      expect(ref.state).toBe('ready');
      expect(ref.value).toBe('decoded');
      expect(residency._peekResource(canonical(TypeA, 'a.json').key)).toBe('decoded');
    });

    test('releaseScope releases every key held under that scope', () => {
      const { residency, typeRegistry, canonical } = createResidency();
      const adapter = createFakeSeamlessAdapter();
      installTypeA(typeRegistry, { leaf: adapter });

      const scope = createScope(residency, 'scope', 'scope');
      const keyA = canonical(TypeA, 'a.png').key;
      const keyB = canonical(TypeA, 'b.png').key;

      residency._claim(canonical(TypeA, 'a.png'), scope);
      residency._claim(canonical(TypeA, 'b.png'), scope);
      residency._storeResource(canonical(TypeA, 'a.png'), {});
      residency._storeResource(canonical(TypeA, 'b.png'), {});

      residency._releaseScope(scope);

      expect(residency._peekResource(canonical(TypeA, 'a.png').key)).toBeNull();
      expect(residency._peekResource(canonical(TypeA, 'b.png').key)).toBeNull();
    });
  });

  describe('_storeResource — multi-handle fill and free-on-arrival', () => {
    test('fills every deferred handle registered for the key from one decode (multi-handle fill)', () => {
      const { residency, typeRegistry, onLoaded, canonical } = createResidency();
      const adapter = createFakeSeamlessAdapter();
      installTypeA(typeRegistry, { leaf: adapter });

      const key = canonical(TypeA, 'a.png').key;
      const handleA = residency._getSeamless(canonical(TypeA, 'a.png'), adapter);
      const handleB = {};
      const deferred = (residency as unknown as { _deferred: Map<string, { readonly handles: WeakHandleSet }> })._deferred.get(key)!;
      residency._addDeferredHandle(key, deferred, handleB);

      const donor = { decoded: true };
      const stored = residency._storeResource(canonical(TypeA, 'a.png'), donor);

      expect(stored).toBe(handleA);
      expect(adapter.fill).toHaveBeenCalledWith(handleB, donor);
      // The signals boundary - onLoaded dispatches with the REPRESENTATIVE handle
      // (handleA), the same value _storeResource returned above, not the raw donor.
      expect(onLoaded.dispatchIsolated).toHaveBeenCalledWith(expect.any(Function), TypeA, 'a.png', handleA);
    });

    test('free-on-arrival: a key whose last claim released mid-fetch evicts immediately once the fetch lands', () => {
      const { residency, typeRegistry, canonical } = createResidency();
      const adapter = createFakeSeamlessAdapter();
      installTypeA(typeRegistry, { leaf: adapter });

      const scope = createScope(residency, 'scope', 'scope');
      const key = canonical(TypeA, 'a.png').key;
      residency._getSeamless(canonical(TypeA, 'a.png'), adapter);
      residency._claim(canonical(TypeA, 'a.png'), scope);
      residency._release(key, scope); // releases while "in flight" (nothing stored yet)

      residency._storeResource(canonical(TypeA, 'a.png'), {});

      // The fill settled .loaded (asset WAS complete), but since no claim exists, it's evicted on arrival.
      expect(residency._peekResource(canonical(TypeA, 'a.png').key)).toBeNull();
    });

    test('a key unloaded mid-fetch (_preventStoreKeys) fails its deferred handles instead of storing', () => {
      const { residency, typeRegistry, canonical } = createResidency();
      const adapter = createFakeSeamlessAdapter();
      installTypeA(typeRegistry, { leaf: adapter });

      const handle = residency._getSeamless(canonical(TypeA, 'a.png'), adapter);
      residency._unloadOne(canonical(TypeA, 'a.png')); // marks in-flight prevent-store, since nothing is stored yet but a deferred entry exists

      residency._storeResource(canonical(TypeA, 'a.png'), {});

      expect(adapter.fail).toHaveBeenCalledWith(handle, expect.any(Error));
      expect(residency._peekResource(canonical(TypeA, 'a.png').key)).toBeNull();
    });

    test('a resource built for a key unloaded mid-fetch is disposed, not just dropped', () => {
      const dispose = vi.fn();
      const { residency, typeRegistry, canonical } = createResidency();
      const adapter = createFakeSeamlessAdapter();
      installTypeA(typeRegistry, { leaf: adapter, dispose });

      const resource = {};

      residency._getSeamless(canonical(TypeA, 'a.png'), adapter);
      residency._unloadOne(canonical(TypeA, 'a.png'));

      residency._storeResource(canonical(TypeA, 'a.png'), resource);

      // Nothing becomes resident on this path, so the factory's teardown is the
      // only thing that can free a media element or a GPU upload it built.
      expect(dispose).toHaveBeenCalledWith(resource);
    });

    test('a rejected fetch dispatches onError with the failing type/alias/error (signals boundary)', async () => {
      const { cache, resolve } = createFakeCache();
      resolve.mockRejectedValueOnce(new Error('network down'));
      const { residency, typeRegistry, onError, canonical } = createResidency({ cache });
      const adapter = createFakeSeamlessAdapter();
      installTypeA(typeRegistry, { leaf: adapter });

      residency._getSeamless(canonical(TypeA, 'fail.png'), adapter);
      await new Promise(r => setTimeout(r, 0));

      expect(onError.dispatchIsolated).toHaveBeenCalledWith(expect.any(Function), TypeA, 'fail.png', expect.any(Error));
    });
  });

  describe('background queue', () => {
    test('enqueueing a background fetch does not scan the entries already queued', () => {
      const { residency, typeRegistry, canonical } = createResidency({ concurrency: 0 });
      installTypeA(typeRegistry);
      let queuedKeyReads = 0;

      for (let i = 0; i < 50; i++) {
        const asset = canonical(TypeA, `entry-${i}.png`);
        residency._enqueueBackgroundFetch(
          {
            ...asset,
            get key() {
              queuedKeyReads++;

              return asset.key;
            },
          },
          undefined,
        );
      }

      queuedKeyReads = 0;
      residency._enqueueBackgroundFetch(canonical(TypeA, 'new.png'), undefined);

      expect(queuedKeyReads).toBe(0);
    });

    test('enqueueBackgroundFetch defers the fetch until drained by awaitBackground', async () => {
      const contexts: Array<CacheContext<unknown>> = [];
      const { cache } = createFakeCache(context => (contexts.push(context), 'bg-value'));
      const { residency, typeRegistry, onProgress, canonical } = createResidency({ cache });
      installTypeA(typeRegistry);

      residency._enqueueBackgroundFetch(canonical(TypeA, 'bg.png'), undefined);
      await residency.awaitBackground();

      expect(contexts).toHaveLength(1);
      expect(residency._peekResource(canonical(TypeA, 'bg.png').key)).toBe('bg-value');
      // The signals boundary - onProgress dispatches the (loaded, total) counts as
      // the single queued entry completes.
      expect(onProgress.dispatchIsolated).toHaveBeenCalledWith(expect.any(Function), 1, 1);
    });

    test('a direct claim on a queued key boosts it out of the background queue immediately', async () => {
      const contexts: Array<CacheContext<unknown>> = [];
      const { cache } = createFakeCache(context => (contexts.push(context), 'boosted-value'));
      const { residency, typeRegistry, canonical } = createResidency({ cache, concurrency: 0 });
      installTypeA(typeRegistry);

      residency._enqueueBackgroundFetch(canonical(TypeA, 'boost.png'), undefined);
      expect(contexts).toHaveLength(0); // concurrency 0: nothing started yet

      await residency._loadSingle(canonical(TypeA, 'boost.png'));

      expect(contexts).toHaveLength(1);
    });

    test('every concurrent awaitBackground() caller settles, not just the last one', async () => {
      const { cache } = createFakeCache(() => 'bg-value');
      const { residency, typeRegistry, canonical } = createResidency({ cache, concurrency: 0 });
      installTypeA(typeRegistry);

      residency._enqueueBackgroundFetch(canonical(TypeA, 'a.png'), undefined);
      residency._enqueueBackgroundFetch(canonical(TypeA, 'b.png'), undefined);

      residency.setConcurrency(2);

      // A loading screen and a scene preloader wait on the same drain; a single
      // resolver slot would strand whichever of them asked first.
      const first = residency.awaitBackground();
      const second = residency.awaitBackground();

      await expect(Promise.all([first, second])).resolves.toEqual([undefined, undefined]);
    });

    test('destroy settles every outstanding awaitBackground() caller', async () => {
      const { residency, typeRegistry, canonical } = createResidency({ concurrency: 0 });
      installTypeA(typeRegistry);

      residency._enqueueBackgroundFetch(canonical(TypeA, 'a.png'), undefined);

      const first = residency.awaitBackground();
      const second = residency.awaitBackground();

      residency.destroy();

      await expect(Promise.all([first, second])).resolves.toEqual([undefined, undefined]);
    });

    test('evicting the last queued entry settles awaitBackground() instead of stranding it', async () => {
      const { residency, typeRegistry, onProgress, canonical } = createResidency({ concurrency: 0 });
      installTypeA(typeRegistry);

      const scope = createScope(residency, 'scope', 'scope');
      const asset = canonical(TypeA, 'bg.png');

      residency._claim(asset, scope);
      residency._enqueueBackgroundFetch(asset, undefined);

      const pending = residency.awaitBackground();

      // The scene owning the prefetch tears down: the queue empties without the
      // entry ever completing, which is the only way it can leave the queue.
      residency._release(asset.key, scope);

      await expect(pending).resolves.toBeUndefined();
      expect(onProgress.dispatchIsolated).toHaveBeenLastCalledWith(expect.any(Function), 0, 0);
    });

    test('setConcurrency changes how many entries drain concurrently', async () => {
      const contexts: Array<CacheContext<unknown>> = [];
      const { cache } = createFakeCache(context => (contexts.push(context), 'value'));
      const { residency, typeRegistry, canonical } = createResidency({ cache, concurrency: 0 });
      installTypeA(typeRegistry);

      residency._enqueueBackgroundFetch(canonical(TypeA, 'a.png'), undefined);
      residency._enqueueBackgroundFetch(canonical(TypeA, 'b.png'), undefined);
      expect(contexts).toHaveLength(0); // concurrency 0: nothing can drain yet

      residency.setConcurrency(2);
      await residency.awaitBackground();

      expect(contexts).toHaveLength(2);
    });
  });

  describe('unload / unloadAll', () => {
    test('_unloadOne removes a stored resource and forgets its claim bookkeeping', () => {
      const { residency, typeRegistry, canonical } = createResidency();
      residency._storeResource(canonical(TypeA, 'a.png'), 'value');
      residency._claim(canonical(TypeA, 'a.png'), createScope(residency, 'scope'));

      residency._unloadOne(canonical(TypeA, 'a.png'));

      expect(residency._peekResource(canonical(TypeA, 'a.png').key)).toBeNull();
    });

    test('unloadAll(type) clears only that type', () => {
      const { residency, canonical } = createResidency();
      class TypeB {}
      residency._storeResource(canonical(TypeA, 'a.png'), 'a');
      residency._storeResource(canonical(TypeB, 'b.png'), 'b');

      residency.unloadAll(TypeA);

      expect(residency._peekResource(canonical(TypeA, 'a.png').key)).toBeNull();
      expect(residency._peekResource(canonical(TypeB, 'b.png').key)).toBe('b');
    });

    test('unloadAll() with no argument clears everything', () => {
      const { residency, canonical } = createResidency();
      residency._storeResource(canonical(TypeA, 'a.png'), 'a');

      residency.unloadAll();

      expect(residency._peekResource(canonical(TypeA, 'a.png').key)).toBeNull();
    });
  });

  describe('read accessors', () => {
    test('_keyFor returns the (type, source) an object resource was first stored under', () => {
      const { residency, canonical } = createResidency();
      const value = {};
      residency._storeResource(canonical(TypeA, 'a.png'), value);

      expect(residency._keyFor(value)).toEqual({ type: TypeA, source: 'a.png' });
      expect(residency._keyFor({})).toBeNull();
    });

    test('two spellings of one source share a single canonical key, fetch and resident entry', async () => {
      const { cache, resolve } = createFakeCache(() => 'v');
      const { residency, typeRegistry, canonical } = createResidency({ cache });
      installTypeA(typeRegistry);

      const [direct, viaDotSegments] = await Promise.all([
        residency._loadSingle(canonical(TypeA, 'a.png')),
        residency._loadSingle(canonical(TypeA, './sub/../a.png')),
      ]);

      expect(direct).toBe('v');
      expect(viaDotSegments).toBe('v');
      expect(resolve).toHaveBeenCalledTimes(1);
      expect(canonical(TypeA, './sub/../a.png').key).toBe(canonical(TypeA, 'a.png').key);
    });

    test('_loadSingle rejects with a clear error when no type is installed for the token', async () => {
      const { residency, canonical } = createResidency();

      await expect(residency._loadSingle(canonical(TypeA, 'a.png'))).rejects.toThrow(/No asset type is installed for TypeA/);
    });

    test('_loadSingle acquires under the type own namespace', async () => {
      const contexts: Array<CacheContext<unknown>> = [];
      const { cache } = createFakeCache(context => (contexts.push(context), 'ns-value'));
      const { residency, typeRegistry, canonical } = createResidency({ cache });

      installTypeA(typeRegistry);

      const result = await residency._loadSingle(canonical(TypeA, 'a.png'));

      expect(contexts[0]?.namespace).toBe('typeA');
      expect(result).toBe('ns-value');
    });

    test('_getHandleKey resolves a deferred handle back to its resource key', () => {
      const { residency, typeRegistry, canonical } = createResidency();
      const adapter = createFakeSeamlessAdapter();
      installTypeA(typeRegistry, { leaf: adapter });

      const handle = residency._getSeamless(canonical(TypeA, 'a.png'), adapter) as object;

      expect(residency._getHandleKey(handle)).toBe(canonical(TypeA, 'a.png').key);
      expect(residency._getHandleKey({})).toBeUndefined();
    });
  });

  test('destroy continues failing pending handles after an adapter failure and clears tracking', () => {
    const cache = createFakeCache(() => new Promise(() => {})).cache;
    const { residency, typeRegistry, canonical } = createResidency({ cache });
    const adapter = createFakeSeamlessAdapter();
    installTypeA(typeRegistry, { leaf: adapter });
    const asset = canonical(TypeA, 'pending.png');
    residency._getSeamless(asset, adapter);
    const second = adapter.createPlaceholder() as object;
    const entry = (residency as unknown as { _deferred: Map<string, { handles: WeakHandleSet }> })._deferred.get(asset.key)!;
    residency._addDeferredHandle(asset.key, entry, second);
    const failure = new Error('adapter failed');
    vi.mocked(adapter.fail).mockImplementationOnce(() => {
      throw failure;
    });

    expect(() => residency.destroy()).toThrow(failure);
    expect(adapter.stateOf(second)).toBe('failed');
    expect(residency._inspect()).toEqual([]);
  });

  test('destroy retires ready seamless handles and fails their new readiness cycle', async () => {
    const { residency, typeRegistry, canonical } = createResidency();
    const adapter = createFakeSeamlessAdapter();
    installTypeA(typeRegistry, { leaf: adapter });
    const asset = canonical(TypeA, 'ready.png');
    const handle = residency._getSeamless(asset, adapter);
    residency._claim(asset, createScope(residency, 'scope'));
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(adapter.stateOf(handle)).toBe('ready');
    residency.destroy();
    expect(adapter.stateOf(handle)).toBe('failed');
    expect(adapter.evict).toHaveBeenCalledWith(handle);
    expect(adapter.fail).toHaveBeenCalledWith(handle, expect.objectContaining({ name: 'AbortError' }));
  });

  test.each(['begin', 'evict', 'fail'] as const)('destroy finishes sibling retirement after adapter %s throws', async operation => {
    const { residency, typeRegistry, canonical } = createResidency();
    const adapter = createFakeSeamlessAdapter();
    const dispose = vi.fn();
    installTypeA(typeRegistry, { leaf: adapter, dispose });
    const asset = canonical(TypeA, 'ready.png');
    const first = residency._getSeamless(asset, adapter);
    const second = adapter.createPlaceholder() as object;
    const entry = (residency as unknown as { _deferred: Map<string, { handles: WeakHandleSet }> })._deferred.get(asset.key)!;
    residency._addDeferredHandle(asset.key, entry, second);
    residency._claim(asset, createScope(residency, 'scope'));
    await residency._loadSingle(asset);
    const failure = new Error(`adapter ${operation} failed`);
    vi.mocked(adapter[operation]).mockImplementationOnce(() => {
      throw failure;
    });

    expect(() => residency.destroy()).toThrow(failure);
    expect(dispose).toHaveBeenCalledExactlyOnceWith(first);
    expect(adapter.evict).toHaveBeenCalledWith(second);
    expect(adapter.fail).toHaveBeenCalledWith(second, expect.objectContaining({ name: 'AbortError' }));
    expect(adapter.stateOf(second)).toBe('failed');
    expect(residency._inspect()).toEqual([]);
  });

  test('destroy disposes later resources in a scope when a pending handle adapter throws', async () => {
    const cache = createFakeCache(context => (context.sourceKey.includes('pending.png') ? new Promise(() => {}) : 'ready')).cache;
    const { residency, typeRegistry, canonical } = createResidency({ cache });
    const adapter = createFakeSeamlessAdapter();
    const dispose = vi.fn();
    installTypeA(typeRegistry, { leaf: adapter, dispose });
    const scope = createScope(residency, 'scope');
    const pending = canonical(TypeA, 'pending.png');
    const ready = canonical(TypeA, 'ready.png');
    residency._getSeamless(pending, adapter);
    residency._claim(pending, scope);
    const handle = residency._getSeamless(ready, adapter);
    residency._claim(ready, scope);
    await residency._loadSingle(ready);
    expect(adapter.stateOf(handle)).toBe('ready');
    const failure = new Error('pending adapter failed');
    vi.mocked(adapter.fail).mockImplementationOnce(() => {
      throw failure;
    });

    expect(() => residency.destroy()).toThrow(failure);
    expect(dispose).toHaveBeenCalledExactlyOnceWith(handle);
    expect(residency._inspect()).toEqual([]);
  });

  test.each([false, true])('destroy preserves settled promises and retires resident ref values (failed=%s)', async failed => {
    const cache = createFakeCache().cache;
    const { residency, typeRegistry, canonical } = createResidency({ cache });
    installTypeA(typeRegistry);
    const failure = new Error('load failed');

    if (failed) {
      vi.spyOn(cache, 'resolve').mockRejectedValue(failure);
    }

    const ref = residency._getRef(canonical(TypeA, 'settled.txt'));
    const readiness = ref.loaded;
    await readiness.catch(() => undefined);
    const settledError = ref.error;
    residency.destroy();
    expect(ref.state).toBe('failed');
    expect(() => ref.value).toThrow();

    if (failed) {
      expect(ref.error).toBe(settledError);
      expect(ref.loaded).toBe(readiness);
      await expect(readiness).rejects.toBe(settledError);
    } else {
      expect(ref.loaded).not.toBe(readiness);
      await expect(ref.loaded).rejects.toMatchObject({ name: 'AbortError' });
      await expect(readiness).resolves.toBe('resolved');
    }
  });

  test('destroy() clears resident resources, in-flight tracking, claims, and the background queue', async () => {
    const { residency, typeRegistry, canonical } = createResidency({ concurrency: 0 });
    residency._storeResource(canonical(TypeA, 'a.png'), 'value');
    residency._claim(canonical(TypeA, 'a.png'), createScope(residency, 'scope'));
    residency._enqueueBackgroundFetch(canonical(TypeA, 'queued.png'), undefined);

    residency.destroy();

    expect(residency._peekResource(canonical(TypeA, 'a.png').key)).toBeNull();
  });
});
