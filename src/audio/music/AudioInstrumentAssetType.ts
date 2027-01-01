import type { AssetFactory } from '#assets/AssetFactory';
import { jsonSourceCodec } from '#assets/AssetSourceCodec';
import { AssetType } from '#assets/AssetType';
import { AudioInstrument, type AudioInstrumentOptions } from '#audio/AudioInstrument';
import { AudioRegion, type AudioRegionOptions } from '#audio/AudioRegion';
import { audioInstrumentFormat } from '#audio/formats/musicalFormats';
import { Sound } from '#audio/Sound';

import { awaitMusicalDependency } from './awaitMusicalDependency';
import {
  musicalArray,
  musicalDocument,
  musicalKeys,
  musicalNumbers,
  musicalPath,
  musicalRecord,
  resolveMusicalPath,
} from './musicalAssetData';
import { MusicalAssetError } from './MusicalAssetError';

/** Declarative region; sample paths are relative to the instrument document. */
export interface AudioRegionData extends Omit<AudioRegionOptions, 'sound'> {
  readonly sample: string;
}

/** Stores the sample regions of a versioned instrument. Each region describes which notes can use its sound. */
export interface AudioInstrumentData extends Omit<AudioInstrumentOptions, 'regions' | 'effects'> {
  readonly format: 'exojs.instrument';
  readonly version: 1;
  readonly regions: readonly AudioRegionData[];
}

const regionKeys = [
  'sample',
  'keyRange',
  'velocityRange',
  'rootNote',
  'transpose',
  'tune',
  'fixedPitch',
  'start',
  'end',
  'loop',
  'oneShot',
  'gain',
  'pan',
  'envelope',
  'variation',
  'sequence',
  'randomRange',
  'trigger',
  'group',
  'offBy',
  'offMode',
] as const;

const readRegion = (value: unknown, source: string): AudioRegionData => {
  const region = musicalRecord(value, source, 'region');
  musicalKeys(region, regionKeys, source, 'region');
  musicalNumbers(region, ['rootNote', 'transpose', 'tune', 'start', 'end', 'gain', 'pan', 'group', 'offBy'], source, 'region');
  const sample = musicalPath(region.sample, source);

  for (const key of ['keyRange', 'velocityRange', 'loop', 'sequence', 'randomRange']) {
    if (region[key] !== undefined) {
      const pair = musicalArray(region[key], source, key, 2);

      if (pair.length !== 2 || pair.some(item => typeof item !== 'number' || !Number.isFinite(item))) {
        throw new MusicalAssetError(source, `${key} must contain exactly two finite numbers.`);
      }
    }
  }

  for (const key of ['fixedPitch', 'oneShot']) {
    if (region[key] !== undefined && typeof region[key] !== 'boolean') {
      throw new MusicalAssetError(source, `${key} must be boolean.`);
    }
  }

  for (const key of ['variation', 'trigger', 'offMode']) {
    if (region[key] !== undefined && typeof region[key] !== 'string') {
      throw new MusicalAssetError(source, `${key} must be a string.`);
    }
  }

  if (region.envelope !== undefined) {
    const envelope = musicalRecord(region.envelope, source, 'envelope');
    const keys = ['attack', 'decay', 'sustainLevel', 'release'];
    musicalKeys(envelope, keys, source, 'envelope');
    musicalNumbers(envelope, keys, source, 'envelope');

    for (const key of keys) {
      const number = envelope[key] as number | undefined;

      if (number !== undefined && (number < 0 || (key === 'sustainLevel' && number > 1))) {
        throw new MusicalAssetError(source, 'Envelope durations must be nonnegative and sustainLevel in [0, 1].');
      }
    }
  }

  return { ...region, sample };
};

/** Instruments use Loader dependency claims, sharing decoded Sound resources across instruments. */
export class AudioInstrumentAssetType extends AssetType<unknown, AudioInstrument, undefined, string> {
  public readonly id = audioInstrumentFormat.id;
  public override readonly extensions = audioInstrumentFormat.extensions;
  public override readonly _token = AudioInstrument;
  public override readonly codec = jsonSourceCodec;

  public createFactory(): AssetFactory<unknown, AudioInstrument> {
    return {
      async create(value, context) {
        context.signal?.throwIfAborted();
        const document = musicalDocument(value, context.source, 'exojs.instrument');
        musicalKeys(
          document,
          ['format', 'version', 'regions', 'maxVoices', 'velocityGain', 'selection', 'seed'],
          context.source,
          'instrument',
        );
        musicalNumbers(document, ['maxVoices', 'seed'], context.source, 'instrument');
        const definitions = musicalArray(document.regions, context.source, 'regions').map(region => readRegion(region, context.source));
        const paths = [...new Set(definitions.map(region => resolveMusicalPath(region.sample, context.source)))];
        const samples = new Map<string, Sound>();

        for (let first = 0; first < paths.length; first += 8) {
          context.signal?.throwIfAborted();
          await awaitMusicalDependency(
            Promise.all(
              paths.slice(first, first + 8).map(async source => {
                const sound = await context.dependencies.load({ type: Sound, source });
                context.signal?.throwIfAborted();
                samples.set(source, sound);
              }),
            ),
            context.signal,
          );
        }

        context.signal?.throwIfAborted();
        const regions = definitions.map(
          ({ sample, ...options }) =>
            new AudioRegion({
              ...options,
              sound: samples.get(resolveMusicalPath(sample, context.source))!,
            }),
        );

        return new AudioInstrument({ ...document, regions });
      },
      // Resource eviction releases dependency claims. Sounding voices retain
      // their AudioBuffers and are stopped by their AudioSystem or caller.
    };
  }
}

export const audioInstrumentType = new AudioInstrumentAssetType();
