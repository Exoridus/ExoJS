import { AssetRef } from '@codexo/exojs';
import type { TileMap, TileMapSchema } from '@codexo/exojs/tilemap';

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
 * Like every path-backed handle it belongs to the first application loader
 * that claims it, so create one per application rather than sharing a
 * module-level instance.
 *
 * `Schema` types the loaded map's layer, tileset and object names. Generated
 * asset types supply it from the authored file; without it every name is a
 * plain string.
 *
 * @example
 * ```ts
 * const { world } = await this.assets.load({ world: new TiledTileMap('maps/world.tmj') });
 *
 * this.root.addChild(new TileMapNode(world));
 * ```
 */
export class TiledTileMap<Schema extends TileMapSchema = TileMapSchema> extends AssetRef<TileMap<Schema>> {
  public constructor(source: string, options?: TiledLoadOptions) {
    // The schema is a static description of the file this type loads; the
    // runtime map is the same object whatever schema the reference names.
    super(tileMapType as never, source, options);
  }
}
