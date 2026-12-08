import { type AudioBus, type AudioInstrument, type AudioSystem, getAudioContext, type InstrumentVoice, type Seconds } from '@codexo/exojs';

import type { MusicalSequence, MusicalSustainChange } from './MusicalSequence';
import { finite, positive } from './musicalTime';

/** One binding per score track, in score order. The player borrows its instrument and bus. */
export interface MusicalTrackBinding {
  readonly instrument: AudioInstrument;
  readonly bus?: AudioBus;
  readonly volume?: number;
}

export interface MusicalSequenceLoop {
  /** Inclusive start beat. Playback can begin before this to play an intro once. */
  readonly start: number;
  /** Exclusive end beat. Notes reaching this boundary release at the wrap. */
  readonly end: number;
}

export interface MusicalSequencePlayerOptions {
  readonly loop?: MusicalSequenceLoop;
  /** Seconds of future notes to submit in each refill. Defaults to 0.1. */
  readonly lookAhead?: number;
}

export type MusicalSequencePlayerState = 'idle' | 'playing' | 'paused' | 'ended' | 'destroyed';

interface TimedNote {
  readonly track: number;
  readonly time: number;
  readonly end: number;
  readonly note: number;
  readonly velocity: number;
}

interface Track {
  readonly instrument: AudioInstrument;
  readonly bus?: AudioBus;
  volume: number;
  muted: boolean;
  solo: boolean;
}

interface ActiveNote {
  readonly track: number;
  readonly voice: InstrumentVoice;
}

const startLead = 0.02;
const maxNotesPerRefill = 256;

const sustainedRelease = (gate: number, length: number, changes: readonly MusicalSustainChange[]): number => {
  let first = 0;
  let last = changes.length;

  while (first < last) {
    const middle = Math.floor((first + last) / 2);

    if (changes[middle]!.beat - gate <= Number.EPSILON * gate) {
      first = middle + 1;
    } else {
      last = middle;
    }
  }

  return changes[first - 1]?.down ? (changes[first]?.beat ?? length) : gate;
};

/** Schedules authored notes on the ExoJS audio clock and owns the resulting voices. */
export class MusicalSequencePlayer {
  private readonly _tracks: Track[];
  private readonly _notes: readonly TimedNote[];
  private readonly _lookAhead: number;
  private readonly _loop: { readonly start: number; readonly end: number; readonly span: number } | undefined;
  private readonly _hasLoopNote: boolean;
  private _voices: ActiveNote[] = [];
  private _state: MusicalSequencePlayerState = 'idle';
  private _clock: AudioContext | undefined;
  private _origin = 0;
  private _heldTime = 0;
  private _startTime = 0;
  private _scheduledThrough = 0;
  private _timer: ReturnType<typeof setTimeout> | undefined;

  public constructor(
    private readonly _audio: AudioSystem,
    public readonly sequence: MusicalSequence,
    bindings: readonly MusicalTrackBinding[],
    { loop, lookAhead = 0.1 }: MusicalSequencePlayerOptions = {},
  ) {
    if (bindings.length !== sequence.tracks.length) {
      throw new RangeError('Bind exactly one instrument to each sequence track.');
    }

    this._lookAhead = positive(lookAhead, 'Lookahead');
    this._tracks = bindings.map(({ instrument, bus, volume = 1 }) => ({
      instrument,
      ...(bus ? { bus } : {}),
      volume: this._checkedVolume(volume),
      muted: false,
      solo: false,
    }));
    this._notes = sequence.tracks
      .flatMap(({ notes, sustain = [] }, track) =>
        notes
          .filter(({ velocity }) => velocity !== 0)
          .map(({ beat, duration, note, velocity = 1 }) => ({
            track,
            time: sequence.tempo.beatToTime(beat),
            end: sequence.tempo.beatToTime(sustainedRelease(Math.min(sequence.length, beat + duration), sequence.length, sustain)),
            note,
            velocity,
          })),
      )
      .sort((first, second) => first.time - second.time);

    if (loop) {
      const start = sequence.tempo.beatToTime(loop.start);
      const end = sequence.tempo.beatToTime(loop.end);

      if (start < 0 || end <= start || loop.end > sequence.length) {
        throw new RangeError('Loop bounds must form a positive interval within the sequence.');
      }

      this._loop = { start, end, span: end - start };
    }

    const bounds = this._loop;
    this._hasLoopNote = !!bounds && this._notes.some(({ time }) => time >= bounds.start && time < bounds.end);
  }

  public get state(): MusicalSequencePlayerState {
    return this._state;
  }

  /** Current score beat, wrapping to the loop start after the intro and each iteration. */
  public get beat(): number {
    const time = Math.max(this._startTime, this._currentTime());
    const loop = this._loop;

    if (loop && time >= loop.end) {
      return this.sequence.tempo.timeToBeat((loop.start + ((time - loop.end) % loop.span)) as Seconds);
    }

    return this.sequence.tempo.timeToBeat(Math.min(time, this.sequence.duration) as Seconds);
  }

  /** Starts or resumes playback. Returns false while audio is locked or the player is destroyed. */
  public play(): boolean {
    if (this._state === 'destroyed' || this._audio.locked) {
      return false;
    }

    if (this._state === 'playing') {
      return true;
    }

    if (this._state === 'ended') {
      this.stop();
    }

    const resuming = this._state === 'paused' && this._clock !== undefined;

    this._clock = getAudioContext();
    this._origin = this._clock.currentTime - this._heldTime + (resuming ? 0 : startLead);
    this._state = 'playing';

    if (resuming) {
      for (const { voice } of this._voices) {
        if (!voice.ended) {
          voice.resume();
        }
      }
    }

    this._refill();

    return true;
  }

  /** Freezes the playhead and the attack and release deadlines of queued voices. */
  public pause(): void {
    if (this._state !== 'playing') {
      return;
    }

    this._heldTime = this._currentTime();
    this._state = 'paused';
    clearTimeout(this._timer);

    for (const { voice } of this._voices) {
      if (!voice.ended) {
        voice.pause();
      }
    }
  }

  public resume(): boolean {
    return this.play();
  }

  /** Moves to beat and cancels existing voices. Notes starting before beat are not retriggered. */
  public seek(beat: number): void {
    if (this._state === 'destroyed') {
      return;
    }

    const requested = this.sequence.tempo.beatToTime(Math.min(this.sequence.length, Math.max(0, finite(beat, 'Seek beat'))));
    const time = Math.min(requested, this._loop?.end ?? this.sequence.duration);
    const playing = this._state === 'playing';
    const paused = this._state === 'paused';

    this._reset(time);
    this._state = paused ? 'paused' : 'idle';

    if (playing) {
      this.play();
    }
  }

  /** Cancels all voices and resets to beat zero. */
  public stop(): void {
    if (this._state !== 'destroyed') {
      this._state = 'idle';
      this._reset(0);
    }
  }

  public destroy(): void {
    this.stop();
    this._state = 'destroyed';
  }

  public setTrackVolume(index: number, volume: number): void {
    this._track(index).volume = this._checkedVolume(volume);
    this._updateMix();
  }

  public setTrackMute(index: number, muted: boolean): void {
    this._track(index).muted = muted;
    this._updateMix();
  }

  public setTrackSolo(index: number, solo: boolean): void {
    this._track(index).solo = solo;
    this._updateMix();
  }

  private _track(index: number): Track {
    const track = this._tracks[index];

    if (!track) {
      throw new RangeError('No sequence track at this index.');
    }

    return track;
  }

  private _checkedVolume(volume: number): number {
    if (!Number.isFinite(volume) || volume < 0 || volume > 1) {
      throw new RangeError('Track volume must be in [0, 1].');
    }

    return volume;
  }

  private _gain(track: Track, solo: boolean): number {
    return !track.muted && (!solo || track.solo) ? track.volume : 0;
  }

  private _updateMix(): void {
    const solo = this._tracks.some(track => track.solo);

    for (const { track, voice } of this._voices) {
      if (!voice.ended) {
        voice.volume = this._gain(this._tracks[track]!, solo);
      }
    }
  }

  private _currentTime(): number {
    return this._state === 'playing' && this._clock ? this._clock.currentTime - this._origin : this._heldTime;
  }

  private _reset(time: number): void {
    clearTimeout(this._timer);
    this._clock = undefined;
    this._heldTime = this._startTime = this._scheduledThrough = time;

    const voices = this._voices;

    this._voices = [];

    for (const { voice } of voices) {
      if (!voice.ended) {
        voice.stop();
      }
    }
  }

  private readonly _refill = (): void => {
    if (this._state !== 'playing') {
      return;
    }

    const now = this._currentTime();

    this._voices = this._voices.filter(({ voice }) => !voice.ended);

    if (!this._loop && now >= this.sequence.duration) {
      // The final release tail is still owned and can finish naturally.
      this._heldTime = this.sequence.duration;
      this._state = 'ended';

      return;
    }

    if (!this._audio.locked) {
      const start = Math.max(now, this._scheduledThrough);
      const end = now + this._lookAhead;

      if (start < end) {
        try {
          this._schedule(start, end);
          this._scheduledThrough = end;
        } catch (error) {
          this.stop();

          throw error;
        }
      }
    }

    this._timer = setTimeout(this._refill, Math.max(1, Math.min(25, this._lookAhead * 500)));
  };

  private _schedule(start: number, end: number): void {
    const loop = this._loop;
    const solo = this._tracks.some(track => track.solo);

    if (!loop) {
      this._queueWindow(start, end, 0, 0, this.sequence.duration, solo, maxNotesPerRefill);

      return;
    }

    let cycle = Math.max(0, Math.floor((start - loop.end) / loop.span) + 1);
    let remaining = maxNotesPerRefill;

    // Jump to the current cycle after a stalled main thread instead of replaying missed loops.
    for (let scanned = 0; scanned < maxNotesPerRefill && remaining > 0; scanned++, cycle++) {
      const cycleEnd = loop.end + cycle * loop.span;

      if (cycleEnd <= start) {
        continue;
      }

      // Anchor every repeated first attack directly to the previous wrap.
      // Subtracting a growing cycle offset would round it past loop.start.
      const anchor = cycle === 0 ? 0 : loop.end + (cycle - 1) * loop.span;
      const localStart = cycle === 0 ? 0 : loop.start;

      if (anchor >= end || (cycle > 0 && !this._hasLoopNote)) {
        break;
      }

      remaining = this._queueWindow(Math.max(anchor, start), Math.min(cycleEnd, end), localStart, anchor, loop.end, solo, remaining);
    }
  }

  private _queueWindow(
    from: number,
    through: number,
    localStart: number,
    anchor: number,
    releaseLimit: number,
    solo: boolean,
    remaining: number,
  ): number {
    let low = 0;
    let high = this._notes.length;

    while (low < high) {
      const middle = Math.floor((low + high) / 2);

      const time = this._notes[middle]!.time;

      if (time < localStart || anchor + (time - localStart) < from) {
        low = middle + 1;
      } else {
        high = middle;
      }
    }

    for (let index = low; index < this._notes.length && remaining > 0; index++) {
      const { track: indexInScore, time, end, note, velocity } = this._notes[index]!;

      const attack = anchor + (time - localStart);

      if (attack >= through || time >= releaseLimit) {
        break;
      }

      const startAt = this._origin + attack;
      const releaseAt = this._origin + (anchor + (Math.min(end, releaseLimit) - localStart));

      if (releaseAt <= startAt) {
        continue;
      }

      const track = this._tracks[indexInScore]!;
      const voice = this._audio.play(track.instrument, {
        note,
        noteVelocity: velocity,
        startAt,
        late: 'skip',
        volume: this._gain(track, solo),
        ...(track.bus ? { bus: track.bus } : {}),
      });

      remaining--;

      if (!voice.ended) {
        this._voices.push({ track: indexInScore, voice });
        voice.noteOff(releaseAt);
      }
    }

    return remaining;
  }
}
