import type { AssetFactory } from '#assets/AssetFactory';
import { jsonSourceCodec } from '#assets/AssetSourceCodec';
import { AssetType } from '#assets/AssetType';
import { audioTimelineFormat } from '#audio/formats/musicalFormats';
import { Sound } from '#audio/Sound';

import { audioInstrumentType } from './AudioInstrumentAssetType';
import { AudioTimeline } from './AudioTimeline';
import type { AudioTimelineOptions, AudioTimelineSource, AudioTimelineTrackOptions } from './audioTimelineTypes';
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
import type { MusicalSequenceData } from './MusicalSequence';
import { musicalSequenceType, readMusicalSequence } from './MusicalSequenceAssetType';
import { sfzType } from './SfzAssetType';

/** A declarative binding; identity comes from the score and resources use the Loader dependency scope. */
export interface AudioTimelineTrackData extends Omit<AudioTimelineTrackOptions, 'id'> {
  readonly source: string;
  readonly type: 'sound' | 'instrument' | 'sfz';
}

/** Pairs an authored sequence with its track definitions so an audio timeline can be saved and loaded. */
export interface AudioTimelineData extends Pick<AudioTimelineOptions, 'loop' | 'seed'> {
  readonly format: 'exojs.audio-timeline';
  readonly version: 1;
  /** Inline reusable score, or a relative `.sequence.json` dependency. */
  readonly sequence: MusicalSequenceData | string;
  readonly tracks: readonly AudioTimelineTrackData[];
}

/** Loader integration for an authored timeline with directly bound samples and instruments. */
export class AudioTimelineAssetType extends AssetType<unknown, AudioTimeline, undefined, string> {
  public readonly id = audioTimelineFormat.id;
  public override readonly extensions = audioTimelineFormat.extensions;
  public override readonly _token = AudioTimeline;
  public override readonly codec = jsonSourceCodec;

  public createFactory(): AssetFactory<unknown, AudioTimeline> {
    return {
      create: async (input, context) => {
        context.signal?.throwIfAborted();
        const document = musicalDocument(input, context.source, 'exojs.audio-timeline');
        musicalKeys(document, ['format', 'version', 'sequence', 'tracks', 'loop', 'seed'], context.source, 'timeline');
        musicalNumbers(document, ['seed'], context.source, 'timeline');

        if (
          document.seed !== undefined &&
          (!Number.isInteger(document.seed) || (document.seed as number) < 0 || (document.seed as number) > 0xffff_ffff)
        ) {
          throw new MusicalAssetError(context.source, 'seed must be an unsigned 32-bit integer.');
        }

        if (document.loop !== undefined && typeof document.loop !== 'boolean') {
          const loop = musicalRecord(document.loop, context.source, 'loop');
          musicalKeys(loop, ['start', 'end'], context.source, 'loop');
          musicalNumbers(loop, ['start', 'end'], context.source, 'loop');
        }

        const tracks = musicalArray(document.tracks, context.source, 'tracks').map(value => {
          const track = musicalRecord(value, context.source, 'track binding');
          musicalKeys(track, ['source', 'type', 'name', 'volume', 'muted', 'solo'], context.source, 'track binding');
          musicalPath(track.source, context.source);
          musicalNumbers(track, ['volume'], context.source, 'track binding');

          if (track.type !== 'sound' && track.type !== 'instrument' && track.type !== 'sfz') {
            throw new MusicalAssetError(context.source, 'track type must be sound, instrument, or sfz.');
          }

          if (track.name !== undefined && (typeof track.name !== 'string' || track.name.length > 4096)) {
            throw new MusicalAssetError(context.source, 'track name must be a string of at most 4096 characters.');
          }

          if (track.volume !== undefined && ((track.volume as number) < 0 || (track.volume as number) > 1)) {
            throw new MusicalAssetError(context.source, 'track volume must lie in [0,1].');
          }

          for (const field of ['muted', 'solo'] as const) {
            if (track[field] !== undefined && typeof track[field] !== 'boolean') {
              throw new MusicalAssetError(context.source, `track ${field} must be boolean.`);
            }
          }

          return track as unknown as AudioTimelineTrackData;
        });
        const sequence =
          typeof document.sequence === 'string'
            ? await awaitMusicalDependency(
                context.dependencies.load({
                  type: musicalSequenceType,
                  source: resolveMusicalPath(musicalPath(document.sequence, context.source), context.source),
                }),
                context.signal,
              )
            : readMusicalSequence(document.sequence, context.source);

        if (tracks.length !== sequence.tracks.length) {
          throw new MusicalAssetError(context.source, 'bind exactly one resource to each score track.');
        }

        const bindings: Array<{ source: AudioTimelineSource } & AudioTimelineTrackOptions> = [];

        for (let offset = 0; offset < tracks.length; offset += 8) {
          context.signal?.throwIfAborted();
          const batch = await awaitMusicalDependency(
            Promise.all(
              tracks.slice(offset, offset + 8).map(async track => {
                const source = resolveMusicalPath(track.source, context.source);
                let resource: AudioTimelineSource;

                if (track.type === 'sound') {
                  resource = await context.dependencies.load({ type: Sound, source });
                } else if (track.type === 'sfz') {
                  resource = await context.dependencies.load({ type: sfzType, source });
                } else {
                  resource = await context.dependencies.load({ type: audioInstrumentType, source });
                }

                return { ...track, source: resource };
              }),
            ),
            context.signal,
          );
          bindings.push(...batch);
        }

        context.signal?.throwIfAborted();
        const timeline = AudioTimeline.fromSequence(sequence, bindings, {
          ...(document.loop === undefined ? {} : { loop: document.loop as NonNullable<AudioTimelineOptions['loop']> }),
          ...(document.seed === undefined ? {} : { seed: document.seed as number }),
        });

        try {
          timeline._snapshot();
        } catch (error) {
          timeline.destroy();

          throw new MusicalAssetError(context.source, error instanceof Error ? error.message : String(error));
        }

        return timeline;
      },
      // Independent voices retain their decoded PCM. Cache eviction releases
      // dependency claims, while explicit timeline.destroy() remains a stop operation.
    };
  }
}

export const audioTimelineType = new AudioTimelineAssetType();
