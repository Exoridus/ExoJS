import type { AssetDependencyScope, AssetFactory } from '#assets/AssetFactory';
import { AssetType } from '#assets/AssetType';
import { Loader } from '#assets/Loader';

interface Payload {
  revision: number;
  disposed: boolean;
  dependencies: Resource[];
}

interface Resource {
  payload: Payload;
}

interface Definition {
  revision: number;
  dependencies?: Definition[];
  fail?: boolean;
  pause?: Promise<void> | undefined;
}

class CompositeType extends AssetType<Definition, Resource> {
  public readonly id = 'test.reload-composite';
  public override readonly leaf = 'none' as const;
  public readonly payloads: Payload[] = [];
  public readonly contexts: AssetDependencyScope[] = [];
  public onCommit: (() => void) | undefined;
  public onDispose?: () => void;

  public createFactory(): AssetFactory<Definition, Resource> {
    return {
      create: async (source, context) => {
        this.contexts.push(context.dependencies);
        const revision = source.revision;
        const dependencies: Resource[] = [];

        for (const dependency of source.dependencies ?? []) {
          dependencies.push(await context.dependencies.load({ type: this as CompositeType, source: dependency }));
        }

        await source.pause;

        if (source.fail) {
          throw new Error('Invalid composite');
        }

        const payload = { revision, dependencies, disposed: false };
        this.payloads.push(payload);

        return { payload };
      },
      dispose: resource => {
        resource.payload.disposed = true;
      },
      reload: {
        prepare: (resources, candidate) => {
          const previous = resources.map(resource => resource.payload);
          let accepted = false;

          return {
            commit: () => {
              resources.forEach(resource => {
                resource.payload = candidate.payload;
              });
              accepted = true;
              this.onCommit?.();
            },
            rollback: () => {
              resources.forEach((resource, index) => {
                resource.payload = previous[index]!;
              });
              accepted = false;
            },
            dispose: () => {
              for (const payload of accepted ? previous : [candidate.payload]) {
                payload.disposed = true;
              }

              this.onDispose?.();
            },
          };
        },
      },
    };
  }
}

const setup = (): { loader: Loader; type: CompositeType } => {
  const loader = new Loader();
  const type = new CompositeType();
  loader._installAssetTypes([type]);

  return { loader, type };
};

const gate = (): { promise: Promise<void>; resolve(): void } => {
  let resolve!: () => void;
  const promise = new Promise<void>(done => {
    resolve = done;
  });

  return { promise, resolve };
};

describe('reload dependency ownership and publication', () => {
  test('replaces dependencies only after publication and preserves another owner of a removed dependency', async () => {
    const { loader, type } = setup();
    const oldChild: Definition = { revision: 1 };
    const newChild: Definition = { revision: 2 };
    const source: Definition = { revision: 1, dependencies: [oldChild] };
    const owner = loader.createScope();
    const shared = loader.createScope();
    const child = await shared.load({ type, source: oldChild });
    const parent = await owner.load({ type, source });
    const oldPayload = parent.payload;
    source.dependencies = [newChild];
    source.revision = 2;

    type.onCommit = () => {
      expect(oldPayload.disposed).toBe(false);
      expect(child.payload.disposed).toBe(false);
      expect(parent.payload.dependencies[0]?.payload.revision).toBe(2);
    };

    expect(await owner.reload({ type, source })).toBe(parent);
    expect(oldPayload.disposed).toBe(true);
    expect(child.payload.disposed).toBe(false);
    const parentRow = loader.inspect().find(row => row.canonicalKey === loader.identify({ type, source }).resourceKey)!;
    expect(parentRow).toMatchObject({ generation: 2, reloadPending: false });
    expect(parentRow.dependencies).toEqual([loader.identify({ type, source: newChild }).resourceKey]);
    shared.destroy();
    expect(child.payload.disposed).toBe(true);
    owner.destroy();
    expect(loader.inspect()).toHaveLength(0);
    expect(type.payloads.every(payload => payload.disposed)).toBe(true);
    loader.destroy();
  });

  test('failed acquisition releases new dependencies and leaves the old graph valid', async () => {
    const { loader, type } = setup();
    const existing: Definition = { revision: 1 };
    const source: Definition = { revision: 1, dependencies: [existing] };
    const parent = await loader.load({ type, source });
    const oldPayload = parent.payload;
    const good: Definition = { revision: 2 };
    const bad: Definition = { revision: 3, fail: true };
    source.dependencies = [good, bad];

    await expect(loader.reload({ type, source })).rejects.toThrow('Invalid composite');
    expect(parent.payload).toBe(oldPayload);
    expect(oldPayload.dependencies[0]?.payload.disposed).toBe(false);
    expect(loader.inspect()).toHaveLength(2);
    expect(type.payloads.find(payload => payload.revision === 2)?.disposed).toBe(true);
    const abandoned = type.contexts.at(-2)!;
    expect(() => abandoned.load({ type, source: good })).toThrow(/destroy/i);
    loader.destroy();
  });

  test('a throwing commit rolls every resource back and frees candidate dependencies', async () => {
    const { loader, type } = setup();
    const source: Definition = { revision: 1, dependencies: [{ revision: 1 }] };
    const parent = await loader.load({ type, source });
    const previous = parent.payload;
    source.dependencies = [{ revision: 2 }];
    source.revision = 2;

    type.onCommit = () => {
      throw new Error('Publication failed');
    };

    await expect(loader.reload({ type, source })).rejects.toThrow('Publication failed');
    expect(parent.payload).toBe(previous);
    expect(previous.disposed).toBe(false);
    expect(previous.dependencies[0]?.payload.disposed).toBe(false);
    expect(loader.inspect()).toHaveLength(2);
    expect(type.payloads.filter(payload => payload.revision === 2).every(payload => payload.disposed)).toBe(true);
    type.onCommit = undefined;
    await loader.reload({ type, source });
    expect(parent.payload.revision).toBe(2);
    loader.destroy();
  });

  test.each(['acquisition', 'publication'] as const)('an error observer can retry a failed %s immediately', async failure => {
    const { loader, type } = setup();
    const source: Definition = { revision: 1 };
    const parent = await loader.load({ type, source });
    const previous = parent.payload;
    let observed: Payload | undefined;
    let retry: Promise<Array<PromiseSettledResult<Resource>>> | undefined;
    source.revision = 2;

    if (failure === 'acquisition') {
      source.fail = true;
    } else {
      type.onCommit = () => {
        throw new Error('Publication failed');
      };
    }

    loader.onError.once(() => {
      observed = parent.payload;
      source.fail = false;
      source.revision = 3;
      type.onCommit = undefined;
      retry = Promise.allSettled([loader.reload({ type, source })]);
    });

    try {
      await expect(loader.reload({ type, source })).rejects.toThrow(failure === 'acquisition' ? 'Invalid composite' : 'Publication failed');
      expect(observed).toBe(previous);
      expect(retry).toBeDefined();
      await expect(retry).resolves.toEqual([{ status: 'fulfilled', value: parent }]);
      expect(parent.payload.revision).toBe(3);
      expect(previous.disposed).toBe(true);
      expect(loader.inspect()[0]).toMatchObject({ generation: 2, reloadPending: false });
    } finally {
      loader.destroy();
    }
  });

  test('a candidate cannot introduce a self dependency into a previously valid resource', async () => {
    const { loader, type } = setup();
    const source: Definition = { revision: 1 };
    const parent = await loader.load({ type, source });
    const previous = parent.payload;
    source.dependencies = [source];

    await expect(loader.reload({ type, source })).rejects.toThrow(/dependency cycle/);
    expect(parent.payload).toBe(previous);
    expect(previous.disposed).toBe(false);
    expect(loader.inspect()).toHaveLength(1);
    source.dependencies = [];
    source.revision = 2;
    await loader.reload({ type, source });
    expect(parent.payload.revision).toBe(2);
    loader.destroy();
  });

  test('simultaneous candidate dependency edges cannot publish a mutual cycle', async () => {
    const { loader, type } = setup();
    const first: Definition = { revision: 1 };
    const second: Definition = { revision: 2 };
    await loader.load([
      { type, source: first },
      { type, source: second },
    ]);
    first.dependencies = [second];
    second.dependencies = [first];

    const results = await Promise.allSettled([loader.reload({ type, source: first }), loader.reload({ type, source: second })]);
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter(result => result.status === 'rejected')).toHaveLength(1);
    const rejected = results.find(result => result.status === 'rejected');
    expect(rejected?.status === 'rejected' && String(rejected.reason)).toMatch(/dependency cycle/);
    expect(loader.inspect()).toHaveLength(2);
    expect(loader.inspect().reduce((count, row) => count + row.dependencies.length, 0)).toBe(1);
    loader.destroy();
    expect(type.payloads.every(payload => payload.disposed)).toBe(true);
  });

  test('a retired-payload disposal error cannot undo an accepted replacement', async () => {
    const { loader, type } = setup();
    const source: Definition = { revision: 1, dependencies: [{ revision: 1 }] };
    const resource = await loader.load({ type, source });
    const previous = resource.payload;
    source.revision = 2;
    source.dependencies = [{ revision: 2 }];

    type.onDispose = () => {
      throw new Error('Retired payload cleanup failed');
    };

    await expect(loader.reload({ type, source })).resolves.toBe(resource);
    expect(resource.payload.revision).toBe(2);
    expect(previous.disposed).toBe(true);
    expect(previous.dependencies[0]?.payload.disposed).toBe(true);
    expect(loader.inspect()).toHaveLength(2);
    loader.destroy();
  });

  test('a cancelled candidate finishing after a newer accepted reload cannot overwrite it', async () => {
    const { loader, type } = setup();
    const source: Definition = { revision: 1 };
    const parent = await loader.load({ type, source });
    const pending = gate();
    const started = gate();
    source.revision = 2;
    source.pause = pending.promise;
    const cancel = new AbortController();
    const operation = loader.reload({ type, source }, { signal: cancel.signal });
    const rejected = Promise.allSettled([operation]);
    // Let the factory enter its explicit gate before requesting the successor.
    queueMicrotask(() => queueMicrotask(started.resolve));
    await started.promise;
    cancel.abort();
    await expect(rejected).resolves.toMatchObject([{ status: 'rejected', reason: { name: 'AbortError' } }]);
    source.pause = undefined;
    source.revision = 3;
    await loader.reload({ type, source });
    pending.resolve();
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(parent.payload.revision).toBe(3);
    expect(type.payloads.find(payload => payload.revision === 2)?.disposed).toBe(true);
    expect(loader.inspect()).toHaveLength(1);
    loader.destroy();
  });

  test('publication listener release waits until the transaction has retired its previous payload', async () => {
    const { loader, type } = setup();
    const owner = loader.createScope();
    const source: Definition = { revision: 1 };
    const parent = await owner.load({ type, source });
    source.revision = 2;

    type.onCommit = () => {
      owner.destroy();
      expect(parent.payload.disposed).toBe(false);
    };

    await expect(owner.reload({ type, source })).rejects.toMatchObject({ name: 'AbortError' });
    expect(type.payloads.every(payload => payload.disposed)).toBe(true);
    expect(loader.inspect()).toHaveLength(0);
    loader.destroy();
  });

  test('shutdown requested from commit does not tear down factories or candidate dependencies mid-publication', async () => {
    const { loader, type } = setup();
    const source: Definition = { revision: 1, dependencies: [{ revision: 1 }] };
    const resource = await loader.load({ type, source });
    source.revision = 2;
    source.dependencies = [{ revision: 2 }];

    type.onCommit = () => {
      loader.destroy();
      expect(resource.payload.disposed).toBe(false);
    };

    await expect(loader.reload({ type, source })).rejects.toMatchObject({ name: 'AbortError' });
    expect(type.payloads.every(payload => payload.disposed)).toBe(true);
    expect(loader.inspect()).toHaveLength(0);
  });

  test.each(['throw', 'abort'] as const)(
    'shutdown during a %s still disposes the rejected parent before its dependencies',
    async outcome => {
      const { loader, type } = setup();
      const source: Definition = { revision: 1, dependencies: [{ revision: 1 }] };
      await loader.load({ type, source });
      source.revision = 2;
      source.dependencies = [{ revision: 2 }];
      const cancel = new AbortController();
      const aliveDuringCleanup: boolean[] = [];

      type.onCommit = () => {
        loader.destroy();

        if (outcome === 'throw') {
          throw new Error('Rejected publication while closing');
        }

        cancel.abort();
      };

      type.onDispose = () => {
        const candidate = type.payloads.find(payload => payload.revision === 2 && payload.dependencies.length > 0);
        aliveDuringCleanup.push(candidate?.dependencies[0]?.payload.disposed === false);
      };

      await expect(loader.reload({ type, source }, { signal: cancel.signal })).rejects.toThrow();
      await new Promise(resolve => setTimeout(resolve, 0));
      expect(aliveDuringCleanup).toEqual([true]);
      expect(type.payloads.every(payload => payload.disposed)).toBe(true);
      expect(loader.inspect()).toHaveLength(0);
    },
  );

  test('shutdown drains a separately destroyed owner before clearing its claim indexes', async () => {
    const { loader, type } = setup();
    const sibling = loader.createScope();
    const independent = await sibling.load({ type, source: { revision: 99 } });
    const source: Definition = { revision: 1 };
    await loader.load({ type, source });
    source.revision = 2;

    type.onCommit = () => {
      loader.destroy();
      sibling.destroy();
    };

    await expect(loader.reload({ type, source })).rejects.toMatchObject({ name: 'AbortError' });
    expect(independent.payload.disposed).toBe(true);
    expect(type.payloads.every(payload => payload.disposed)).toBe(true);
  });

  test('cancelled transaction cleanup runs while its candidate dependencies are still alive', async () => {
    const { loader, type } = setup();
    const source: Definition = { revision: 1, dependencies: [{ revision: 1 }] };
    const resource = await loader.load({ type, source });
    const previous = resource.payload;
    source.revision = 2;
    source.dependencies = [{ revision: 2 }];
    const cancel = new AbortController();
    const dependenciesAliveDuringCleanup: boolean[] = [];

    type.onCommit = () => {
      cancel.abort();
    };

    type.onDispose = () => {
      const candidate = type.payloads.find(payload => payload.revision === 2 && payload.dependencies.length > 0);
      dependenciesAliveDuringCleanup.push(candidate?.dependencies[0]?.payload.disposed === false);
    };

    await expect(loader.reload({ type, source }, { signal: cancel.signal })).rejects.toMatchObject({ name: 'AbortError' });
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(dependenciesAliveDuringCleanup).toEqual([true]);
    expect(resource.payload).toBe(previous);
    expect(type.payloads.filter(payload => payload.revision === 2).every(payload => payload.disposed)).toBe(true);
    loader.destroy();
  });

  test('shutdown in the decoder continuation gap still disposes its constructed result exactly once', async () => {
    const loader = new Loader();
    const dispose = vi.fn();
    class LateType extends AssetType<undefined, object> {
      public readonly id = 'test.decoder-continuation';

      public createFactory(): AssetFactory<undefined, object> {
        return {
          create: async () => {
            queueMicrotask(() =>
              queueMicrotask(() => {
                loader.destroy();
              }),
            );

            return {};
          },
          dispose,
        };
      }
    }
    const type = new LateType();
    loader._installAssetTypes([type]);

    await expect(loader.load({ type })).rejects.toMatchObject({ name: 'AbortError' });
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(loader.inspect()).toHaveLength(0);
  });

  test('in-place adapters reject parsed reload descriptors before building a disposable candidate', async () => {
    let creations = 0;
    class ParsedType extends AssetType<undefined, { revision: number }> {
      public readonly id = 'test.parsed-resource';

      public createFactory(): AssetFactory<undefined, { revision: number }> {
        return {
          create: async () => ({ revision: ++creations }),
          reload: {
            prepare: () => ({ commit: () => {}, rollback: () => {}, dispose: () => {} }),
          },
        };
      }
    }
    const loader = new Loader();
    const type = new ParsedType();
    loader._installAssetTypes([type]);
    const descriptor = { type, parse: (raw: unknown) => (raw as { revision: number }).revision };
    expect(await loader.load(descriptor)).toBe(1);

    await expect(loader.reload(descriptor)).rejects.toThrow('Parsed reload descriptors require a value factory');
    expect(creations).toBe(1);
    expect(loader.peek(descriptor)).toBe(1);
    loader.destroy();
  });

  test('repeated dependency changes keep only the current generation and its dependency alive', async () => {
    const { loader, type } = setup();
    const source: Definition = { revision: 0, dependencies: [{ revision: 0 }] };
    await loader.load({ type, source });

    for (let revision = 1; revision <= 30; revision++) {
      source.revision = revision;
      source.dependencies = [{ revision }];
      await loader.reload({ type, source });
      expect(loader.inspect()).toHaveLength(2);
      expect(type.payloads.filter(payload => !payload.disposed)).toHaveLength(2);
    }

    loader.destroy();
    expect(type.payloads.filter(payload => !payload.disposed)).toHaveLength(0);
  });
});
