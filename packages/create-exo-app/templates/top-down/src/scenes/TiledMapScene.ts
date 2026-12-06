import type { TileMap } from '@codexo/exojs/tilemap';
import { TiledTileMapAssetType } from '@codexo/exojs-tiled';

import { TopDownScene } from './TopDownScene';

/**
 * The level loaded from `public/assets/town-square.tmj`, edited in Tiled.
 *
 * Loading `{ type: TiledTileMapAssetType, source: url }` parses the Tiled source and converts it to the
 * runtime `TileMap`, tileset collision shapes and tile properties included.
 * The tileset image is resolved relative to the map file, so both live in
 * `public/assets/`. The map belongs to this scene's loader and is released
 * with the scene.
 */
export class TiledMapScene extends TopDownScene {
  protected override async loadMap(): Promise<TileMap> {
    return await this.loader.load({ type: TiledTileMapAssetType, source: 'town-square.tmj' });
  }
}
