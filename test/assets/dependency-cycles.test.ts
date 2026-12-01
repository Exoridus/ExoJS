import type { AssetRef } from '#assets/AssetRef';
import type { AnyAssetType } from '#assets/AssetType';
import { Loader } from '#assets/Loader';

import { testAssetType } from './test-asset-type';

type Outcome =
  | { readonly kind: 'fulfilled'; readonly value: unknown }
  | { readonly kind: 'rejected'; readonly error: unknown }
  | { readonly kind: 'pending' };

const gate = (): { readonly promise: Promise<void>; resolve(): void } => {
  let resolve!: () => void;
  const promise = new Promise<void>(ready => {
    resolve = ready;
  });

  return { promise, resolve };
};

const outcomeAfterDependency = async (queue: PromiseLike<unknown>, reached: Promise<void>): Promise<Outcome> =>
  Promise.race([
    Promise.resolve(queue).then(
      (value): Outcome => ({ kind: 'fulfilled', value }),
      (error: unknown): Outcome => ({ kind: 'rejected', error }),
    ),
    reached.then(async (): Promise<Outcome> => {
      // The dependency request has run; let its promise jobs drain before
      // reporting a deadlock, without waiting for the test timeout.
      await new Promise<void>(resolve => {
        setTimeout(resolve, 0);
      });

      return { kind: 'pending' };
    }),
  ]);

describe('asset dependency cycles', () => {
  test.each([
    ['self', 'get'],
    ['self', 'load'],
    ['mutual', 'get'],
    ['mutual', 'load'],
  ] as const)('rejects a pending %s dependency cycle acquired through %s', async (scenario, method) => {
    const loader = new Loader();
    const owner = loader.createScope();
    const reached = gate();
    const type: AnyAssetType = testAssetType({
      id: 'node',
      acquires: false,
      create: async (_source, context) => {
        await Promise.resolve();
        const source = scenario === 'self' ? 'self.dat' : context.source === 'left.dat' ? 'right.dat' : 'left.dat';

        if (scenario === 'self' || context.source === 'right.dat') {
          reached.resolve();
        }

        const descriptor = { type, source };

        return method === 'get'
          ? (context.dependencies.get(descriptor) as AssetRef<unknown>).loaded
          : context.dependencies.load(descriptor);
      },
    });
    loader._installAssetTypes([type]);
    const queue = owner.load({ type, source: scenario === 'self' ? 'self.dat' : 'left.dat' });

    try {
      const outcome = await outcomeAfterDependency(queue, reached.promise);

      expect(outcome.kind).toBe('rejected');

      if (outcome.kind === 'rejected') {
        expect(outcome.error).toBeInstanceOf(Error);
        expect(String(outcome.error)).toMatch(/cycle|cyclic|circular/i);
      }
    } finally {
      queue.cancel();
      owner.destroy();
      loader.destroy();
    }
  });

  test.each([false, true])('rejects a synchronous dependency before reentering its factory (source-free=%s)', async sourceFree => {
    const loader = new Loader();
    const owner = loader.createScope();
    const reached = gate();
    let constructions = 0;
    const type = testAssetType({
      id: 'generated',
      acquires: false,
      leaf: 'none',
      create: async (_source, context) => {
        constructions++;

        if (constructions > 1) {
          throw new Error('factory was reentered');
        }

        reached.resolve();

        return context.dependencies.load(descriptor);
      },
    });
    const descriptor: { readonly type: AnyAssetType; readonly source?: string } = sourceFree ? { type } : { type, source: 'generated.dat' };
    loader._installAssetTypes([type]);
    const queue = owner.load(descriptor);

    try {
      const outcome = await outcomeAfterDependency(queue, reached.promise);

      expect(constructions).toBe(1);
      expect(outcome.kind).toBe('rejected');

      if (outcome.kind === 'rejected') {
        expect(outcome.error).toBeInstanceOf(Error);
        expect(String(outcome.error)).toMatch(/cycle|cyclic|circular/i);
      }
    } finally {
      queue.cancel();
      owner.destroy();
      loader.destroy();
    }
  });

  test('two dependency branches can share the same child resource', async () => {
    const loader = new Loader();
    const owner = loader.createScope();
    const constructed: string[] = [];
    const type: AnyAssetType = testAssetType({
      id: 'node',
      acquires: false,
      create: async (_source, context) => {
        constructed.push(context.source);

        if (context.source === 'leaf.dat') {
          return 'leaf';
        }

        if (context.source === 'root.dat') {
          return context.dependencies.load([
            { type, source: 'left.dat' },
            { type, source: 'right.dat' },
          ]);
        }

        return context.dependencies.load({ type, source: 'leaf.dat' });
      },
    });
    loader._installAssetTypes([type]);

    try {
      await expect(owner.load({ type, source: 'root.dat' })).resolves.toEqual(['leaf', 'leaf']);
      expect(constructed.filter(source => source === 'leaf.dat')).toHaveLength(1);
      owner.destroy();
      expect(loader.inspect()).toHaveLength(0);
    } finally {
      loader.destroy();
    }
  });

  test('different resource types can depend on the same locator', async () => {
    const loader = new Loader();
    const owner = loader.createScope();
    const child = testAssetType({ id: 'child', acquires: false, create: async () => 'child value' });
    const parent = testAssetType({
      id: 'parent',
      acquires: false,
      create: async (_source, context) => context.dependencies.load({ type: child, source: context.source }),
    });
    loader._installAssetTypes([child, parent]);

    try {
      await expect(owner.load({ type: parent, source: 'shared.dat' })).resolves.toBe('child value');
      owner.destroy();
      expect(loader.inspect()).toHaveLength(0);
    } finally {
      loader.destroy();
    }
  });

  test('a cancelled participation does not remain a dependency edge', async () => {
    const loader = new Loader();
    const firstOwner = loader.createScope();
    const secondOwner = loader.createScope();
    const resume = gate();
    const first: AnyAssetType = testAssetType({
      id: 'first',
      acquires: false,
      create: async (_source, context) => {
        const dependency = context.dependencies.load({ type: second, source: 'second.dat' });
        const cancelled = dependency.catch((error: unknown) => error);
        dependency.cancel();
        await cancelled;

        return 'first value';
      },
    });
    const second: AnyAssetType = testAssetType({
      id: 'second',
      acquires: false,
      create: async (_source, context) => {
        await resume.promise;

        return context.dependencies.load({ type: first, source: 'first.dat' });
      },
    });
    loader._installAssetTypes([first, second]);
    const secondQueue = secondOwner.load({ type: second, source: 'second.dat' });
    const secondResult = secondQueue.then(
      value => value,
      (error: unknown) => error,
    );

    try {
      await expect(firstOwner.load({ type: first, source: 'first.dat' })).resolves.toBe('first value');
      resume.resolve();
      await expect(secondResult).resolves.toBe('first value');
      firstOwner.destroy();
      secondOwner.destroy();
      expect(loader.inspect()).toHaveLength(0);
    } finally {
      resume.resolve();
      secondQueue.cancel();
      loader.destroy();
    }
  });
});
