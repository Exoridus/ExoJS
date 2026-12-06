import type { AssetFactory } from '@codexo/exojs';
import { type AssetRequest, AssetType } from '@codexo/exojs';
import { TileMap } from '@codexo/exojs/tilemap';

import { tileMapFormat } from './tiledFormat';
import { resolveTiledOptions, type TiledLoadOptions } from './tiledOptions';
import { tiledSourceType } from './tiledSourceType';

/**
 * Loads a Tiled `.tmj` map as the format-independent runtime {@link TileMap} -
 * the common case. Name the class in a request to load one; the first request
 * installs the type on that application:
 * `load({ type: TiledTileMapAssetType, source: 'world.tmj' })`.
 *
 * The `.tmj` itself is acquired once as a `tiledSource` dependency, so loading
 * both the runtime map and the source model for one URL shares a single
 * download and a single parsed document.
 */
export class TiledTileMapAssetType extends AssetType<void, TileMap, TiledLoadOptions> {
  public readonly id = tileMapFormat.id;
  public override readonly extensions = tileMapFormat.extensions;
  public override readonly _token = TileMap;

  public override resourceIdentity({ options }: AssetRequest<TiledLoadOptions>): string {
    return resolveTiledOptions(options).format;
  }

  /**
   * The runtime map has no source data of its own: it is built from the
   * `tiledSource` asset its factory loads. Acquiring the document here as well
   * would download, parse and validate it a second time under a second
   * identity.
   */
  public override unacquiredSource(): { source: void } {
    return { source: undefined };
  }

  public createFactory(): AssetFactory<void, TileMap, TiledLoadOptions> {
    return {
      async create(_source, context) {
        const tiledMap = await context.dependencies.load({ type: tiledSourceType, source: context.source, ...context.options });

        return tiledMap.toTileMap();
      },
    };
  }
}

/**
 * The shared instance of {@link TiledTileMapAssetType}, for extension lists
 * (`tiledExtension` installs it) and other SDK uses that need an instance.
 * Requests name the class.
 */
export const tileMapType = new TiledTileMapAssetType();
