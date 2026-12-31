// Side-effect-free public API for @codexo/exojs/ldtk.
// No registration is performed on import.

// ── Extension wiring ──────────────────────────────────────────────────────────
export { ldtkExtension } from './ldtkExtension';
export { LdtkMapAssetType, ldtkMapType, LdtkProjectAssetType, ldtkProjectType } from './ldtkTypes';

// ── Parsed source model ───────────────────────────────────────────────────────
export type { LdtkSchema } from './LdtkMap';
export { LdtkMap } from './LdtkMap';
export type { LdtkRuntimeOptions } from './LdtkProject';
export { LdtkProject } from './LdtkProject';
export { ldtkToMapWorld } from './ldtkToMapWorld';
export type { LdtkToTileMapOptions } from './ldtkToTileMap';
export {
  createLdtkIntGridCellSource,
  getLdtkIntGridValueAt,
  ldtkIntGridCsvProperty,
  ldtkIntGridValuesProperty,
  ldtkToTileMap,
} from './ldtkToTileMap';

// ── Raw LDtk JSON types ───────────────────────────────────────────────────────
export type {
  LdtkData,
  LdtkDefs,
  LdtkEntityInstance,
  LdtkFieldEnumType,
  LdtkFieldInstance,
  LdtkIntGridValueDef,
  LdtkLayerDef,
  LdtkLayerInstance,
  LdtkLayerType,
  LdtkLevel,
  LdtkLevelNeighbour,
  LdtkTileCustomData,
  LdtkTileData,
  LdtkTileEnumTag,
  LdtkTilesetDef,
  LdtkWorldData,
  LdtkWorldLayout,
} from './LdtkData';
export { isLdtkFieldEnumType, LDTK_FLIP_NONE, LDTK_FLIP_X, LDTK_FLIP_XY, LDTK_FLIP_Y } from './LdtkData';

// ── Validation ────────────────────────────────────────────────────────────────
export { LdtkFormatError } from './validate';

// ── Module augmentation - typed load calls ────────────────────────────────────
import type { LdtkMap } from './LdtkMap';
import type { LdtkProject } from './LdtkProject';

// No `.ldtk` entry in ExtensionKindMap: importing this package installs
// nothing, so typing a bare `.ldtk` path would claim a decoder the application
// may not have. Name the class instead - `{ type: LdtkMap, source }` - or opt
// the suffix in with `ldtkExtension` and declare it in the application.
declare module '#assets/AssetDefinitions' {
  interface AssetDefinitions {
    ldtkProject: {
      resource: LdtkProject;
      config: { source: string };
      /** See `ldtkMap` - `ldtkProjectType` keeps the default leaf too. */
      isValue: true;
    };
    ldtkMap: {
      resource: LdtkMap;
      config: { source: string };
      // `ldtkMapType` keeps the default leaf, so its catalog handle is an
      // `AssetRef<LdtkMap>` rather than the map itself.
      isValue: true;
    };
  }
}
