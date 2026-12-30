import { type AssetFactory, AssetType, textSourceCodec } from '@codexo/exojs/assets';
import { AudioInstrument, Sound } from '@codexo/exojs/audio';

import { resolveMusicalPath } from './musicalAssetData';
import { sfzInstrumentFormat } from './musicalFormats';
import { loadSfz } from './sfz';

/** SFZ mappings acquire their relative sample dependencies through the native Loader. */
export class SfzAssetType extends AssetType<string, AudioInstrument> {
  public readonly id = sfzInstrumentFormat.id;
  public override readonly extensions = sfzInstrumentFormat.extensions;
  public override readonly _token = AudioInstrument;
  public override readonly codec = textSourceCodec;

  public createFactory(): AssetFactory<string, AudioInstrument> {
    return {
      create: (source, context) =>
        loadSfz(
          source,
          async (path, signal) => {
            signal?.throwIfAborted();
            const sound = await context.dependencies.load({ type: Sound, source: resolveMusicalPath(path, context.source) });
            signal?.throwIfAborted();

            return sound;
          },
          context.signal ? { signal: context.signal } : {},
        ),
    };
  }
}

export const sfzType = new SfzAssetType();
