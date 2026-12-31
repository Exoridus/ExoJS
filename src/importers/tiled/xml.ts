import type { Extension } from '#core/extensions/Extension';
import type { TileMap } from '#tilemap/TileMap';
import { tilemapExtension } from '#tilemap/tilemapExtension';

import { tileMapXmlFormat } from './tiledFormat';
import { type TiledMap, TiledSourceBase } from './TiledMap';
import type { TiledLoadOptions } from './tiledOptions';
import { readTiledXml } from './tiledXml';
import { TiledRuntimeBase } from './tileMapType';

/** Loads a TMX or mixed-format map as a parsed {@link TiledMap}, sharing the source with {@link TiledXmlTileMapAssetType}. */
export class TiledXmlSourceAssetType extends TiledSourceBase {
  public readonly id = 'tiledXmlSource';
  protected override readonly readXml = readTiledXml;
}

const sourceType = new TiledXmlSourceAssetType();

/**
 * Loads native Tiled maps as runtime {@link TileMap} instances.
 * Use this type for a JSON map too when it references TSX tilesets or TX templates.
 */
export class TiledXmlTileMapAssetType extends TiledRuntimeBase {
  public readonly id = tileMapXmlFormat.id;
  public override readonly extensions = tileMapXmlFormat.extensions;
  protected readonly sourceType = sourceType;
}

/** Opt in to bare `.tmx` paths. Loading by asset type class needs no extension. */
export const tiledXmlExtension: Extension = Object.freeze({
  id: '@codexo/exojs/tiled/xml',
  dependencies: [tilemapExtension],
  assets: [new TiledXmlTileMapAssetType(), sourceType],
});

declare module '@codexo/exojs/assets' {
  interface AssetDefinitions {
    tileMapXml: {
      resource: TileMap;
      config: { source: string } & TiledLoadOptions;
      isValue: true;
    };
    tiledXmlSource: {
      resource: TiledMap;
      config: { source: string } & TiledLoadOptions;
      isValue: true;
    };
  }
}
