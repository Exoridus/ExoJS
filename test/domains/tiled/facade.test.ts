import { TileMap, TileMapBand, tilemapExtension, TileMapNode, TileMapView } from '@codexo/exojs/tilemap';
import { describe, expect, it } from 'vitest';

import * as tiled from '../../../src/importers/tiled/public';
import { validateTiledMapData } from '../../../src/importers/tiled/validate';

describe('@codexo/exojs/tiled runtime boundary', () => {
  it('leaves the runtime exports with @codexo/exojs/tilemap', () => {
    for (const name of [
      'TileMap',
      'TileMapNode',
      'TileMapView',
      'TileMapBand',
      'TileLayerNode',
      'TileLayer',
      'TileSet',
      'tilemapExtension',
    ]) {
      expect(tiled).not.toHaveProperty(name);
    }
  });

  it('converts parsed Tiled data into the canonical runtime graph', () => {
    const data = validateTiledMapData(
      {
        type: 'map',
        version: '1.10',
        orientation: 'orthogonal',
        renderorder: 'right-down',
        width: 2,
        height: 2,
        tilewidth: 16,
        tileheight: 16,
        infinite: false,
        layers: [],
        tilesets: [],
      },
      'map.tmj',
    );
    const map = new tiled.TiledMap('map.tmj', data, []).toTileMap();
    const node = new TileMapNode(map);
    const view = map.createView({ bands: { stage: [] } });

    try {
      expect(map).toBeInstanceOf(TileMap);
      expect(tiled.tileMapType._token).toBe(TileMap);
      expect(view).toBeInstanceOf(TileMapView);
      expect(view.band('stage')).toBeInstanceOf(TileMapBand);
    } finally {
      view.destroy();
      node.destroy();
      map.destroy();
    }
  });

  it('shares the runtime extension and its renderer', () => {
    expect(tiled.tiledExtension.dependencies).toContain(tilemapExtension);
    expect(tilemapExtension.renderers).toBeDefined();
  });
});
