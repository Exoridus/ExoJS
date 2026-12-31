import { type LoaderScope } from '@codexo/exojs/assets';
import { MapWorld, MapWorldRuntime } from '@codexo/exojs/tilemap';
import { TiledTileMapAssetType } from '@codexo/exojs/tiled';

// #region guide:tiled-world
export const createTiledWorld = (scope: LoaderScope): MapWorldRuntime => {
  const world = new MapWorld({
    name: 'overworld',
    levels: [
      {
        id: 'town',
        name: 'Town',
        index: 0,
        external: true,
        neighbours: [],
        bounds: { x: 0, y: 0, width: 640, height: 480 },
        properties: {},
      },
    ],
  });

  return new MapWorldRuntime({
    world,
    scope,
    load: context => context.scope.load({ type: TiledTileMapAssetType, source: `${context.level.id}.tmj` }),
  });
};
// #endregion guide:tiled-world
