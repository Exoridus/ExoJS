import { finite } from '#audio/finite';
import type { Seconds } from '#core/units';

import { positive } from './musicalTime';
import { type TempoChange, TempoMap } from './TempoMap';
import { type TimeSignatureChange, TimeSignatureMap } from './TimeSignatureMap';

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

/** A natural-duration sample attack. It does not impose a note gate on the sample. */
export interface MusicalSampleTrigger {
  readonly beat: number;
  readonly velocity?: number;
  /** Offset into the decoded sample, in seconds. */
  readonly offset?: number;
}

/** Expressive controls independent of spatial Doppler velocity. */
export interface MusicalControlValues {
  /** Semitones relative to the authored pitch. */
  readonly pitchBend?: number;
  readonly expression?: number;
  readonly pan?: number;
}

/** A channel/track control change on the same quarter-note timeline as notes. */
export interface MusicalControlChange extends MusicalControlValues {
  readonly beat: number;
  /** Linear interpolation length in quarter-note beats. Default zero. */
  readonly transition?: number;
}

/** Groups notes, sustain changes, triggers and controls under a track identity. */
export interface MusicalSequenceTrack {
  /** Stable authoring identity used to retain sounding tracks during future edits. */
  readonly id?: string;
  readonly name?: string;
  readonly notes: readonly MusicalSequenceNote[];
  /** Pedal transitions are applied before releases at the same beat. */
  readonly sustain?: readonly MusicalSustainChange[];
  readonly triggers?: readonly MusicalSampleTrigger[];
  readonly controls?: readonly MusicalControlChange[];
}

/** Describes an authored score with its tracks, tempo, time signatures and length. */
export interface MusicalSequenceOptions {
  readonly tempo: TempoMap;
  /** Score length in quarter-note beats, including any trailing rest. */
  readonly length: number;
  readonly tracks: readonly MusicalSequenceTrack[];
  readonly timeSignatures?: TimeSignatureMap;
}

/** Versioned declarative data. Samples and instruments are bound separately. */
export interface MusicalSequenceData {
  readonly format: 'exojs.musical-sequence';
  readonly version: 1;
  readonly length: number;
  readonly tempo: readonly TempoChange[];
  readonly timeSignatures: readonly TimeSignatureChange[];
  readonly tracks: readonly MusicalSequenceTrack[];
}

/** Immutable authored score. AudioTimeline binds its tracks to sample resources. */
export class MusicalSequence {
  public readonly tempo: TempoMap;
  public readonly length: number;
  public readonly duration: Seconds;
  public readonly tracks: readonly MusicalSequenceTrack[];
  public readonly timeSignatures: TimeSignatureMap;

  public constructor({ tempo, length, tracks, timeSignatures = new TimeSignatureMap() }: MusicalSequenceOptions) {
    if (finite(length, 'Sequence length') < 0) {
      throw new RangeError('Sequence length must be nonnegative.');
    }

    const ids = new Set<string>();

    for (let index = 0; index < tracks.length; index++) {
      const id = tracks[index]!.id ?? `track-${index}`;

      if (typeof id !== 'string' || id.length === 0 || ids.has(id)) {
        throw new TypeError('Musical track identities must be nonempty and unique.');
      }

      ids.add(id);
    }

    this.tempo = tempo;
    this.length = length;
    this.duration = tempo.beatToTime(length);
    this.timeSignatures = timeSignatures;
    this.tracks = Object.freeze(
      tracks.map(({ id, name, notes, sustain, triggers, controls }) => {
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

        const changes = (sustain ?? []).map(({ beat, down }) => {
          if (!Number.isFinite(beat) || beat < 0 || beat > length) {
            throw new RangeError('Sustain changes must lie within the sequence.');
          }

          if (typeof down !== 'boolean') {
            throw new TypeError('Sustain changes require a boolean pedal state.');
          }

          return Object.freeze({ beat, down });
        });
        const pedal = changes
          .sort((first, second) => first.beat - second.beat)
          .filter(({ down }, index, sorted) => down !== (sorted[index - 1]?.down ?? false));

        const samples = (triggers ?? [])
          .map(({ beat, velocity, offset }) => {
            if (
              !Number.isFinite(beat) ||
              beat < 0 ||
              beat >= length ||
              (velocity !== undefined && (!Number.isFinite(velocity) || velocity < 0 || velocity > 1)) ||
              (offset !== undefined && (!Number.isFinite(offset) || offset < 0))
            ) {
              throw new RangeError('Sample triggers require an in-range attack, velocity in [0, 1], and a nonnegative offset.');
            }

            return Object.freeze({ beat, ...(velocity === undefined ? {} : { velocity }), ...(offset === undefined ? {} : { offset }) });
          })
          .sort((first, second) => first.beat - second.beat);
        const expression = (controls ?? [])
          .map(change => {
            const { beat, pitchBend, expression: gain, pan, transition } = change;

            if (
              !Number.isFinite(beat) ||
              beat < 0 ||
              beat > length ||
              (transition !== undefined && (!Number.isFinite(transition) || transition < 0 || beat + transition > length))
            ) {
              throw new RangeError('Control changes and their transitions must lie within the sequence.');
            }

            if (
              (pitchBend !== undefined && (!Number.isFinite(pitchBend) || pitchBend < -48 || pitchBend > 48)) ||
              (gain !== undefined && (!Number.isFinite(gain) || gain < 0 || gain > 1)) ||
              (pan !== undefined && (!Number.isFinite(pan) || pan < -1 || pan > 1))
            ) {
              throw new RangeError('Invalid pitch bend, expression, or pan.');
            }

            return Object.freeze({ ...change });
          })
          .sort((first, second) => first.beat - second.beat);

        return Object.freeze({
          ...(id === undefined ? {} : { id }),
          ...(name === undefined ? {} : { name }),
          notes: Object.freeze(ordered),
          ...(pedal.length > 0 ? { sustain: Object.freeze(pedal) } : {}),
          ...(samples.length > 0 ? { triggers: Object.freeze(samples) } : {}),
          ...(expression.length > 0 ? { controls: Object.freeze(expression) } : {}),
        });
      }),
    );
    Object.freeze(this);
  }

  public toJSON(): MusicalSequenceData {
    return {
      format: 'exojs.musical-sequence',
      version: 1,
      length: this.length,
      tempo: this.tempo.changes,
      timeSignatures: this.timeSignatures.changes,
      tracks: this.tracks,
    };
  }

  public static fromJSON(data: MusicalSequenceData): MusicalSequence {
    if (data.format !== 'exojs.musical-sequence' || data.version !== 1) {
      throw new RangeError('Unsupported musical sequence format or version.');
    }

    return new MusicalSequence({
      tempo: new TempoMap(data.tempo),
      timeSignatures: new TimeSignatureMap(data.timeSignatures),
      length: data.length,
      tracks: data.tracks,
    });
  }
}
