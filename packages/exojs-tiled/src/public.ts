// Side-effect-free public API for @codexo/exojs-tiled.
// No registration is performed on import.

export { type TiledLoadOptions } from './tiledOptions';
export { tiledExtension } from './tiledExtension';
export { TiledSourceAssetType, tiledSourceType } from './tiledSourceType';
export { TiledTileMapAssetType, tileMapType } from './tileMapType';

// ── Raw Tiled JSON (TMJ/TSJ) types ──────────────────────────────────────────
export type {
  TiledAnimationFrameData,
  TiledChunkData,
  TiledClassPropertyValueData,
  TiledEmbeddedTilesetRefData,
  TiledExternalTilesetRefData,
  TiledGroupLayerData,
  TiledImageLayerData,
  TiledLayerData,
  TiledLayerDataBase,
  TiledMapData,
  TiledObjectAlignment,
  TiledObjectData,
  TiledObjectLayerData,
  TiledOrientation,
  TiledPointData,
  TiledPropertyData,
  TiledPropertyType,
  TiledRenderOrder,
  TiledTemplateData,
  TiledTemplateField,
  TiledTextData,
  TiledTileData,
  TiledTileLayerData,
  TiledTilesetData,
  TiledTilesetRefData,
  TiledWangColorData,
  TiledWangSetData,
  TiledWangTileData,
} from './data';

// ── Parsed source model ─────────────────────────────────────────────────────
export type { TiledLayerType } from './TiledLayer';
export { createTiledLayer, TiledGroupLayer, TiledImageLayer, TiledLayer, TiledObjectLayer, TiledTileLayer } from './TiledLayer';
export { TiledMap } from './TiledMap';
export { TiledObject } from './TiledObject';
export type { TiledTilesetResources } from './TiledTileset';
export { TiledTileset } from './TiledTileset';

// ── Tile-object anchoring ─────────────────────────────────────────────────────
export type { TiledResolvedObjectAlignment } from './objectAlignment';
export { getTiledObjectAnchorOffset, resolveTiledObjectAlignment, TILED_OBJECT_ALIGNMENTS } from './objectAlignment';

// ── Wangset conversion ────────────────────────────────────────────────────────
export { tiledWangSetToWangSet } from './wangSets';

// ── Validation ───────────────────────────────────────────────────────────────
export { TiledFormatError } from './validate';

// ── Module augmentation - typed load calls ───────────────────────────────────
import type { TileMap } from '@codexo/exojs/tilemap';

import type { TiledMap } from './TiledMap';

// No `.tmj` entry in ExtensionKindMap: importing this package installs nothing,
// so typing a bare `.tmj` path as a TileMap would claim a decoder the
// application may not have. Name the map with `{ type: TiledTileMapAssetType, source }`, or
// opt the suffix in with `tiledExtension` and declare it in the application.
declare module '@codexo/exojs/assets' {
  interface AssetDefinitions {
    tileMap: {
      resource: TileMap;
      config: { source: string; format?: 'tiled' };
      // `TiledTileMapAssetType` keeps the default leaf, so its catalog handle is an
      // `AssetRef<TileMap>` rather than the map itself.
      isValue: true;
    };
    tiledSource: {
      resource: TiledMap;
      config: { source: string; format?: 'tiled' };
      /** See `tileMap` - `tiledSourceType` keeps the default leaf too. */
      isValue: true;
    };
  }
}
