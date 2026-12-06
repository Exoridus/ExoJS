import type { Seconds } from '@codexo/exojs';

import { finite, positive } from './musicalTime';
import type { TempoMap } from './TempoMap';

/** A note interval in quarter-note beats from sequence zero. Voices may overlap. */
export interface MusicalSequenceNote {
  readonly beat: number;
  readonly duration: number;
  /** MIDI note number from 0 to 127. */
  readonly note: number;
  /** Normalized attack velocity. Defaults to 1. Zero is silent. */
  readonly velocity?: number;
}

/** An authored sustain pedal transition at an absolute score beat. */
export interface MusicalSustainChange {
  readonly beat: number;
  readonly down: boolean;
}

export interface MusicalSequenceTrack {
  readonly name?: string;
  readonly notes: readonly MusicalSequenceNote[];
  /** Pedal transitions are applied before releases at the same beat. */
  readonly sustain?: readonly MusicalSustainChange[];
}

export interface MusicalSequenceOptions {
  readonly tempo: TempoMap;
  /** Score length in quarter-note beats, including any trailing rest. */
  readonly length: number;
  readonly tracks: readonly MusicalSequenceTrack[];
}

/** Immutable authored score. Instruments are assigned by the player. */
export class MusicalSequence {
  public readonly tempo: TempoMap;
  public readonly length: number;
  public readonly duration: Seconds;
  public readonly tracks: readonly MusicalSequenceTrack[];

  public constructor({ tempo, length, tracks }: MusicalSequenceOptions) {
    if (finite(length, 'Sequence length') < 0) {
      throw new RangeError('Sequence length must be nonnegative.');
    }

    this.tempo = tempo;
    this.length = length;
    this.duration = tempo.beatToTime(length);
    this.tracks = Object.freeze(
      tracks.map(({ name, notes, sustain }) => {
        const ordered = notes.map(({ beat, duration, note, velocity }) => {
          const end = finite(finite(beat, 'Note beat') + positive(duration, 'Note duration'), 'Note end');
          // Adding an imported note's beat and duration can round just past the score end.
          const tolerance = Number.EPSILON * Math.max(length, end);

          if (beat < 0 || end <= beat || end - length > tolerance) {
            throw new RangeError('Note intervals must lie within the sequence.');
          }

          if (!Number.isInteger(note) || note < 0 || note > 127) {
            throw new RangeError('MIDI note must be an integer from 0 to 127.');
          }

          if (velocity !== undefined && (!Number.isFinite(velocity) || velocity < 0 || velocity > 1)) {
            throw new RangeError('Note velocity must be in [0, 1].');
          }

          return Object.freeze({ beat, duration, note, ...(velocity === undefined ? {} : { velocity }) });
        });
        ordered.sort((first, second) => first.beat - second.beat);

        const changes = new Map<number, MusicalSustainChange>();

        for (const { beat, down } of sustain ?? []) {
          if (!Number.isFinite(beat) || beat < 0 || beat > length) {
            throw new RangeError('Sustain changes must lie within the sequence.');
          }

          if (typeof down !== 'boolean') {
            throw new TypeError('Sustain changes require a boolean pedal state.');
          }

          changes.set(beat, Object.freeze({ beat, down }));
        }

        const pedal = [...changes.values()]
          .sort((first, second) => first.beat - second.beat)
          .filter(({ down }, index, sorted) => down !== (sorted[index - 1]?.down ?? false));

        return Object.freeze({
          ...(name === undefined ? {} : { name }),
          notes: Object.freeze(ordered),
          ...(pedal.length > 0 ? { sustain: Object.freeze(pedal) } : {}),
        });
      }),
    );
    Object.freeze(this);
  }
}
