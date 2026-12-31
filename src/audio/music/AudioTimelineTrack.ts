import { finite } from '#audio/finite';

import type { AudioTimeline } from './AudioTimeline';
import type { AudioTimelineSource, AudioTimelineTrackOptions } from './audioTimelineTypes';
import { noteNameToMidi } from './musicalNotes';
import type {
  MusicalControlChange,
  MusicalControlValues,
  MusicalSampleTrigger,
  MusicalSequenceNote,
  MusicalSequenceTrack,
  MusicalSustainChange,
} from './MusicalSequence';
import { positive } from './musicalTime';

/** A directly bound authored track. Edits are applied to a running voice with voice.update(timeline). */
export class AudioTimelineTrack {
  public name: string | undefined;
  public volume: number;
  public muted: boolean;
  public solo: boolean;
  private readonly _notes: MusicalSequenceNote[] = [];
  private readonly _triggers: MusicalSampleTrigger[] = [];
  private readonly _sustain: MusicalSustainChange[] = [];
  private readonly _controls: MusicalControlChange[] = [];

  /** @internal Created by AudioTimeline.addTrack. */
  public constructor(
    public readonly timeline: AudioTimeline,
    public readonly source: AudioTimelineSource,
    public readonly id: string,
    { name, volume = 1, muted = false, solo = false }: AudioTimelineTrackOptions = {},
  ) {
    this.name = name;
    this.volume = volume;
    this.muted = muted;
    this.solo = solo;
  }

  public note(beat: number, note: number | string, duration: number, velocity = 1): this {
    this._assertLive();
    const pitch = typeof note === 'string' ? noteNameToMidi(note) : note;

    if (!Number.isInteger(pitch) || pitch < 0 || pitch > 127) {
      throw new RangeError('Timeline notes require MIDI 0..127 or a scientific note name.');
    }

    this._notes.push({
      beat: this._beat(beat),
      note: pitch,
      duration: positive(duration, 'Note duration'),
      velocity: this._velocity(velocity),
    });

    return this;
  }

  public chord(beat: number, notes: ReadonlyArray<number | string>, duration: number, velocity = 1): this {
    this._assertLive();
    const pitches = notes.map(note => (typeof note === 'string' ? noteNameToMidi(note) : note));
    this._beat(beat);
    positive(duration, 'Chord duration');
    this._velocity(velocity);

    if (pitches.some(note => !Number.isInteger(note) || note < 0 || note > 127)) {
      throw new RangeError('Chord pitches require MIDI 0..127 or scientific note names.');
    }

    for (const note of pitches) {
      this._notes.push({ beat, note, duration, velocity });
    }

    return this;
  }

  /** Play the bound Sound at its natural pitch and duration, without an authored note gate. */
  public trigger(beat: number, velocity = 1, offset = 0): this {
    this._assertLive();

    if (!Number.isFinite(offset) || offset < 0) {
      throw new RangeError('Sample offset must be finite and nonnegative.');
    }

    this._triggers.push({ beat: this._beat(beat), velocity: this._velocity(velocity), offset });

    return this;
  }

  public sustain(beat: number, down: boolean): this {
    this._assertLive();

    if (typeof down !== 'boolean') {
      throw new TypeError('Sustain requires a boolean pedal state.');
    }

    this._sustain.push({ beat: this._beat(beat), down });

    return this;
  }

  public control(beat: number, values: MusicalControlValues, transition = 0): this {
    this._assertLive();

    if (!Number.isFinite(transition) || transition < 0) {
      throw new RangeError('Control interpolation must be finite and nonnegative.');
    }

    this._controls.push({ ...values, beat: this._beat(beat), transition });

    return this;
  }

  /** Duplicate this track's current phrase count-1 times at span-beat intervals. */
  public repeat(count: number, span: number): this {
    this._assertLive();
    positive(span, 'Pattern span');
    const size = this._notes.length + this._triggers.length + this._sustain.length + this._controls.length;

    if (!Number.isSafeInteger(count) || count < 1 || count > 65536 || size * count > 1_000_000) {
      throw new RangeError('Pattern repetitions exceed the bounded authored event capacity.');
    }

    const append = <T extends { readonly beat: number }>(events: T[]): void => {
      const original = [...events];

      for (let iteration = 1; iteration < count; iteration++) {
        for (const event of original) {
          events.push({ ...event, beat: finite(event.beat + span * iteration, 'Repeated beat') });
        }
      }
    };

    append(this._notes);
    append(this._triggers);
    append(this._sustain);
    append(this._controls);

    return this;
  }

  /** Remove attacks and control changes in the half-open authored interval. Sounding voices are unchanged until update. */
  public clear(from = 0, through = Infinity): this {
    this._assertLive();
    this._beat(from);

    if (through !== Infinity && (!Number.isFinite(through) || through < from)) {
      throw new RangeError('The cleared interval must end at or after its start.');
    }

    const remove = <T extends { readonly beat: number }>(events: T[]): void => {
      for (let index = events.length - 1; index >= 0; index--) {
        const beat = events[index]!.beat;

        if (beat >= from && beat < through) {
          events.splice(index, 1);
        }
      }
    };

    remove(this._notes);
    remove(this._triggers);
    remove(this._sustain);
    remove(this._controls);

    return this;
  }

  /** @internal Detached snapshot; MusicalSequence validates and freezes its nested data. */
  public _snapshot(): MusicalSequenceTrack {
    this._assertLive();

    return {
      id: this.id,
      ...(this.name === undefined ? {} : { name: this.name }),
      notes: [...this._notes],
      triggers: [...this._triggers],
      sustain: [...this._sustain],
      controls: [...this._controls],
    };
  }

  /** @internal */
  public _import(track: MusicalSequenceTrack): void {
    this._notes.push(...track.notes);
    this._triggers.push(...(track.triggers ?? []));
    this._sustain.push(...(track.sustain ?? []));
    this._controls.push(...(track.controls ?? []));
  }

  private _beat(value: number): number {
    if (!Number.isFinite(value) || value < 0) {
      throw new RangeError('Authored beats must be finite and nonnegative.');
    }

    return value;
  }

  private _velocity(value: number): number {
    if (!Number.isFinite(value) || value < 0 || value > 1) {
      throw new RangeError('Note velocity must be in [0, 1].');
    }

    return value;
  }

  private _assertLive(): void {
    if (this.timeline.destroyed || !this.timeline.tracks.includes(this)) {
      throw new Error('Cannot edit a removed or destroyed audio timeline track.');
    }
  }
}
