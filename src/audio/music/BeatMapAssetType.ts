import type { AssetFactory } from '#assets/AssetFactory';
import { AssetType } from '#assets/AssetType';
import { jsonSourceCodec } from '#assets/AssetSourceCodec';

import { BeatMap } from './BeatMap';
import { beatMapFormat } from '#audio/formats/musicalFormats';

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
