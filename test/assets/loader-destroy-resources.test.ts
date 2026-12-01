import type { AssetRef } from '#assets/AssetRef';
import { Assets } from '#assets/Assets';
import type { AnyAssetType } from '#assets/AssetType';
import { Loader } from '#assets/Loader';
import { textureSeamlessAdapter } from '#assets/seamless';
import { textureType } from '#assets/types/image';
import { logger } from '#core/Logger';
import { CompressedTextureFormat } from '#rendering/texture/CompressedTextureFormat';
import { Texture } from '#rendering/texture/Texture';

import { testAssetType } from './test-asset-type';

interface OwnedResource {
  readonly source: string;
  closed: boolean;
}

const gate = (): { readonly promise: Promise<void>; resolve(): void } => {
  let resolve!: () => void;
  const promise = new Promise<void>(ready => {
    resolve = ready;
  });

  return { promise, resolve };
};

const fixture = () => {
  const loader = new Loader();
  const disposed: OwnedResource[] = [];
  const events: string[] = [];
  const type = testAssetType<string, OwnedResource>({
    id: 'resource',
    acquires: false,
    create: async (_source, context) => ({ source: context.source, closed: false }),
    dispose: resource => {
      resource.closed = true;
      disposed.push(resource);
      events.push(`dispose:${resource.source}`);
    },
    destroy: () => events.push('factory destroy'),
  });
  loader._installAssetTypes([type]);

  return { loader, type, disposed, events };
};

describe('Loader.destroy resource disposal', () => {
  test('clears disposed values from surviving refs and preserves their previous fulfilled promises', async () => {
    const { loader, type, disposed } = fixture();
    const ref = loader.get({ type, source: 'owned.dat' }) as AssetRef<OwnedResource>;
    const readiness = ref.loaded;

    try {
      const resource = await readiness;

      expect(ref.value).toBe(resource);
      loader.destroy();

      expect(disposed).toEqual([resource]);
      expect(resource.closed).toBe(true);
      expect(ref.ready).toBe(false);
      expect(() => ref.value).toThrow();
      expect((ref as unknown as { _value: unknown })._value).toBeUndefined();
      expect(ref.loaded).not.toBe(readiness);
      await expect(ref.loaded).rejects.toMatchObject({ name: 'AbortError' });
      await expect(readiness).resolves.toBe(resource);
      expect(loader.inspect()).toHaveLength(0);
    } finally {
      loader.destroy();
    }
  });

  test.each(['application', 'scope'] as const)(
    'disposes resources retained by the %s owner before destroying their factory',
    async ownership => {
      const { loader, type, disposed, events } = fixture();
      const owner = ownership === 'application' ? loader : loader.createScope();

      try {
        const resource = await owner.load({ type, source: 'owned.dat' });

        expect(resource).toMatchObject({ closed: false });
        loader.destroy();

        expect(resource).toMatchObject({ closed: true });
        expect(disposed).toEqual([resource]);
        expect(events).toEqual(['dispose:owned.dat', 'factory destroy']);
        expect(loader.inspect()).toHaveLength(0);
      } finally {
        loader.destroy();
      }
    },
  );

  test('keeps nested dependencies alive until their dependent resources have been disposed', async () => {
    interface DependentResource extends OwnedResource {
      readonly child?: DependentResource;
    }

    const loader = new Loader();
    const disposed: string[] = [];
    const dependenciesAtDisposal: Array<readonly [string, boolean]> = [];
    const type: AnyAssetType = testAssetType<string, DependentResource>({
      id: 'resource',
      acquires: false,
      create: async (_source, context) => {
        const source = context.source;

        if (source === 'leaf.dat') {
          return { source, closed: false };
        }

        const child = (await context.dependencies.load({
          type,
          source: source === 'parent.dat' ? 'child.dat' : 'leaf.dat',
        })) as DependentResource;

        return { source, closed: false, child };
      },
      dispose: resource => {
        if (resource.child !== undefined) {
          dependenciesAtDisposal.push([resource.source, resource.child.closed]);
        }

        resource.closed = true;
        disposed.push(resource.source);
      },
    });
    loader._installAssetTypes([type]);

    try {
      const parent = await loader.load({ type, source: 'parent.dat' });
      loader.destroy();

      expect(parent).toMatchObject({ closed: true, child: { closed: true, child: { closed: true } } });
      expect(disposed).toEqual(['parent.dat', 'child.dat', 'leaf.dat']);
      expect(dependenciesAtDisposal).toEqual([
        ['parent.dat', false],
        ['child.dat', false],
      ]);
      expect(loader.inspect()).toHaveLength(0);
    } finally {
      loader.destroy();
    }
  });

  test('disposes an in-flight factory result that arrives after destruction exactly once', async () => {
    const loader = new Loader();
    const entered = gate();
    const resume = gate();
    const resource: OwnedResource = { source: 'pending.dat', closed: false };
    const disposed: OwnedResource[] = [];
    let signal: AbortSignal | undefined;
    const type = testAssetType<string, OwnedResource>({
      id: 'resource',
      acquires: false,
      create: async (_source, context) => {
        signal = context.signal;
        entered.resolve();
        await resume.promise;

        return resource;
      },
      dispose: value => {
        value.closed = true;
        disposed.push(value);
      },
    });
    loader._installAssetTypes([type]);
    const queue = loader.load({ type, source: 'pending.dat' });
    const outcome = queue.catch((error: unknown) => error);

    try {
      await entered.promise;
      loader.destroy();

      expect(signal?.aborted).toBe(true);
      expect(disposed).toHaveLength(0);
      resume.resolve();
      await expect(outcome).resolves.toMatchObject({ name: 'AbortError' });

      expect(resource.closed).toBe(true);
      expect(disposed).toEqual([resource]);
      expect(loader.inspect()).toHaveLength(0);
      loader.destroy();
      expect(disposed).toHaveLength(1);
    } finally {
      resume.resolve();
      loader.destroy();
    }
  });

  test('a throwing disposer does not prevent disposal of other resources or factory teardown', async () => {
    const loader = new Loader();
    const disposed: string[] = [];
    let factoryDestroyed = false;
    const logged = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    const type = testAssetType<string, OwnedResource>({
      id: 'resource',
      acquires: false,
      create: async (_source, context) => ({ source: context.source, closed: false }),
      dispose: resource => {
        resource.closed = true;
        disposed.push(resource.source);

        if (resource.source === 'bad.dat') {
          throw new Error('resource cleanup failed');
        }
      },
      destroy: () => {
        factoryDestroyed = true;
      },
    });
    loader._installAssetTypes([type]);

    try {
      const resources = await loader.load([
        { type, source: 'bad.dat' },
        { type, source: 'good.dat' },
      ]);

      expect(() => loader.destroy()).not.toThrow();
      expect(resources).toEqual([
        { source: 'bad.dat', closed: true },
        { source: 'good.dat', closed: true },
      ]);
      expect(disposed.sort()).toEqual(['bad.dat', 'good.dat']);
      expect(factoryDestroyed).toBe(true);
      expect(loader.inspect()).toHaveLength(0);
    } finally {
      loader.destroy();
      logged.mockRestore();
    }
  });

  test('repeated destruction and later owner cleanup never dispose a shared payload twice', async () => {
    const { loader, type, disposed, events } = fixture();
    const scope = loader.createScope();
    const descriptor = { type, source: 'shared.dat' };

    try {
      const applicationResource = await loader.load(descriptor);
      const scopedResource = await scope.load(descriptor);

      expect(applicationResource).toBe(scopedResource);
      loader.destroy();
      loader.destroy();
      scope.destroy();
      scope.destroy();

      expect(applicationResource).toMatchObject({ closed: true });
      expect(disposed).toEqual([applicationResource]);
      expect(events).toEqual(['dispose:shared.dat', 'factory destroy']);
      expect(loader.inspect()).toHaveLength(0);
    } finally {
      loader.destroy();
    }
  });

  test('a disposer cannot start a new acquisition through get during shutdown', async () => {
    const loader = new Loader();
    let constructions = 0;
    let blocked: unknown;
    const type: AnyAssetType = testAssetType<string, OwnedResource>({
      id: 'resource',
      acquires: false,
      create: async (_source, context) => {
        constructions++;

        return { source: context.source, closed: false };
      },
      dispose: resource => {
        resource.closed = true;

        if (resource.source === 'owned.dat') {
          try {
            const late = loader.get({ type, source: 'late.dat' }) as AssetRef<OwnedResource>;
            void late.loaded.catch(() => undefined);
          } catch (error: unknown) {
            blocked = error;
          }
        }
      },
    });
    loader._installAssetTypes([type]);

    try {
      await loader.load({ type, source: 'owned.dat' });
      loader.destroy();

      expect(constructions).toBe(1);
      expect(blocked).toBeInstanceOf(Error);
      expect(String(blocked)).toContain('destroyed');
      expect(loader.inspect()).toHaveLength(0);
    } finally {
      loader.destroy();
    }
  });
});

describe('Loader.destroy texture GPU release', () => {
  test('retires decoder-owned bitmaps loaded from direct bytes without destroying the returned texture', async () => {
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
    const loader = new Loader();
    loader._installAssetTypes([textureType]);

    try {
      const source = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).buffer;
      const texture = await loader.load({ type: textureType, source });
      const readiness = texture.loaded;
      const releasedBeforeClose: number[] = [];
      texture.addReleaseListener(() => releasedBeforeClose.push(bitmap.closes));
      expect(texture.source).toBe(bitmap);
      loader.destroy();

      expect(releasedBeforeClose).toEqual([0]);
      expect(bitmap.closes).toBe(1);
      expect(texture.source).toBeNull();
      expect(texture._decodedAssetBitmap).toBeNull();
      expect(texture.destroyed).toBe(false);
      expect(texture.loaded).not.toBe(readiness);
      await expect(texture.loaded).rejects.toMatchObject({ name: 'AbortError' });
      await expect(readiness).resolves.toBe(texture);
    } finally {
      loader.destroy();
      vi.unstubAllGlobals();
    }
  });

  test('preserves a decoded texture borrowed by a custom direct-source factory from another loader', async () => {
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
    const owner = new Loader();
    owner._installAssetTypes([textureType]);
    const borrower = new Loader();

    try {
      const source = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).buffer;
      const texture = await owner.load({ type: textureType, source });
      const readiness = texture.loaded;
      const dispose = vi.fn();
      const type = testAssetType<Uint8Array, Texture>({
        id: 'borrowedTexture',
        create: async () => texture,
        dispose,
      });
      borrower._installAssetTypes([type]);

      expect(await borrower.load({ type, source: new Uint8Array([1]) })).toBe(texture);
      expect(texture._decodedAssetBitmap).toBe(bitmap);
      borrower.destroy();

      expect(dispose).toHaveBeenCalledExactlyOnceWith(texture);
      expect(bitmap.closes).toBe(0);
      expect(texture.source).toBe(bitmap);
      expect(texture._decodedAssetBitmap).toBe(bitmap);
      expect(texture.ready).toBe(true);
      expect(texture.loaded).toBe(readiness);
      expect(texture.destroyed).toBe(false);

      owner.destroy();
      expect(bitmap.closes).toBe(1);
      expect(texture.source).toBeNull();
      await expect(texture.loaded).rejects.toMatchObject({ name: 'AbortError' });
      await expect(readiness).resolves.toBe(texture);
    } finally {
      borrower.destroy();
      owner.destroy();
      vi.unstubAllGlobals();
    }
  });

  test('drops borrowed frame providers after their factory disposes them once', async () => {
    const loader = new Loader();
    const provider = {
      width: 4,
      height: 4,
      image: document.createElement('canvas'),
      revision: 0,
      destroy: vi.fn(),
    };
    const type = testAssetType<string, Texture>({
      id: 'texture',
      acquires: false,
      leaf: textureSeamlessAdapter,
      create: async () => new Texture(null)._attachFrameSource(provider),
      dispose: () => provider.destroy(),
    });
    loader._installAssetTypes([type]);

    try {
      const first = loader.get({ type, source: 'owned.gif' }) as Texture;
      const catalog = Assets.from({ texture: { type, source: 'owned.gif' } });
      const second = catalog.texture as Texture;
      await Promise.all([first.loaded, loader.load(catalog)]);
      expect(first._getFrameSource()).toBe(provider);
      expect(second._getFrameSource()).toBe(provider);
      loader.destroy();

      expect(provider.destroy).toHaveBeenCalledOnce();

      for (const texture of [first, second]) {
        expect(texture._getFrameSource()).toBeNull();
        expect(texture.source).toBeNull();
        expect(texture.destroyed).toBe(false);
        await expect(texture.loaded).rejects.toMatchObject({ name: 'AbortError' });
      }
    } finally {
      loader.destroy();
    }
  });

  test.each(['pixels', 'compressed'] as const)('clears %s payloads from surviving managed texture handles', async payloadKind => {
    const loader = new Loader();
    const type = testAssetType<string, Texture>({
      id: 'texture',
      acquires: false,
      leaf: textureSeamlessAdapter,
      create: async () =>
        payloadKind === 'pixels'
          ? Texture.fromPixels({
              levels: [{ width: 4, height: 4, data: new Uint8Array(64) }],
              colorSpace: 'srgb',
              alphaMode: 'straight',
            })
          : new Texture(null).setCompressed({
              format: CompressedTextureFormat.Bc1RgbUnorm,
              levels: [{ width: 4, height: 4, data: new Uint8Array(8) }],
            }),
    });
    loader._installAssetTypes([type]);

    try {
      const texture = loader.get({ type, source: 'owned.bin' }) as Texture;
      await texture.loaded;
      expect(texture[payloadKind]).not.toBeNull();
      loader.destroy();

      expect(texture.source).toBeNull();
      expect(texture.pixels).toBeNull();
      expect(texture.compressed).toBeNull();
      expect(texture._decodedAssetBitmap).toBeNull();
      expect(texture).toMatchObject({ width: 0, height: 0, destroyed: false, loadState: 'failed' });
      await expect(texture.loaded).rejects.toMatchObject({ name: 'AbortError' });
    } finally {
      loader.destroy();
    }
  });

  test('settles pending texture readiness despite throwing release and update observers', async () => {
    const loader = new Loader();
    const logged = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    const type = testAssetType<string, Texture>({
      id: 'texture',
      acquires: false,
      leaf: textureSeamlessAdapter,
      create: async () => new Promise<Texture>(() => {}),
    });
    loader._installAssetTypes([type]);
    const texture = loader.get({ type, source: 'pending.png' }) as Texture;
    const outcome = texture.loaded.catch((error: unknown) => error);
    const released = vi.fn();
    const updated = vi.fn();

    texture.addReleaseListener(() => {
      throw new Error('pending release observer failed');
    });
    texture.addReleaseListener(released);
    texture._addUpdateListener(() => {
      throw new Error('pending update observer failed');
    });
    texture._addUpdateListener(updated);

    try {
      expect(() => loader.destroy()).not.toThrow();
      await expect(outcome).resolves.toMatchObject({ name: 'AbortError' });
      expect(texture.loadState).toBe('failed');
      expect(texture.source).toBeNull();
      expect(released).toHaveBeenCalledOnce();
      expect(updated).toHaveBeenCalledOnce();
      expect(loader.inspect()).toHaveLength(0);
    } finally {
      loader.destroy();
      logged.mockRestore();
    }
  });

  test.each([false, true])('releases every cohandle before disposing its shared payload (callback throws=%s)', async throws => {
    const loader = new Loader();
    const scope = loader.createScope();
    const events: string[] = [];
    const dependency = { closed: false };
    const dependencyStates: boolean[] = [];
    const disposed: Texture[] = [];
    const failure = new Error('release observer failed');
    const updateFailure = new Error('update observer failed');
    const updates: Texture[] = [];
    const logged = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    const childType = testAssetType({
      id: 'dependency',
      acquires: false,
      create: async () => dependency,
      dispose: child => {
        child.closed = true;
        events.push('dependency');
      },
    });
    const type = testAssetType<string, Texture>({
      id: 'texture',
      acquires: false,
      leaf: textureSeamlessAdapter,
      create: async (_source, context) => {
        await context.dependencies.load({ type: childType, source: 'child.dat' });

        return new Texture(document.createElement('canvas'));
      },
      dispose: texture => {
        dependencyStates.push(dependency.closed);
        disposed.push(texture);
        events.push('payload');
      },
      destroy: () => events.push('factory'),
    });
    loader._installAssetTypes([childType, type]);

    try {
      const first = loader.get({ type, source: 'shared.png' }) as Texture;
      const catalog = Assets.from({ texture: { type, source: 'shared.png' } });
      const second = catalog.texture as Texture;
      const readiness = [first.loaded, second.loaded];

      await Promise.all([first.loaded, scope.load(catalog)]);
      expect(second).not.toBe(first);
      expect(second.source).toBe(first.source);
      const allocations = new Set([first, second]);

      if (throws) {
        first.addReleaseListener(() => {
          throw failure;
        });
        first._addUpdateListener(() => {
          throw updateFailure;
        });
      }

      // Backends free their per-handle allocation through this same subscription.
      for (const [index, texture] of [first, second].entries()) {
        texture.addReleaseListener(() => {
          allocations.delete(texture);
          events.push(`gpu:${index}`);
        });
        texture._addUpdateListener(() => {
          expect(texture.source).toBeNull();
          expect(texture.loadState).toBe('failed');
          updates.push(texture);
        });
      }

      loader.destroy();

      expect(allocations.size).toBe(0);
      expect(events).toEqual(['gpu:0', 'gpu:1', 'payload', 'dependency', 'factory']);
      expect(disposed).toHaveLength(1);
      expect(dependencyStates).toEqual([false]);
      expect(dependency.closed).toBe(true);
      expect(updates).toEqual([first, second]);
      expect(first.source).toBeNull();
      expect(second.source).toBeNull();
      expect(first.loaded).not.toBe(readiness[0]);
      expect(second.loaded).not.toBe(readiness[1]);
      await expect(first.loaded).rejects.toMatchObject({ name: 'AbortError' });
      await expect(second.loaded).rejects.toMatchObject({ name: 'AbortError' });
      await expect(Promise.all(readiness)).resolves.toEqual([first, second]);
      expect([first.loadState, second.loadState]).toEqual(['failed', 'failed']);
      expect([first.destroyed, second.destroyed]).toEqual([false, false]);
      expect(loader.inspect()).toHaveLength(0);

      if (throws) {
        expect(logged).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ error: failure }));
        expect(logged).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ error: updateFailure }));
      }

      loader.destroy();
      scope.destroy();
      expect(disposed).toHaveLength(1);
      expect(events).toHaveLength(5);
    } finally {
      loader.destroy();
      logged.mockRestore();
    }
  });

  test.each([false, true])('releases a direct-source texture before its factory disposer (callback throws=%s)', async throws => {
    const loader = new Loader();
    const events: string[] = [];
    const disposed: Texture[] = [];
    const failure = new Error('direct release observer failed');
    const logged = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    const type = testAssetType<Uint8Array, Texture>({
      id: 'directTexture',
      leaf: textureSeamlessAdapter,
      create: async () => new Texture(document.createElement('canvas')),
      dispose: texture => {
        disposed.push(texture);
        events.push('payload');
      },
    });
    loader._installAssetTypes([type]);

    try {
      const texture = (await loader.load({ type, source: new Uint8Array([255, 0, 0, 255]) })) as Texture;
      const readiness = texture.loaded;

      if (throws) {
        texture.addReleaseListener(() => {
          throw failure;
        });
      }

      texture.addReleaseListener(() => events.push('gpu'));
      loader.destroy();

      expect(events).toEqual(['gpu', 'payload']);
      expect(disposed).toEqual([texture]);
      expect(texture.loaded).toBe(readiness);
      expect(texture.loadState).toBe('ready');
      expect(texture.destroyed).toBe(false);
      expect(loader.inspect()).toHaveLength(0);

      if (throws) {
        expect(logged).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ error: failure }));
      }
    } finally {
      loader.destroy();
      logged.mockRestore();
    }
  });

  test('releaseGpu attempts every callback before rethrowing the first failure', () => {
    const texture = new Texture(document.createElement('canvas'));
    const first = new Error('first release failed');
    const second = new Error('second release failed');
    const events: string[] = [];
    const readiness = texture.loaded;

    try {
      texture.addReleaseListener(() => {
        events.push('first');

        throw first;
      });
      texture.addReleaseListener(() => events.push('native cleanup'));
      texture.addReleaseListener(() => {
        events.push('second');

        throw second;
      });
      texture.addReleaseListener(() => events.push('other backend cleanup'));

      expect(() => texture.releaseGpu()).toThrow(first);
      expect(events).toEqual(['first', 'native cleanup', 'second', 'other backend cleanup']);
      expect(texture.loaded).toBe(readiness);
      expect(texture.loadState).toBe('ready');
      expect(texture.destroyed).toBe(false);
    } finally {
      texture.destroy();
    }
  });
});
