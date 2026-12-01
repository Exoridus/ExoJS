import type { AssetDependencyScope } from '#assets/AssetFactory';
import type { AssetRef } from '#assets/AssetRef';
import type { AnyAssetType } from '#assets/AssetType';
import { Loader } from '#assets/Loader';
import { textureSeamlessAdapter } from '#assets/seamless';
import { Texture } from '#rendering/texture/Texture';

import { testAssetType } from './test-asset-type';

const gate = (): { readonly promise: Promise<void>; resolve(): void } => {
  let resolve!: () => void;
  const promise = new Promise<void>(ready => {
    resolve = ready;
  });

  return { promise, resolve };
};

const acquireLateDependency = async (dependencies: AssetDependencyScope, type: AnyAssetType, method: 'get' | 'load'): Promise<unknown> => {
  const descriptor = { type, source: 'late.dat' };

  try {
    await (method === 'get' ? (dependencies.get(descriptor) as AssetRef<unknown>).loaded : dependencies.load(descriptor));
  } catch (error: unknown) {
    return error;
  }

  return undefined;
};

describe('abandoned factory dependency scopes', () => {
  test.each(['get', 'load'] as const)('a failed factory cannot acquire a later dependency through %s', async method => {
    const loader = new Loader();
    const owner = loader.createScope();
    let dependencies!: AssetDependencyScope;
    const dependency = testAssetType({ id: 'dependency', acquires: false, create: async () => 'dependency' });
    const parent = testAssetType({
      id: 'parent',
      acquires: false,
      create: async (_source, context) => {
        dependencies = context.dependencies;
        await dependencies.load({ type: dependency, source: 'held.dat' });

        throw new Error('parent factory failed');
      },
    });
    loader._installAssetTypes([dependency, parent]);

    try {
      await expect(owner.load({ type: parent, source: 'parent.dat' })).rejects.toThrow('parent factory failed');
      owner.destroy();
      expect(loader.inspect()).toHaveLength(0);

      const error = await acquireLateDependency(dependencies, dependency, method);

      expect(loader.inspect()).toHaveLength(0);
      expect(error).toBeInstanceOf(Error);
      expect(String(error)).toContain('destroyed scope');
    } finally {
      loader.destroy();
    }
  });

  test.each(['get', 'load'] as const)('a cancelled factory continuation cannot acquire a later dependency through %s', async method => {
    const loader = new Loader();
    const owner = loader.createScope();
    const entered = gate();
    const resume = gate();
    const resumed = gate();
    let lateError: unknown;
    const dependency = testAssetType({ id: 'dependency', acquires: false, create: async () => 'dependency' });
    const parent = testAssetType({
      id: 'parent',
      acquires: false,
      create: async (_source, context) => {
        await context.dependencies.load({ type: dependency, source: 'held.dat' });
        entered.resolve();
        await resume.promise;
        lateError = await acquireLateDependency(context.dependencies, dependency, method);
        resumed.resolve();

        return 'parent';
      },
    });
    loader._installAssetTypes([dependency, parent]);

    try {
      const queue = owner.load({ type: parent, source: 'parent.dat' });
      const cancelled = queue.catch((error: unknown) => error);
      await entered.promise;
      owner.destroy();
      expect(loader.inspect().some(row => row.locator.endsWith('held.dat'))).toBe(false);

      resume.resolve();
      await resumed.promise;
      await expect(cancelled).resolves.toMatchObject({ name: 'AbortError' });

      expect(loader.inspect()).toHaveLength(0);
      expect(lateError).toBeInstanceOf(Error);
      expect(String(lateError)).toContain('destroyed scope');
    } finally {
      resume.resolve();
      loader.destroy();
    }
  });

  test.each([
    [false, 'get'],
    [false, 'load'],
    [true, 'get'],
    [true, 'load'],
  ] as const)('an evicted resource cannot acquire a later dependency (seamless=%s, method=%s)', async (seamless, method) => {
    const loader = new Loader();
    const owner = loader.createScope();
    let dependencies!: AssetDependencyScope;
    const dependency = testAssetType({ id: 'dependency', acquires: false, create: async () => 'dependency' });
    const parent = testAssetType({
      id: seamless ? 'texture' : 'parent',
      acquires: false,
      ...(seamless && { leaf: textureSeamlessAdapter }),
      create: async (_source, context) => {
        dependencies = context.dependencies;
        await dependencies.load({ type: dependency, source: 'held.dat' });

        return seamless ? new Texture(document.createElement('canvas')) : 'parent';
      },
    });
    loader._installAssetTypes([dependency, parent]);

    try {
      await owner.load({ type: parent, source: 'parent.dat' });
      owner.destroy();
      expect(loader.inspect()).toHaveLength(0);

      const error = await acquireLateDependency(dependencies, dependency, method);

      expect(loader.inspect()).toHaveLength(0);
      expect(error).toBeInstanceOf(Error);
      expect(String(error)).toContain('destroyed scope');
    } finally {
      loader.destroy();
    }
  });
});
