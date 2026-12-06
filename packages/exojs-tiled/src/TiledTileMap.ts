import { AssetRef } from '@codexo/exojs';
import type { TileMap } from '@codexo/exojs/tilemap';

import type { TiledLoadOptions } from './tiledOptions';
import { tileMapType } from './tileMapType';

/**
 * A Tiled `.tmj` map, named by its path, that loads as a format-independent
 * runtime {@link TileMap}. No extension or registration is needed: the first
 * load installs the Tiled asset types on that application only.
 *
 * It is a path-backed {@link AssetRef}: loading it resolves to the map, and
 * {@link AssetRef.value} holds the map once it is ready. The map's tileset
 * images, external tilesets and templates are loaded as its dependencies and
 * live as long as it is claimed.
 *
 * @example
 * ```ts
 * const { world } = await this.assets.load({ world: new TiledTileMap('maps/world.tmj') });
 *
 * this.root.addChild(new TileMapNode(world));
 * ```
 */
export class TiledTileMap extends AssetRef<TileMap> {
  public constructor(source: string, options?: TiledLoadOptions) {
    super(tileMapType, source, options);
  }
}
