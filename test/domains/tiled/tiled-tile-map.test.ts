import { Loader } from '@codexo/exojs/assets';
import { TileMap } from '@codexo/exojs/tilemap';
import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest';

import { TiledMap, tiledSourceType } from '../../../src/importers/tiled/TiledMap';
import { TiledTileMapAssetType } from '../../../src/importers/tiled/tileMapType';
import { loadFixture } from './type-context';

// Tile-free, so loading needs no texture decoding: only the dispatch is under test.
const minimal = JSON.stringify({
  ...(loadFixture('minimal.tmj') as object),
  tilesets: [],
  layers: [
    { id: 1, name: 'Ground', type: 'tilelayer', visible: true, x: 0, y: 0, width: 4, height: 4, opacity: 1, data: Array(16).fill(0) },
  ],
});

const stubFetch = (): ReturnType<typeof vi.fn> => {
  const fetchMock = vi.fn(async () => new Response(minimal, { headers: { 'content-type': 'application/json' } }));

  vi.stubGlobal('fetch', fetchMock);

  return fetchMock;
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('loading Tiled maps by asset type class', () => {
  it('loads a runtime TileMap on a loader that installed no Tiled type', async () => {
    const fetchMock = stubFetch();
    const loader = new Loader({ basePath: '/' });

    expect(loader.hasAssetType('tileMap')).toBe(false);

    const { world } = await loader.load({ world: { type: TiledTileMapAssetType, source: 'maps/minimal.tmj' } });

    expectTypeOf(world).toEqualTypeOf<TileMap>();
    expect(world).toBeInstanceOf(TileMap);
    expect(world.getTileLayer('Ground')).toBeDefined();
    expect(loader.hasAssetType('tileMap')).toBe(true);
    expect(loader.hasAssetType('tiledSource')).toBe(true);
    // Bare-path resolution stays an explicit opt-in.
    expect(loader.resolveExtensionType('tmj')).toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    loader.destroy();
  });

  it('shares one download with the source model of the same map', async () => {
    const fetchMock = stubFetch();
    const loader = new Loader({ basePath: '/' });

    const [map, source] = await loader.load([
      { type: TiledTileMapAssetType, source: 'maps/minimal.tmj' },
      { type: TiledMap, source: 'maps/minimal.tmj' },
    ]);

    expect(map).toBeInstanceOf(TileMap);
    expect(source).toBeInstanceOf(TiledMap);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    loader.destroy();
  });

  it('TiledMap names its own asset type', () => {
    expect(TiledMap.assetType).toBe(tiledSourceType);
    expect(tiledSourceType._token).toBe(TiledMap);
  });
});
