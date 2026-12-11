import { type AssetRef } from '#assets/AssetRef';
import { coreAssetTypes } from '#assets/coreAssetTypes';
import { Loader } from '#assets/Loader';
import { materializeAssetTypes } from '#extensions/materialize';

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
const subscribeSceneListener = (ref: AssetRef<unknown>): WeakRef<object> => {
  const scene = { name: 'gameplay' };

  ref.onChanged.add(() => void scene);

  return new WeakRef(scene);
};

describe('value-asset ref retention', () => {
  afterEach(() => {
    global.fetch = originalFetch;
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
});
