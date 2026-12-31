import { GridSpace } from '@codexo/exojs/navigation';
import { Texture, TextureRegion } from '@codexo/exojs/rendering';
import { type ResolvedTile, TILE_TRANSFORM_IDENTITY, TileLayer, TileSet } from '@codexo/exojs/tilemap';

const loaded = { x: 0, y: 0, width: 16, height: 12 };
const canvas = document.createElement('canvas');
canvas.width = 64;
canvas.height = 32;
const tileset = new TileSet({
  name: 'Path',
  texture: new TextureRegion(new Texture(canvas), { x: 0, y: 0, width: 64, height: 32 }),
  tileWidth: 32,
  tileHeight: 32,
  tileCount: 2,
  columns: 2,
});
tileset.setDefinitions([{ localTileId: 1, properties: { moveCost: 4 } }]);
const ground = new TileLayer({
  id: 1,
  name: 'terrain',
  width: loaded.width,
  height: loaded.height,
  tileWidth: 32,
  tileHeight: 32,
  tilesets: [tileset],
});

for (let x = 0; x < loaded.width; x++) {
  ground.setTileAt(x, 5, { tileset, localTileId: 0, transform: TILE_TRANSFORM_IDENTITY });
}

// #region guide:tilemap-bridge
// The pathfinding package has no tilemap dependency. The bridge is this
// function, which lives in the game and answers out of whatever the map stores.
const walkCost = (tile: ResolvedTile | null): number => {
  if (tile === null) {
    return 0;
  }

  const definition = tile.tileset.getTileDefinition(tile.localTileId);

  // A tile with authored collision geometry is solid; everything else is
  // walkable, with the terrain's own cost if the map carries one.
  if (definition?.collision !== undefined) {
    return 0;
  }

  return typeof definition?.properties?.moveCost === 'number' ? definition.properties.moveCost : 1;
};

const navigation = GridSpace.from(loaded.width, loaded.height, (x, y) => walkCost(ground.getTileAt(x, y)), {
  originX: loaded.x,
  originY: loaded.y,
  cellSize: ground.tileWidth,
});
// #endregion guide:tilemap-bridge

// #region guide:tilemap-edit
const setTile = (x: number, y: number, tile: ResolvedTile): void => {
  ground.setTileAt(x, y, tile);
  navigation.setCost(x, y, walkCost(tile));
};
// #endregion guide:tilemap-edit

setTile(4, 5, { tileset, localTileId: 1, transform: TILE_TRANSFORM_IDENTITY });
console.log('Updated path cost', walkCost(ground.getTileAt(4, 5)));
