import type { AssetFactory } from '#assets/AssetFactory';
import { jsonSourceCodec } from '#assets/AssetSourceCodec';
import { AssetType } from '#assets/AssetType';
import { musicalSequenceFormat } from '#audio/formats/musicalFormats';

import { musicalArray, musicalDocument, musicalKeys, musicalNumbers, musicalRecord } from './musicalAssetData';
import { MusicalAssetError } from './MusicalAssetError';
import { MusicalSequence, type MusicalSequenceData } from './MusicalSequence';

/** Validate bounded, declarative score data before creating an immutable resource. */
export const readMusicalSequence = (input: unknown, source = ''): MusicalSequence => {
  const document = musicalDocument(input, source, 'exojs.musical-sequence');
  musicalKeys(document, ['format', 'version', 'length', 'tempo', 'timeSignatures', 'tracks'], source, 'sequence');
  musicalNumbers(document, ['length'], source, 'sequence');

  for (const [field, keys] of [
    ['tempo', ['beat', 'bpm']],
    ['timeSignatures', ['beat', 'numerator', 'denominator']],
  ] as const) {
    for (const value of musicalArray(document[field], source, field)) {
      const event = musicalRecord(value, source, field);
      musicalKeys(event, keys, source, field);
      musicalNumbers(event, keys, source, field);
    }
  }

  let total = 0;
  const ids = new Set<string>();

  for (const trackValue of musicalArray(document.tracks, source, 'tracks')) {
    const track = musicalRecord(trackValue, source, 'track');
    musicalKeys(track, ['id', 'name', 'notes', 'triggers', 'sustain', 'controls'], source, 'track');

    for (const field of ['id', 'name'] as const) {
      if (track[field] !== undefined && (typeof track[field] !== 'string' || track[field].length > 4096)) {
        throw new MusicalAssetError(source, `track.${field} must be a string of at most 4096 characters.`);
      }
    }

    if (typeof track.id === 'string') {
      if (ids.has(track.id)) {
        throw new MusicalAssetError(source, `duplicate track identity ${track.id}.`);
      }

      ids.add(track.id);
    }

    for (const [field, keys] of [
      ['notes', ['beat', 'duration', 'note', 'velocity']],
      ['triggers', ['beat', 'velocity', 'offset']],
      ['sustain', ['beat', 'down']],
      ['controls', ['beat', 'pitchBend', 'expression', 'pan', 'transition']],
    ] as const) {
      const events = musicalArray(track[field] ?? (field === 'notes' ? undefined : []), source, field, 500_000);
      total += events.length;

      if (total > 500_000) {
        throw new MusicalAssetError(source, 'score exceeds 500000 events.');
      }

      for (const value of events) {
        const event = musicalRecord(value, source, field);
        musicalKeys(event, keys, source, field);
        musicalNumbers(
          event,
          keys.filter(key => key !== 'down'),
          source,
          field,
        );
      }
    }
  }

  try {
    return MusicalSequence.fromJSON(document as unknown as MusicalSequenceData);
  } catch (error) {
    throw new MusicalAssetError(source, error instanceof Error ? error.message : String(error));
  }
};

/** Immutable authored scores use the existing Loader and contain no executable callbacks. */
export class MusicalSequenceAssetType extends AssetType<unknown, MusicalSequence, undefined, string> {
  public readonly id = musicalSequenceFormat.id;
  public override readonly extensions = musicalSequenceFormat.extensions;
  public override readonly _token = MusicalSequence;
  public override readonly codec = jsonSourceCodec;

  public createFactory(): AssetFactory<unknown, MusicalSequence> {
    return {
      reload: 'value',
      create: (data, context) => {
        context.signal?.throwIfAborted();

        return Promise.resolve(readMusicalSequence(data, context.source));
      },
    };
  }
}

export const musicalSequenceType = new MusicalSequenceAssetType();
