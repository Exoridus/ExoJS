import type { Extension } from '#core/extensions/Extension';
import { tilemapExtension } from '#tilemap/tilemapExtension';

import { tiledSourceType } from './tiledSourceType';
import { tileMapType } from './tileMapType';

/**
 * Tiled extension descriptor: the opt-in for bare `.tmj` paths.
 *
 * Loading a map by class needs no extension - `{ type: TiledTileMapAssetType, source }`, or
 * `{ type: TiledMap, source }` for the source model, installs the types on
 * first use. List this descriptor only when the application should also
 * resolve a bare `'world.tmj'` to a {@link TileMap}; to type such literal paths,
 * add `interface ExtensionKindMap { tmj: 'tileMap' }` to a
 * `declare module '@codexo/exojs/assets'` block in the application.
 *
 * Installs two asset types:
 * - {@link TiledTileMapAssetType} - `loader.load({ type: TiledTileMapAssetType, source: 'world.tmj' })` returns
 *   a format-independent runtime {@link TileMap} (common case).
 * - {@link tiledSourceType} - `loader.load({ type: tiledSourceType, source: 'world.tmj' })`
 *   returns the raw parsed {@link TiledMap} source model (advanced/diagnostic).
 *
 * Depends on {@link tilemapExtension} so that snapshot construction always
 * materialises the generic tilemap runtime before the Tiled adapter.
 *
 * Pass it to the application that should have it via
 * `ApplicationOptions.extensions`.
 */
export const tiledExtension: Extension = Object.freeze({
  id: '@codexo/exojs/tiled',
  dependencies: [tilemapExtension],
  // Localized erasure cast: typed types (Options=TiledLoadOptions) meet the
  // untyped Extension.assets contract here. Runtime behavior is unaffected.
  assets: [tileMapType, tiledSourceType],
});
