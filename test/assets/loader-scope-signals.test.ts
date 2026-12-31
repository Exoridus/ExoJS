import { coreAssetTypes } from '#assets/coreAssetTypes';
import { Loader } from '#assets/Loader';
import { materializeAssetTypes } from '#core/extensions/materialize';

const originalFetch = global.fetch;

describe('LoaderScope signals after destroy', () => {
  afterEach(() => {
    global.fetch = originalFetch;
  });

  test('a fetch settling after the scope is destroyed reaches none of its listeners', async () => {
    let resolveFetch!: (response: Response) => void;
    global.fetch = vi.fn(
      () =>
        new Promise<Response>(resolve => {
          resolveFetch = resolve;
        }),
    );
    const loader = new Loader();
    materializeAssetTypes(loader, coreAssetTypes);
    const scope = loader.createScope({ name: 'level' });
    const calls: string[] = [];
    scope.onLoadProgress.add(() => calls.push('progress'));
    scope.onLoadComplete.add(() => calls.push('complete'));
    scope.onLoadError.add(() => calls.push('error'));

    const pending = scope.load('level.json').catch(() => undefined);
    await Promise.resolve();
    scope.destroy();
    resolveFetch({
      ok: true,
      status: 200,
      statusText: 'OK',
      json: async () => ({}),
      text: async () => '{}',
      arrayBuffer: async () => new ArrayBuffer(0),
    } as unknown as Response);
    await pending;
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(calls).toEqual([]);
    expect(scope.onLoadComplete.count).toBe(0);
    loader.destroy();
  });
});
