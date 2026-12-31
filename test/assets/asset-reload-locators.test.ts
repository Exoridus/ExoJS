import type { AssetFactory } from '#assets/AssetFactory';
import { Assets } from '#assets/Assets';
import { type AssetSourceCodec, jsonSourceCodec } from '#assets/AssetSourceCodec';
import { AssetType } from '#assets/AssetType';
import { coreAssetTypes } from '#assets/coreAssetTypes';
import { LoadPriority } from '#assets/Loader';
import { Loader } from '#assets/Loader';
import { resolveSubAssetPath } from '#assets/utils';
import { materializeAssetTypes } from '#core/extensions/materialize';

interface Definition {
  child: string;
}

interface Composite {
  child: unknown;
}

type DependencyMode = 'get-descriptor' | 'get-path' | 'load-group' | 'load-path' | 'load-catalog' | 'load-background';

class LocatorCompositeType extends AssetType<Definition | undefined, Composite, undefined, string> {
  public readonly id = 'test.reload-locators';
  public override readonly leaf = 'none' as const;
  public override readonly codec = jsonSourceCodec as AssetSourceCodec<Definition, string>;

  public definition: Definition = { child: 'old.json' };

  public constructor(private readonly _mode: DependencyMode) {
    super();
  }

  public createFactory(): AssetFactory<Definition | undefined, Composite> {
    return {
      create: async (source, context) => {
        const path = resolveSubAssetPath((source ?? this.definition).child, context.source) as `${string}.json`;
        const descriptor = { type: 'json', source: path } as const;
        let child: unknown;

        switch (this._mode) {
          case 'get-descriptor':
            child = await context.dependencies.get(descriptor).loaded;
            break;
          case 'get-path':
            child = await context.dependencies.get(path).loaded;
            break;
          case 'load-path':
            child = await context.dependencies.load(path);
            break;
          case 'load-catalog':
            child = (await context.dependencies.load(Assets.from({ child: descriptor }))).child;
            break;
          case 'load-background':
            child = await context.dependencies.load(descriptor, { priority: LoadPriority.Background });
            break;
          case 'load-group':
            child = (await context.dependencies.load({ child: descriptor })).child;
            break;
        }

        return { child };
      },
      reload: {
        prepare: (resources, candidate) => {
          const previous = resources.map(resource => resource.child);

          return {
            commit: () =>
              resources.forEach(resource => {
                resource.child = candidate.child;
              }),
            rollback: () =>
              resources.forEach((resource, index) => {
                resource.child = previous[index];
              }),
            dispose: () => {},
          };
        },
      },
    };
  }
}

let requests: string[];
let documents: Map<string, unknown>;

const createLoader = (basePath: string): Loader => {
  const loader = new Loader({ basePath });
  materializeAssetTypes(loader, coreAssetTypes);

  return loader;
};

beforeEach(() => {
  requests = [];
  documents = new Map();
  vi.stubGlobal('fetch', async (input: RequestInfo | URL): Promise<Response> => {
    const url = input instanceof Request ? input.url : String(input);
    requests.push(url);

    return new Response(JSON.stringify(documents.get(url) ?? { wrongLocation: url }), {
      headers: { 'Content-Type': 'application/json' },
    });
  });
});

afterEach(() => vi.unstubAllGlobals());

describe('reload locators and dependency base paths', () => {
  test.each(['/v1/', 'v1/'])('freezes the candidate URL before a base-path mutation: %s', async basePath => {
    const loader = createLoader(basePath);
    const url = `${basePath}config.json?locale=en`;
    documents.set(url, { revision: 1 });
    await loader.load('config.json?locale=en');
    documents.set(url, { revision: 2 });
    const reload = loader.reload('config.json?locale=en');
    loader.basePath = '/v2/';

    await expect(reload).resolves.toEqual({ revision: 2 });
    expect(requests).toEqual([url, url]);
    loader.destroy();
  });

  test('an absolute request reloads an existing relative asset from its original locator', async () => {
    const loader = createLoader('/v1/');
    documents.set('/v1/config.json', { revision: 1 });
    await loader.load('config.json');
    loader.basePath = '/v2/';
    documents.set('/v1/config.json', { revision: 2 });

    await expect(loader.reload('/v1/config.json')).resolves.toEqual({ revision: 2 });
    expect(requests).toEqual(['/v1/config.json', '/v1/config.json']);
    loader.destroy();
  });

  test.each<DependencyMode>(['get-descriptor', 'get-path', 'load-group', 'load-path', 'load-catalog', 'load-background'])(
    'reload dependencies preserve the original base with %s',
    async mode => {
      const loader = createLoader('/v1/');
      const type = new LocatorCompositeType(mode);
      loader._installAssetTypes([type]);
      documents.set('/v1/maps/parent.json', { child: 'old.json' });
      documents.set('/v1/maps/old.json', { revision: 1 });
      const descriptor = { type, source: 'maps/parent.json' };
      const resource = await loader.load(descriptor);
      documents.set('/v1/maps/parent.json', { child: 'new.json' });
      documents.set('/v1/maps/new.json', { revision: 2 });
      loader.basePath = '/v2/';

      expect(await loader.reload({ type, source: '/v1/maps/parent.json' })).toBe(resource);
      expect(resource.child).toEqual({ revision: 2 });
      expect(requests).toEqual(['/v1/maps/parent.json', '/v1/maps/old.json', '/v1/maps/parent.json', '/v1/maps/new.json']);
      expect(loader.inspect()).toHaveLength(2);
      await loader.load('public-scope.json');
      expect(requests.at(-1)).toBe('/v2/public-scope.json');
      loader.destroy();
    },
  );

  test('source-free regeneration preserves its original dependency base', async () => {
    const loader = createLoader('/v1/');
    const type = new LocatorCompositeType('load-path');
    loader._installAssetTypes([type]);
    const descriptor = { type };
    documents.set('/v1/old.json', { revision: 1 });
    const resource = await loader.load(descriptor);
    type.definition.child = 'new.json';
    documents.set('/v1/new.json', { revision: 2 });
    loader.basePath = '/v2/';

    expect(await loader.reload(descriptor)).toBe(resource);
    expect(resource.child).toEqual({ revision: 2 });
    expect(requests).toEqual(['/v1/old.json', '/v1/new.json']);
    loader.destroy();
  });

  test('direct composite regeneration preserves its original dependency base without fetching its source', async () => {
    const loader = createLoader('v1/');
    const type = new LocatorCompositeType('load-group');
    loader._installAssetTypes([type]);
    const source = { child: 'old.json' };
    documents.set('v1/old.json', { revision: 1 });
    const resource = await loader.load({ type, source });
    source.child = 'new.json';
    documents.set('v1/new.json', { revision: 2 });
    loader.basePath = 'v2/';

    expect(await loader.reload({ type, source })).toBe(resource);
    expect(resource.child).toEqual({ revision: 2 });
    expect(requests).toEqual(['v1/old.json', 'v1/new.json']);
    loader.destroy();
  });
});
