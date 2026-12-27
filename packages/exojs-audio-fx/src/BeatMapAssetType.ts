import { type AssetFactory, AssetType, jsonSourceCodec } from '@codexo/exojs/assets';

import { BeatMap } from './BeatMap';
import { beatMapFormat } from './musicalFormats';

/** Load reusable analysis or authored beat metadata without analyzing its recording again. */
export class BeatMapAssetType extends AssetType<unknown, BeatMap, undefined, string> {
  public readonly id = beatMapFormat.id;
  public override readonly extensions = beatMapFormat.extensions;
  public override readonly codec = jsonSourceCodec;

  public createFactory(): AssetFactory<unknown, BeatMap> {
    return {
      reload: 'value',
      create: (source, context) => {
        context.signal?.throwIfAborted();

        return Promise.resolve(BeatMap.fromJSON(source));
      },
    };
  }
}

export const beatMapType = new BeatMapAssetType();
