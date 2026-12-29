import type { AssetFactory } from '@codexo/exojs/assets';
import { type AssetRequest, AssetType } from '@codexo/exojs/assets';
import { TileMap } from '@codexo/exojs/tilemap';

import { tileMapFormat } from './tiledFormat';
import type { TiledSourceBase } from './TiledMap';
import { resolveTiledOptions, type TiledLoadOptions } from './tiledOptions';
import { tiledSourceType } from './tiledSourceType';

export abstract class TiledRuntimeBase extends AssetType<void, TileMap, TiledLoadOptions> {
  protected abstract readonly sourceType: TiledSourceBase;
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
    const type = this.sourceType;

    return {
      async create(_source, context) {
        const tiledMap = await context.dependencies.load({ type, source: context.source, ...context.options });

        return tiledMap.toTileMap();
      },
    };
  }
}

/**
 * Loads a Tiled `.tmj` map as a runtime {@link TileMap}. The first request
 * installs the type on that application:
 * `load({ type: TiledTileMapAssetType, source: 'world.tmj' })`.
 *
 * Loading both the runtime and source model for one URL shares a single
 * download and a single parsed document.
 */
export class TiledTileMapAssetType extends TiledRuntimeBase {
  public readonly id = tileMapFormat.id;
  public override readonly extensions = tileMapFormat.extensions;
  protected readonly sourceType = tiledSourceType;
}

/**
 * The shared instance of {@link TiledTileMapAssetType}, for extension lists
 * (`tiledExtension` installs it) and other SDK uses that need an instance.
 * Requests name the class.
 */
export const tileMapType = new TiledTileMapAssetType();
