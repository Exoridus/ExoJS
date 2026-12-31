import type { AssetFactory, AssetFactoryContext } from '#assets/AssetFactory';
import { type AssetSourceCodec, binarySourceCodec, jsonSourceCodec, textSourceCodec } from '#assets/AssetSourceCodec';
import { AssetType } from '#assets/AssetType';
import { coreAssetTypes } from '#assets/coreAssetTypes';
import { AssetPack } from '#assets/exopack/AssetPack';
import type { AssetPackSource } from '#assets/exopack/AssetPackSource';
import { Loader, LoadPriority } from '#assets/Loader';
import { resolveSubAssetPath } from '#assets/utils';
import { materializeAssetTypes } from '#core/extensions/materialize';
import { ScaleModes } from '#rendering/types';

import { encodeAssetPack } from '../../packages/exojs-build/src/assetPack';
import { testAssetType } from './test-asset-type';

interface TestPackEntry {
  readonly key: string;
  readonly type: string;
  readonly format: string;
  readonly size: number;
  readonly hash: string;
  readonly dependencies: readonly string[];
  readonly options?: unknown;
}

const bytes = (value: string): Uint8Array<ArrayBuffer> => new TextEncoder().encode(value);

const testPack = (contents: Readonly<Record<string, string>>, metadata: Partial<TestPackEntry> = {}) => {
  const records = new Map(
    Object.entries(contents).map(([key, value]) => [
      key,
      { key, type: 'text', format: 'txt', size: bytes(value).byteLength, hash: '', dependencies: [], ...metadata } satisfies TestPackEntry,
    ]),
  );
  const fake = {
    open: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
    keys: vi.fn(() => records.keys()),
    get count() {
      return records.size;
    },
    get entries(): never {
      throw new Error('Mount must not materialize the complete entry index.');
    },
    entry: vi.fn((key: string) => records.get(key)),
    prefetch: vi.fn(async (keys: Iterable<string>, options?: { signal?: AbortSignal; priority?: number }): Promise<void> => {
      options?.signal?.throwIfAborted();

      for (const key of keys) {
        if (!records.has(key)) {
          throw new Error(`Missing packed asset ${key}.`);
        }
      }
    }),
    read: vi.fn(async (key: string, options?: { signal?: AbortSignal }): Promise<Uint8Array<ArrayBuffer>> => {
      options?.signal?.throwIfAborted();
      const value = contents[key];

      if (value === undefined) {
        throw new Error(`Missing packed asset ${key}.`);
      }

      return bytes(value);
    }),
  };

  return fake as typeof fake & AssetPack;
};

const createLoader = (basePath = '/assets/'): Loader => {
  const loader = new Loader({ basePath });
  materializeAssetTypes(loader, coreAssetTypes);

  return loader;
};

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((settle, fail) => {
    resolve = settle;
    reject = fail;
  });

  return { promise, resolve, reject };
};

const heldMetadataPack = async () => {
  vi.stubGlobal('crypto', webcrypto);
  const contents = await encodeAssetPack([{ key: 'held.txt', type: 'text', bytes: bytes('held') }], { compression: 'none' });
  const header = deferred<void>();
  let sourceSignal: AbortSignal | undefined;
  const source = {
    byteLength: contents.byteLength,
    read: vi.fn<AssetPackSource['read']>(async (offset, length, signal) => {
      signal?.throwIfAborted();

      if (offset === 0) {
        sourceSignal = signal;
        await new Promise<void>((resolve, reject) => {
          const abort = (): void => {
            const reason: unknown = signal?.reason;
            reject(reason instanceof Error ? reason : new DOMException('Canceled test metadata read', 'AbortError'));
          };

          signal?.addEventListener('abort', abort, { once: true });
          void header.promise.then(resolve, reject).finally(() => signal?.removeEventListener('abort', abort));
        });
      }

      signal?.throwIfAborted();

      return contents.subarray(offset, offset + length);
    }),
    close: vi.fn(),
  } satisfies AssetPackSource;

  return {
    pack: new AssetPack(source),
    source,
    release: () => header.resolve(),
    get signal() {
      return sourceSignal;
    },
  };
};

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response('loose')),
  );
});

afterEach(() => vi.unstubAllGlobals());

describe('ExoPack acquisition through Loader', () => {
  test('mount validates entry records without reading payloads; a request reads only its asset', async () => {
    const loader = createLoader();
    const pack = testPack({ 'first.txt': 'first', 'unused.txt': 'unused' });

    await loader.mount(pack);

    expect(pack.open).toHaveBeenCalledOnce();
    expect(pack.entry).toHaveBeenCalledTimes(2);
    expect(pack.read).not.toHaveBeenCalled();
    expect(loader.inspect()).toEqual([]);
    await expect(loader.load('first.txt')).resolves.toBe('first');
    expect(pack.read).toHaveBeenCalledOnce();
    expect(pack.read.mock.calls[0]?.[0]).toBe('first.txt');
    expect(fetch).not.toHaveBeenCalled();
    loader.destroy();
    expect(pack.close).not.toHaveBeenCalled();
  });

  test('descriptors, normalized handwritten paths and base-qualified paths share residency', async () => {
    const loader = createLoader();
    const pack = testPack({ 'data/value.json': '{"answer":42}' }, { type: 'json', format: 'json' });
    const descriptor = Object.freeze({ type: 'json', source: 'data/value.json' } as const);
    const before = loader.identify(descriptor);
    await loader.mount(pack);

    expect(loader.identify(descriptor)).toEqual(before);
    const values = await Promise.all([
      loader.load(descriptor),
      loader.load('./data/../data/value.json'),
      loader.load('/assets/data/value.json'),
    ]);

    expect(values[0]).toEqual({ answer: 42 });
    expect(values[1]).toBe(values[0]);
    expect(values[2]).toBe(values[0]);
    expect(pack.read).toHaveBeenCalledOnce();
    expect(loader.inspect()).toHaveLength(1);
    loader.destroy();
  });

  test('a previously loaded loose asset remains the same resource when its pack mounts', async () => {
    const loader = createLoader();
    vi.mocked(fetch).mockResolvedValue(new Response('{"origin":"loose"}'));
    const value = await loader.load('value.json');
    const pack = testPack({ 'value.json': '{"origin":"packed"}' }, { type: 'json', format: 'json' });

    await loader.mount(pack);
    expect(await loader.load('value.json')).toBe(value);
    expect(pack.read).not.toHaveBeenCalled();
    loader.destroy();
  });

  test('explicit types can interpret the stored bytes independently', async () => {
    const loader = createLoader();
    const pack = testPack({ 'same.json': '{"value":5}' }, { type: 'json', format: 'json' });
    await loader.mount(pack);

    expect(await loader.load('same.json')).toEqual({ value: 5 });
    expect(await loader.load({ type: 'text', source: 'same.json' })).toBe('{"value":5}');
    expect(loader.inspect()).toHaveLength(2);
    loader.destroy();
  });

  test('equal bytes under distinct logical keys remain distinct resources', async () => {
    const loader = createLoader();
    const pack = testPack({ 'a.json': '{}', 'b.json': '{}' }, { type: 'json', format: 'json' });
    await loader.mount(pack);

    const a = await loader.load('a.json');
    const b = await loader.load('b.json');
    expect(a).toEqual(b);
    expect(a).not.toBe(b);
    expect(loader.inspect()).toHaveLength(2);
    loader.destroy();
  });

  test.each(['assets/#ignored/', 'https://cdn.example/content/#ignored/'])(
    'rejects fragment-bearing mount base %s before opening without changing loose loading',
    async basePath => {
      const loader = createLoader(basePath);
      const pack = testPack({ 'a.json': '{"id":"a"}', 'b.json': '{"id":"b"}' }, { type: 'json', format: 'json' });

      await expect(loader.mount(pack)).rejects.toThrow(/base path.*fragment/iu);
      await expect(loader.mount(pack, { collision: 'replace' })).rejects.toThrow(/base path.*fragment/iu);
      expect(pack.open).not.toHaveBeenCalled();
      expect(pack.keys).not.toHaveBeenCalled();
      expect(pack.read).not.toHaveBeenCalled();
      expect(loader.inspect()).toEqual([]);
      expect(loader.unmount(pack)).toBe(false);
      expect(loader.basePath).toBe(basePath);
      await expect(loader.load('loose.txt')).resolves.toBe('loose');

      loader.basePath = '/assets/';
      await loader.mount(pack);
      await expect(loader.load('a.json')).resolves.toEqual({ id: 'a' });
      await expect(loader.load('b.json')).resolves.toEqual({ id: 'b' });
      expect(pack.open).toHaveBeenCalledOnce();
      loader.destroy();
    },
  );

  test('a percent-encoded hash in the mount base remains a valid path segment', async () => {
    const loader = createLoader('assets/%23section/');
    const pack = testPack({ 'a.json': '{"id":"a"}', 'b.json': '{"id":"b"}' }, { type: 'json', format: 'json' });

    await loader.mount(pack);
    await expect(loader.load('a.json')).resolves.toEqual({ id: 'a' });
    await expect(loader.load('b.json')).resolves.toEqual({ id: 'b' });
    loader.destroy();
  });

  test('physical format metadata is independent of the logical extension', async () => {
    const loader = createLoader();
    const contexts: Array<{ source: string; format: string | undefined }> = [];
    const type = testAssetType({
      id: 'cooked',
      codec: {
        ...textSourceCodec,
        decode: async (stored, context) => `${context.format}:${String(stored)}`,
      },
      create: async (value, context) => {
        contexts.push({ source: context.source, format: context.format });

        return value;
      },
    });
    loader._installAssetTypes([type]);
    const pack = testPack({ 'player.png': 'cooked bytes' }, { type: 'cooked', format: 'ktx2' });
    await loader.mount(pack);

    await expect(loader.load('player.png')).resolves.toBe('ktx2:cooked bytes');
    expect(contexts).toEqual([{ source: 'player.png', format: 'ktx2' }]);
    loader.destroy();
  });

  test('a subview is handed to byte codecs without exposing neighboring bytes', async () => {
    const loader = createLoader();
    const pack = testPack({ 'slice.bin': 'unused' }, { type: 'binary', format: 'bin' });
    pack.read.mockResolvedValue(new Uint8Array([99, 1, 2, 3, 88]).subarray(1, 4));
    await loader.mount(pack);

    expect(new Uint8Array(await loader.load('slice.bin'))).toEqual(new Uint8Array([1, 2, 3]));
    loader.destroy();
  });

  test('whole owned buffers avoid a redundant copy before the existing codec', async () => {
    const loader = createLoader();
    const pack = testPack({ 'whole.bin': 'unused' }, { type: 'binary', format: 'bin' });
    const payload = new Uint8Array([1, 2, 3]);
    pack.read.mockResolvedValue(payload);
    await loader.mount(pack);

    expect(await loader.load('whole.bin')).toBe(payload.buffer);
    loader.destroy();
  });

  test('mount and a patch collision fail atomically without replacing earlier content', async () => {
    const loader = createLoader();
    const first = testPack({ 'shared.txt': 'base' });
    const second = testPack({ 'fresh.txt': 'new', 'shared.txt': 'patch' });
    await loader.mount(first);
    await expect(loader.mount(second)).rejects.toThrow(/collision|already mounted|duplicate/i);

    expect(await loader.load('shared.txt')).toBe('base');
    expect(await loader.load('fresh.txt')).toBe('loose');
    expect(second.read).not.toHaveBeenCalled();
    loader.destroy();
  });

  test('replacement changes future acquisition while unmount restores the earlier provider', async () => {
    const loader = createLoader();
    const scope = loader.createScope();
    const base = testPack({ 'shared.txt': 'base' });
    const patch = testPack({ 'shared.txt': 'patch' });
    await loader.mount(base);
    expect(await scope.load('shared.txt')).toBe('base');
    await loader.mount(patch, { collision: 'replace' });
    expect(await scope.load('shared.txt')).toBe('base');
    scope.release('shared.txt');
    expect(await scope.load('shared.txt')).toBe('patch');
    scope.release('shared.txt');
    expect(loader.unmount(patch)).toBe(true);
    expect(await scope.load('shared.txt')).toBe('base');
    expect(loader.unmount(patch)).toBe(false);
    loader.destroy();
  });

  test('removing a shadowed pack never resurrects it when the patch is unmounted', async () => {
    const loader = createLoader();
    const base = testPack({ 'shared.txt': 'base' });
    const patch = testPack({ 'shared.txt': 'patch' });
    await loader.mount(base);
    await loader.mount(patch, { collision: 'replace' });
    loader.unmount(base);
    loader.unmount(patch);

    expect(await loader.load('shared.txt')).toBe('loose');
    loader.destroy();
  });

  test('a failed index authentication registers no source and never reads a payload', async () => {
    const loader = createLoader();
    const pack = testPack({ 'value.txt': 'protected' });
    pack.open.mockRejectedValue(new Error('Invalid index signature'));

    await expect(loader.mount(pack)).rejects.toThrow('Invalid index signature');
    expect(pack.keys).not.toHaveBeenCalled();
    expect(pack.read).not.toHaveBeenCalled();
    expect(loader.inspect()).toEqual([]);
    loader.destroy();
  });

  test('authentication and acquisition failures never retry through the loose network', async () => {
    const loader = createLoader();
    const pack = testPack({ 'protected.txt': 'protected' });
    pack.read.mockRejectedValue(new Error('AES-GCM authentication failed'));
    await loader.mount(pack);

    await expect(loader.load('protected.txt')).rejects.toThrow('AES-GCM authentication failed');
    expect(fetch).not.toHaveBeenCalled();
    loader.destroy();
  });

  test('a pack can be borrowed by multiple loaders without sharing ownership or closing the source', async () => {
    const first = createLoader();
    const second = createLoader();
    const pack = testPack({ 'data.json': '{}' }, { type: 'json', format: 'json' });
    await Promise.all([first.mount(pack), second.mount(pack)]);

    const a = await first.load('data.json');
    const b = await second.load('data.json');
    expect(a).not.toBe(b);
    first.unmount(pack);
    first.destroy();
    expect(await second.load('data.json')).toBe(b);
    expect(pack.close).not.toHaveBeenCalled();
    second.destroy();
    expect(pack.close).not.toHaveBeenCalled();
  });

  test('concurrent mounts of one pack share opening and cancelled mounts never register later', async () => {
    const loader = createLoader();
    const pack = testPack({ 'later.txt': 'packed' });
    const gate = deferred<void>();
    pack.open.mockImplementation(() => gate.promise);
    const first = loader.mount(pack);
    const second = loader.mount(pack);
    await Promise.resolve();
    expect(pack.open).toHaveBeenCalledOnce();
    expect(loader.unmount(pack)).toBe(true);
    const finished = Promise.allSettled([first, second]);
    gate.resolve();

    const results = await finished;
    expect(results.map(result => result.status)).toEqual(['rejected', 'rejected']);
    expect(await loader.load('later.txt')).toBe('loose');
    loader.destroy();
  });

  test('unmounting stalled metadata releases a following mount without canceling another borrower', async () => {
    const held = await heldMetadataPack();
    const loader = createLoader();
    const borrower = createLoader();
    const ready = testPack({ 'ready.txt': 'ready' });
    const first = loader.mount(held.pack);
    const following = loader.mount(ready);
    const retained = borrower.mount(held.pack);
    const settled = Promise.allSettled([first, following, retained]);

    try {
      await vi.waitFor(() => expect(held.source.read).toHaveBeenCalledOnce());
      expect(ready.open).not.toHaveBeenCalled();
      expect(loader.unmount(held.pack)).toBe(true);
      await vi.waitFor(() => expect(ready.open).toHaveBeenCalledOnce());
      await expect(first).rejects.toMatchObject({ name: 'AbortError' });
      await following;
      await expect(loader.load('ready.txt')).resolves.toBe('ready');
      expect(held.signal?.aborted).toBe(false);
      expect(held.source.close).not.toHaveBeenCalled();
      expect(loader.unmount(held.pack)).toBe(false);

      held.release();
      await retained;
      await expect(borrower.load('held.txt')).resolves.toBe('held');
      expect(loader.unmount(held.pack)).toBe(false);
    } finally {
      held.release();
      loader.destroy();
      borrower.destroy();
      await settled;
      await held.pack.close();
    }
  });

  test('destroying a loader cancels its stalled mount while the shared pack remains open for another borrower', async () => {
    const held = await heldMetadataPack();
    const loader = createLoader();
    const borrower = createLoader();
    let failure: unknown;
    const first = loader.mount(held.pack).catch((error: unknown) => {
      failure = error;
    });
    const retained = borrower.mount(held.pack);
    const settled = Promise.allSettled([first, retained]);

    try {
      await vi.waitFor(() => expect(held.source.read).toHaveBeenCalledOnce());
      loader.destroy();
      await vi.waitFor(() => expect(failure).toMatchObject({ name: 'AbortError' }));
      expect(held.signal?.aborted).toBe(false);
      expect(held.source.close).not.toHaveBeenCalled();
      held.release();
      await retained;
      await expect(borrower.load('held.txt')).resolves.toBe('held');
    } finally {
      held.release();
      loader.destroy();
      borrower.destroy();
      await settled;
      await held.pack.close();
    }
  });

  test('loader destruction during index acquisition cannot leave a registered mount', async () => {
    const loader = createLoader();
    const pack = testPack({ 'later.txt': 'packed' });
    const gate = deferred<void>();
    pack.open.mockImplementation(() => gate.promise);
    const pending = loader.mount(pack);
    await Promise.resolve();
    loader.destroy();
    const failed = Promise.allSettled([pending]);
    gate.resolve();

    expect(await failed).toMatchObject([{ status: 'rejected', reason: { name: 'AbortError' } }]);
    expect(pack.close).not.toHaveBeenCalled();
  });

  test('unmount preserves an acquired resource and its existing ownership claims', async () => {
    const loader = createLoader();
    const a = loader.createScope();
    const b = loader.createScope();
    const dispose = vi.fn();
    const type = testAssetType({ id: 'owned', extensions: ['owned'], create: async value => ({ value }), dispose });
    loader._installAssetTypes([type]);
    const pack = testPack({ 'resource.owned': 'owned' }, { type: 'owned', format: 'owned' });
    await loader.mount(pack);
    const descriptor = { type, source: 'resource.owned' };
    const value = await a.load(descriptor);
    expect(await b.load(descriptor)).toBe(value);
    loader.unmount(pack);
    expect(dispose).not.toHaveBeenCalled();
    a.destroy();
    expect(dispose).not.toHaveBeenCalled();
    b.destroy();
    expect(dispose).toHaveBeenCalledExactlyOnceWith(value);
    loader.destroy();
  });

  test('unmount during acquisition preserves that captured read without a network downgrade', async () => {
    const loader = createLoader();
    const pack = testPack({ 'pending.txt': 'packed' });
    const gate = deferred<Uint8Array<ArrayBuffer>>();
    pack.read.mockImplementation(() => gate.promise);
    await loader.mount(pack);
    const pending = loader.load('pending.txt');
    loader.unmount(pack);
    gate.resolve(bytes('packed'));

    await expect(pending).resolves.toBe('packed');
    expect(fetch).not.toHaveBeenCalled();
    loader.destroy();
  });

  test('scope cancellation reaches the packed read only after the final owner withdraws', async () => {
    const loader = createLoader();
    const pack = testPack({ 'pending.txt': 'packed' });
    const gate = deferred<Uint8Array<ArrayBuffer>>();
    let signal: AbortSignal | undefined;
    pack.read.mockImplementation(async (_key, options) => {
      signal = options?.signal;

      return gate.promise;
    });
    await loader.mount(pack);
    const first = loader.createScope();
    const second = loader.createScope();
    const a = first.load('pending.txt');
    const b = second.load('pending.txt');
    const settled = Promise.allSettled([a, b]);
    first.destroy();
    expect(signal?.aborted).toBe(false);
    second.destroy();
    expect(signal?.aborted).toBe(true);
    gate.resolve(bytes('packed'));

    expect((await settled).map(result => result.status)).toEqual(['rejected', 'rejected']);
    expect(loader.inspect()).toEqual([]);
    loader.destroy();
  });

  test('a derived map delegates its packed document to a byte-backed dependency exactly once', async () => {
    class DerivedMap extends AssetType<void, string> {
      public readonly id = 'derivedMap';

      public override unacquiredSource(): { source: void } {
        return { source: undefined };
      }

      public createFactory(): AssetFactory<void, string> {
        return {
          reload: {
            prepare() {
              throw new Error('Stale dependencies must fail before publication.');
            },
          },
          async create(_, context) {
            const document = await context.dependencies.load({ type: 'text', source: context.source });

            return document.toUpperCase();
          },
        };
      }
    }

    const loader = createLoader();
    const pack = testPack({ 'level.map': 'forest', 'other.map': 'desert' }, { type: 'derivedMap' });
    await loader.mount(pack);
    const descriptor = { type: DerivedMap, source: 'level.map' };

    try {
      expect(await loader.load(descriptor)).toBe('FOREST');
      expect(await loader.load({ type: 'text', source: descriptor.source })).toBe('forest');
      expect(pack.read).toHaveBeenCalledOnce();
      loader.variants.define('logical.map', [{ source: 'other.map' }]);
      loader.variants.define('other.map', [{ source: 'loose.map' }]);
      await expect(loader.load({ type: DerivedMap, source: 'logical.map' })).rejects.toThrow(/captured pack/);
      loader.unmount(pack);
      await expect(loader.reload(descriptor)).rejects.toThrow(/captured pack/);
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      loader.destroy();
    }
  });

  test('a codec-less URL shortcut cannot substitute a URL for mounted bytes', async () => {
    class UrlOnly extends AssetType<string, string> {
      public readonly id = 'urlOnly';

      public override unacquiredSource(): { source: string } {
        return { source: 'https://remote.example/map' };
      }

      public createFactory(): AssetFactory<string, string> {
        return { create: async url => url };
      }
    }

    const loader = createLoader();
    const pack = testPack({ 'level.map': 'forest' }, { type: 'urlOnly' });
    await loader.mount(pack);

    try {
      await expect(loader.load({ type: UrlOnly, source: 'level.map' })).rejects.toThrow(/no source codec/);
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      loader.destroy();
    }
  });

  test('URL-owning types must use verified packed bytes rather than their unacquired shortcut', async () => {
    const loader = createLoader();
    const shortcut = vi.fn(() => ({ source: 'unprotected URL' }));
    const type = testAssetType({ id: 'media', unacquiredSource: shortcut, create: async value => value });
    loader._installAssetTypes([type]);
    const pack = testPack({ 'music.ogg': 'protected bytes' }, { type: 'media', format: 'ogg' });
    await loader.mount(pack);

    expect(await loader.load({ type, source: 'music.ogg' })).toBe('protected bytes');
    expect(shortcut).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    loader.destroy();
  });

  test('explicit remote URLs remain available beside logical pack paths', async () => {
    const loader = createLoader();
    const pack = testPack({ 'value.txt': 'packed' });
    await loader.mount(pack);

    expect(await loader.load('https://remote.example/value.txt')).toBe('loose');
    expect(await loader.load('value.txt')).toBe('packed');
    expect(fetch).toHaveBeenCalledOnce();
    loader.destroy();
  });

  test('pack resolution follows the base captured at mount while dependency scopes retain their original base', async () => {
    const loader = createLoader('/v1/');
    const pack = testPack({ 'value.txt': 'packed' });
    await loader.mount(pack);
    loader.basePath = '/v2/';

    expect(await loader.load('value.txt')).toBe('loose');
    expect(await loader.load('/v1/value.txt')).toBe('packed');
    loader.destroy();
  });

  test('canonical Unicode spellings address one mounted logical asset', async () => {
    const loader = createLoader();
    const pack = testPack({ 'caf\u00E9.txt': 'packed' });
    await loader.mount(pack);

    expect(await loader.load('cafe\u0301.txt')).toBe('packed');
    expect(await loader.load('caf\u00E9.txt')).toBe('packed');
    expect(pack.read).toHaveBeenCalledOnce();
    loader.destroy();
  });

  test('background requests retain the same existing Loader acquisition queue', async () => {
    const loader = createLoader();
    const pack = testPack({ 'queued.txt': 'packed' });
    await loader.mount(pack);

    expect(await loader.load('queued.txt', { priority: LoadPriority.Background })).toBe('packed');
    expect(pack.read).toHaveBeenCalledOnce();
    loader.destroy();
  });
});

interface ParentData {
  readonly child: string;
}

class ParentAssetType extends AssetType<ParentData, unknown, undefined, string> {
  public readonly id = 'parent';
  public override readonly codec = jsonSourceCodec as AssetSourceCodec<ParentData, string>;

  public createFactory(): AssetFactory<ParentData, unknown> {
    return {
      create: async (data, context) => context.dependencies.load({ type: 'json', source: resolveSubAssetPath(data.child, context.source) }),
    };
  }
}

describe('ExoPack dependency and representation contracts', () => {
  test('a relative parent dependency can live in another pack and keeps ordinary residency', async () => {
    const loader = createLoader();
    const parentType = new ParentAssetType();
    const parent = testPack({ 'regions/room.parent': '{"child":"../shared/data.json"}' }, { type: 'parent', format: 'json' });
    const shared = testPack({ 'shared/data.json': '{"value":12}' }, { type: 'json', format: 'json' });
    const scope = loader.createScope();
    const otherOwner = loader.createScope();
    await Promise.all([loader.mount(parent), loader.mount(shared)]);

    const value = await scope.load({ type: parentType, source: 'regions/room.parent' });
    expect(value).toEqual({ value: 12 });
    expect(await otherOwner.load('shared/data.json')).toBe(value);
    expect(parent.read).toHaveBeenCalledOnce();
    expect(shared.read).toHaveBeenCalledOnce();
    loader.unmount(parent);
    loader.unmount(shared);
    scope.destroy();
    expect(loader.inspect()).toHaveLength(1);
    otherOwner.destroy();
    expect(loader.inspect()).toEqual([]);
    loader.destroy();
  });

  test('decoded defaults and explicit options participate coherently in resource identity', async () => {
    interface Options {
      readonly scale?: number;
      readonly label?: string;
    }
    const loader = createLoader();
    const contexts: Array<AssetFactoryContext<Options>> = [];
    const type = testAssetType<string, unknown, Options>({
      id: 'configured',
      resourceIdentity: ({ options }) => String(options?.scale ?? 1),
      create: async (value, context) => {
        contexts.push(context);

        return { value, scale: context.options?.scale, label: context.options?.label };
      },
    });
    loader._installAssetTypes([type]);
    const pack = testPack({ 'configured.txt': 'value' }, { type: 'configured', format: 'txt', options: { scale: 2, label: 'default' } });
    await loader.mount(pack);

    const plain = { type, source: 'configured.txt' };
    const explicit = { type, source: 'configured.txt', scale: 2 };
    expect(loader.identify(plain)).toEqual(loader.identify(explicit));
    const value = await loader.load(plain);
    expect(value).toEqual({ value: 'value', scale: 2, label: 'default' });
    expect(await loader.load(explicit)).toBe(value);
    const other = await loader.load({ type, source: 'configured.txt', scale: 3, label: 'override' });
    expect(other).toEqual({ value: 'value', scale: 3, label: 'override' });
    expect(other).not.toBe(value);
    expect(contexts).toHaveLength(2);
    loader.destroy();
  });

  test('get and background descriptor adoption apply packed defaults before decoding', async () => {
    const loader = createLoader();
    const type = testAssetType<string, unknown, { prefix?: string }>({
      id: 'prefix',
      resourceIdentity: ({ options }) => options?.prefix ?? '',
      create: async (value, context) => `${context.options?.prefix ?? ''}${value}`,
    });
    loader._installAssetTypes([type]);
    const pack = testPack({ 'a.txt': 'a', 'b.txt': 'b' }, { type: 'prefix', format: 'txt', options: { prefix: 'pre-' } });
    await loader.mount(pack);

    expect(await loader.get({ type, source: 'a.txt' }).loaded).toBe('pre-a');
    expect(await loader.load({ type, source: 'b.txt' }, { priority: LoadPriority.Background })).toBe('pre-b');
    loader.destroy();
  });

  test('packed sampler defaults apply to immediate and background texture placeholders', async () => {
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(async () => ({ width: 4, height: 4, close: vi.fn() })),
    );
    const loader = createLoader();
    const pack = testPack(
      { 'a.png': 'image', 'b.png': 'image' },
      {
        type: 'texture',
        format: 'png',
        options: { textureOptions: { scaleMode: ScaleModes.Nearest } },
      },
    );
    await loader.mount(pack);

    const handle = loader.get({ type: 'texture', source: 'a.png' });
    expect(handle.scaleMode).toBe(ScaleModes.Nearest);
    await handle.loaded;
    const background = await loader.load({ type: 'texture', source: 'b.png' }, { priority: LoadPriority.Background });
    expect(background.scaleMode).toBe(ScaleModes.Nearest);
    loader.destroy();
  });

  test('a packed font family takes precedence over the implicit filename fallback', async () => {
    vi.stubGlobal(
      'FontFace',
      class {
        public constructor(public readonly family: string) {}

        public async load() {
          return this;
        }
      },
    );
    const loader = createLoader();
    const pack = testPack(
      { 'fonts/display.woff2': 'font-bytes' },
      {
        type: 'font',
        format: 'woff2',
        options: { family: 'Display Family', addToDocument: false },
      },
    );
    await loader.mount(pack);

    const face = await loader.load({ type: 'font', source: 'fonts/display.woff2', family: 'Display Family', addToDocument: false });
    expect(face.family).toBe('Display Family');
    const dynamicPath = ['fonts', 'display.woff2'].join('/');
    expect(await loader.load(dynamicPath)).toBe(face);
    expect(pack.read).toHaveBeenCalledOnce();
    loader.destroy();
  });

  test('an explicit reload activates a replacement pack without changing identity', async () => {
    const loader = createLoader();
    const base = testPack({ 'value.json': '{"version":1}' }, { type: 'json', format: 'json' });
    const patch = testPack({ 'value.json': '{"version":2}' }, { type: 'json', format: 'json' });
    await loader.mount(base);
    const reference = loader.get('value.json');
    await reference.loaded;
    await loader.mount(patch, { collision: 'replace' });

    await expect(loader.reload('value.json')).resolves.toEqual({ version: 2 });
    expect(reference.value).toEqual({ version: 2 });
    expect(loader.inspect()).toHaveLength(1);
    expect(fetch).not.toHaveBeenCalled();
    loader.unmount(patch);
    loader.unmount(base);
    await expect(loader.reload('value.json')).resolves.toEqual({ version: 2 });
    expect(base.read).toHaveBeenCalledOnce();
    loader.destroy();
  });

  test('a packed reload failure preserves the previous qualified resource without network fallback', async () => {
    const loader = createLoader();
    const pack = testPack({ 'value.json': '{"version":1}' }, { type: 'json', format: 'json' });
    await loader.mount(pack);
    const reference = loader.get('value.json');
    await reference.loaded;
    pack.read.mockRejectedValue(new Error('Corrupt stored block'));

    await expect(loader.reload('value.json')).rejects.toThrow('Corrupt stored block');
    expect(reference.value).toEqual({ version: 1 });
    expect(fetch).not.toHaveBeenCalled();
    loader.destroy();
  });

  test('explicit binary descriptors continue using the same codec and permit arbitrary payload kinds', async () => {
    const loader = createLoader();
    const pack = testPack({ 'program.js': 'globalThis.executed = true' }, { type: 'binary', format: 'js' });
    await loader.mount(pack);
    const raw = await loader.load({ type: 'binary', source: 'program.js' });

    expect(new TextDecoder().decode(raw)).toBe('globalThis.executed = true');
    expect((globalThis as { executed?: boolean }).executed).toBeUndefined();
    expect(binarySourceCodec.fromBytes).toBeDefined();
    loader.destroy();
  });
});

describe('ExoPack source prefetch', () => {
  test('ordinary cacheSource warms blocks without constructing complete assets or following dependencies', async () => {
    const loader = createLoader();
    const pack = testPack({ 'a.txt': 'a', 'b.txt': 'b' }, { dependencies: ['b.txt'] });
    await loader.mount(pack);

    await loader.cacheSource({ type: 'text', source: 'a.txt' });
    expect(pack.prefetch).toHaveBeenCalledExactlyOnceWith(['a.txt'], { priority: -1 });
    expect(pack.read).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    expect(loader.inspect()).toEqual([]);
    loader.destroy();
  });

  test('dependency prefetch spans packs, deduplicates cycles and preserves the mounted base', async () => {
    const loader = createLoader('/v1/');
    const parent = testPack({ 'a.txt': 'a' }, { dependencies: ['shared/b.txt'] });
    const shared = testPack({ 'shared/b.txt': 'b' }, { dependencies: ['a.txt'] });
    await Promise.all([loader.mount(parent), loader.mount(shared)]);
    loader.basePath = '/v2/';

    await loader.cacheSource({ type: 'text', source: '/v1/a.txt' }, { dependencies: true });
    expect(parent.prefetch).toHaveBeenCalledOnce();
    expect(shared.prefetch).toHaveBeenCalledOnce();
    expect(shared.prefetch.mock.calls[0]?.[0]).toEqual(['shared/b.txt']);
    expect(parent.read).not.toHaveBeenCalled();
    expect(shared.read).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    expect(loader.inspect()).toEqual([]);
    loader.destroy();
  });

  test('large dependency lists use bounded acquisition concurrency', async () => {
    const loader = createLoader();
    const contents = Object.fromEntries(Array.from({ length: 10 }, (_, index) => [`${index}.txt`, String(index)]));
    const pack = testPack(contents, { dependencies: Object.keys(contents) });
    const gate = deferred<void>();
    let active = 0;
    let maximum = 0;
    pack.prefetch.mockImplementation(async () => {
      active++;
      maximum = Math.max(maximum, active);
      await gate.promise;
      active--;
    });
    await loader.mount(pack);
    const pending = loader.cacheSource({ type: 'text', source: '0.txt' }, { dependencies: true });
    await Promise.resolve();
    expect(active).toBe(4);
    gate.resolve();
    await pending;

    expect(maximum).toBe(4);
    expect(pack.prefetch).toHaveBeenCalledTimes(10);
    expect(loader.inspect()).toEqual([]);
    loader.destroy();
  });

  test('cancellation aborts active dependency reads and starts no further work', async () => {
    const loader = createLoader();
    const contents = Object.fromEntries(Array.from({ length: 10 }, (_, index) => [`${index}.txt`, String(index)]));
    const pack = testPack(contents, { dependencies: Object.keys(contents) });
    const signals: AbortSignal[] = [];
    pack.prefetch.mockImplementation(async (_keys, options) => {
      const signal = options?.signal;

      if (signal === undefined) {
        throw new Error('Expected acquisition signal.');
      }

      signals.push(signal);
      await new Promise<void>((_resolve, reject) =>
        signal.addEventListener('abort', () => reject(new DOMException('Prefetch aborted', 'AbortError')), { once: true }),
      );
    });
    await loader.mount(pack);
    const controller = new AbortController();
    const pending = loader.cacheSource({ type: 'text', source: '0.txt' }, { dependencies: true, signal: controller.signal });
    const finished = Promise.allSettled([pending]);
    controller.abort();

    expect(await finished).toMatchObject([{ status: 'rejected', reason: { name: 'AbortError' } }]);
    expect(signals).toHaveLength(4);
    expect(signals.every(signal => signal.aborted)).toBe(true);
    expect(pack.prefetch).toHaveBeenCalledTimes(4);
    expect(loader.inspect()).toEqual([]);
    loader.destroy();
  });

  test('a dependency authentication failure rejects prefetch without a loose URL fallback', async () => {
    const loader = createLoader();
    const parent = testPack({ 'a.txt': 'a' }, { dependencies: ['b.txt'] });
    const shared = testPack({ 'b.txt': 'b' });
    shared.prefetch.mockRejectedValue(new Error('Invalid authenticated block'));
    await Promise.all([loader.mount(parent), loader.mount(shared)]);

    await expect(loader.cacheSource({ type: 'text', source: 'a.txt' }, { dependencies: true })).rejects.toThrow(
      'Invalid authenticated block',
    );
    expect(fetch).not.toHaveBeenCalled();
    expect(loader.inspect()).toEqual([]);
    loader.destroy();
  });
});
import { webcrypto } from 'node:crypto';

test('a borrowed three-method mount works with subviews, two loaders and no prefetch hook', async () => {
  const first = createLoader();
  const second = createLoader();
  const mount = {
    keys: () => ['letter.txt'],
    entry: () => ({ type: 'text', format: 'txt', dependencies: [] }),
    read: async () => bytes('[single]').subarray(1, 7),
  };
  await Promise.all([first.mount(mount), second.mount(mount)]);
  expect(first.unmount(mount)).toBe(true);
  await second.cacheSource({ type: 'text', source: 'letter.txt' });
  await expect(second.load('letter.txt')).resolves.toBe('single');
  first.destroy();
  second.destroy();
});

test.each(['replace', 'error'] as const)('intra-mount conflicts fail atomically with %s', async collision => {
  const loader = createLoader();
  const bad = testPack({ 'ok.txt': 'ok', 'map.txt': 'a', './map.txt': 'b' });
  await expect(loader.mount(bad, { collision })).rejects.toThrow(/Duplicate/);
  expect(loader.unmount(bad)).toBe(false);
  await loader.mount(testPack({ 'ok.txt': 'second' }));
  await expect(loader.load('ok.txt')).resolves.toBe('second');
  loader.destroy();
});

test('unmount releases queued registrations even when a borrowed open ignores cancellation', async () => {
  const loader = createLoader();
  let release!: () => void;
  const gate = new Promise<void>(resolve => {
    release = resolve;
  });
  const slow = testPack({ 'letter.txt': 'late' });
  slow.open.mockReturnValue(gate);
  const pending = loader.mount(slow);
  const next = loader.mount(testPack({ 'letter.txt': 'next' }));
  await Promise.resolve();
  expect(slow.open).toHaveBeenCalledOnce();
  expect(loader.unmount(slow)).toBe(true);

  try {
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    await next;
    await expect(loader.load('letter.txt')).resolves.toBe('next');
  } finally {
    release();
    loader.destroy();
  }

  expect(slow.keys).not.toHaveBeenCalled();
});

test('a document keeps declared child bindings across unmount, replacement and variant edits', async () => {
  const loader = createLoader();
  const parent = testPack({ 'room.parent': '{"child":"data.json"}' }, { type: 'parent', format: 'json', dependencies: ['./data.json'] });
  const first = testPack({ 'a.json': '{"value":1}' }, { type: 'json', format: 'json' });
  const next = testPack({ 'a.json': '{"value":2}', 'b.json': '{"value":3}' }, { type: 'json', format: 'json' });
  loader.variants.define('./data.json', [{ source: 'a.json' }]);
  await Promise.all([loader.mount(parent), loader.mount(first)]);
  let release!: () => void;
  const gate = new Promise<void>(resolve => {
    release = resolve;
  });
  parent.read.mockImplementationOnce(async () => {
    await gate;

    return bytes('{"child":"data.json"}');
  });
  const pending = loader.load({ type: new ParentAssetType(), source: 'room.parent' });
  expect(loader.unmount(first)).toBe(true);
  await loader.mount(next);
  loader.variants.define('data.json', [{ source: 'b.json' }]);
  release();
  await expect(pending).resolves.toEqual({ value: 1 });
  expect(first.read).toHaveBeenCalledOnce();
  await expect(loader.load('data.json')).resolves.toEqual({ value: 3 });
  loader.destroy();
});

test('a deferred derived source cannot switch to an overlay during its own factory', async () => {
  const loader = createLoader();
  const first = testPack({ 'room.map': 'first' });
  await loader.mount(first);
  let entered!: () => void;
  let resume!: () => void;
  const started = new Promise<void>(resolve => {
    entered = resolve;
  });
  const gate = new Promise<void>(resolve => {
    resume = resolve;
  });
  class Derived extends AssetType<void, string> {
    public readonly id = 'testDerived';

    public override unacquiredSource(): { source: void } {
      return { source: undefined };
    }

    public createFactory(): AssetFactory<void, string> {
      return {
        async create(_, context) {
          entered();
          await gate;

          return context.dependencies.load({ type: 'text', source: context.source });
        },
      };
    }
  }

  const pending = loader.load({ type: Derived, source: 'room.map' });
  await started;
  loader.unmount(first);
  await loader.mount(testPack({ 'room.map': 'overlay' }));
  resume();
  await expect(pending).resolves.toBe('first');
  loader.destroy();
});
