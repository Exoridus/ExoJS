import type { Extension } from '#core/extensions/Extension';
import { tilemapExtension } from '#tilemap/tilemapExtension';

import { ldtkMapType, ldtkProjectType } from './ldtkTypes';

/**
 * LDtk extension descriptor: the opt-in for bare `.ldtk` paths.
 *
 * Loading by class needs no extension - `{ type: LdtkMap, source }` or
 * `{ type: LdtkProject, source }` installs the type on first use. List this
 * descriptor only when the application should also resolve a bare
 * `'world.ldtk'` to an {@link LdtkMap}; to type such literal paths, add
 * `interface ExtensionKindMap { ldtk: 'ldtkMap' }` to a
 * `declare module '#assets/AssetDefinitions'` block in the application.
 *
 * Installs two asset types:
 * - {@link ldtkMapType} - `loader.load({ type: ldtkMapType, source: 'world.ldtk' })` reads
 *   the `.ldtk` document, loads all referenced tileset images, and returns a
 *   fully assembled {@link LdtkMap} with one runtime
 *   {@link import('@codexo/exojs/tilemap').TileMap} per level.
 * - {@link ldtkProjectType} - `loader.load({ type: ldtkProjectType, source: 'world.ldtk' })`
 *   returns the world layout and tileset atlases only, for games that load
 *   levels on demand.
 *
 * Depends on {@link tilemapExtension} so that snapshot construction always
 * materialises the generic tilemap runtime before the LDtk adapter.
 *
 * Pass it to the application that should have it via
 * `ApplicationOptions.extensions`.
 */
export const ldtkExtension: Extension = Object.freeze({
  id: '@codexo/exojs/ldtk',
  dependencies: [tilemapExtension],
  assets: [ldtkMapType, ldtkProjectType],
});
