import {
  type AudioBus,
  type AudioInstrument,
  type AudioSystem,
  getAudioContext,
  type InstrumentPlayOptions,
  type Pausable,
  type Seconds,
  type Sound,
  type Voice,
} from '@codexo/exojs';

import type { MusicalMixTransition } from './audioTimelineTypes';
import type { MusicalBoundary, MusicalClock, MusicalClockSnapshot, MusicalQuantization } from './MusicalClock';
import { type MusicalControlValues, MusicalSequence, type MusicalSustainChange } from './MusicalSequence';
import { finite, positive } from './musicalTime';
import { type TempoMap } from './TempoMap';

/** One binding per score track. Samples, instruments, and buses remain borrowed. */
export interface MusicalTrackBinding {
  readonly instrument: AudioInstrument;
  readonly sound?: Sound;
  readonly bus?: AudioBus;
  readonly volume?: number;
  readonly muted?: boolean;
  readonly solo?: boolean;
}

export interface MusicalSequenceLoop {
  readonly start: number;
  readonly end: number;
}

/** @internal Native track gain automation point; times use AudioContext seconds. */
export interface MusicalGainPoint {
  readonly time: number;
  readonly value: number;
  readonly linear: boolean;
}

export interface MusicalSequencePlayerOptions {
  readonly loop?: MusicalSequenceLoop;
  readonly lookAhead?: number;
  readonly startAt?: number;
  readonly playbackRate?: number;
  readonly seekPolicy?: 'next-attack' | 'retrigger';
  readonly seed?: number;
  readonly maxEventsPerRefill?: number;
  /** @internal Replaces per-note volume with a native track bus gain plan. */
  readonly _applyMix?: (track: number, points: readonly MusicalGainPoint[]) => void;
  /** @internal All authored attacks and owned release tails have completed. */
  readonly _onEnd?: () => void;
  /** @internal Timer failures are reported through the owner after deterministic teardown. */
  readonly _onError?: (error: unknown) => void;
}

export type MusicalSequencePlayerState = 'idle' | 'playing' | 'paused' | 'ended' | 'destroyed';

type NoteVoice = Voice &
  Partial<Pausable> & {
    noteOff?: (at?: number) => void;
    setExpression?: (values: MusicalControlValues, at?: number, transition?: number) => void;
  };

interface TimedNote {
  readonly index: number;
  readonly track: number;
  readonly beat: number;
  readonly endBeat: number;
  readonly time: number;
  readonly end: number;
  readonly note: number | null;
  readonly velocity: number;
  readonly offset: number;
}

interface Track extends MusicalTrackBinding {
  readonly id: string;
  volume: number;
  muted: boolean;
  solo: boolean;
}

interface ActiveNote {
  track: number;
  readonly voice: NoteVoice;
  readonly event: TimedNote;
  cycle: number;
  attack: number;
  release: number;
}

interface Loop {
  readonly start: number;
  readonly end: number;
  readonly startBeat: number;
  readonly endBeat: number;
  readonly span: number;
  readonly beatSpan: number;
}

type MixPatch = Partial<Pick<Track, 'volume' | 'muted' | 'solo'>>;

interface MixChange {
  readonly track: number;
  readonly beat: number;
  readonly fadeBeats: number;
  readonly patch: MixPatch;
  from?: number[];
  to?: number[];
}

interface GainEnvelope {
  readonly start: number;
  readonly end: number;
  readonly from: number;
  readonly to: number;
}

const startLead = 0.02;
const maximumMixChanges = 256;

const valueAt = (envelope: GainEnvelope, time: number): number =>
  envelope.end <= envelope.start || time >= envelope.end
    ? envelope.to
    : envelope.from + (envelope.to - envelope.from) * Math.max(0, (time - envelope.start) / (envelope.end - envelope.start));

const sustainedRelease = (gate: number, length: number, changes: readonly MusicalSustainChange[]): number => {
  let first = 0;
  let last = changes.length;

  while (first < last) {
    const middle = Math.floor((first + last) / 2);

    if (changes[middle]!.beat - gate <= Number.EPSILON * Math.max(1, gate)) {
      first = middle + 1;
    } else {
      last = middle;
    }
  }

  return changes[first - 1]?.down ? (changes[first]?.beat ?? length) : gate;
};

/** @internal The single audio-clock scheduler used by native timeline playback. */
export class MusicalSequencePlayer implements MusicalClock {
  public sequence: MusicalSequence;
  private _tracks: Track[];
  private _notes: readonly TimedNote[] = [];
  private readonly _lookAhead: number;
  private readonly _capacity: number;
  private readonly _seed: number;
  private readonly _options: MusicalSequencePlayerOptions;
  private _loop: Loop | undefined;
  private _loopBeats: MusicalSequenceLoop | undefined;
  private _voices: ActiveNote[] = [];
  private _state: MusicalSequencePlayerState = 'idle';
  private _clock: AudioContext | undefined;
  private _origin = 0;
  private _heldTime = 0;
  private _startTime = 0;
  private _scheduledThrough = 0;
  private _rate: number;
  private _revision = 0;
  private _retrigger = false;
  private _timer: ReturnType<typeof setTimeout> | undefined;
  private readonly _mixChanges: MixChange[] = [];
  private _endReported = false;
  private _nextStartAt: number | undefined;
  private _pausedAt = 0;

  public constructor(
    private readonly _audio: AudioSystem,
    sequence: MusicalSequence,
    bindings: readonly MusicalTrackBinding[],
    options: MusicalSequencePlayerOptions = {},
  ) {
    this.sequence = sequence;
    this._options = options;
    this._lookAhead = positive(options.lookAhead ?? 0.1, 'Lookahead');
    this._rate = this._checkedRate(options.playbackRate ?? 1);
    this._capacity = options.maxEventsPerRefill ?? 4096;
    this._seed = options.seed ?? 0;
    this._nextStartAt = options.startAt;
    this._loopBeats = options.loop;
    this._tracks = this._bind(sequence, bindings);

    if (this._lookAhead > 10 || !Number.isSafeInteger(this._capacity) || this._capacity < 1 || this._capacity > 65536) {
      throw new RangeError('Lookahead is bounded to 10 seconds and refill capacity to 1..65536 events.');
    }

    if (
      !Number.isInteger(this._seed) ||
      this._seed < 0 ||
      this._seed > 0xffff_ffff ||
      (options.startAt !== undefined && (!Number.isFinite(options.startAt) || options.startAt < 0))
    ) {
      throw new RangeError('Invalid timeline variation seed or AudioContext start time.');
    }

    this._compile();
  }

  public get state(): MusicalSequencePlayerState {
    return this._state;
  }

  public get revision(): number {
    return this._revision;
  }

  public get beat(): number {
    return this._position(this._currentTime()).beat;
  }

  public get playbackRate(): number {
    return this._rate;
  }

  public set playbackRate(value: number) {
    this._checkedRate(value);

    if (this._rate === value || this._state === 'destroyed') {
      return;
    }

    const now = this._currentTime();
    this._cancelFuture();
    this._rate = value;
    this._reanchor(now);
    this._retimeReleases();
    this._refreshMix();
    this._refill();
  }

  public get activeVoiceCount(): number {
    return this._voices.filter(({ voice }) => !voice.ended).length;
  }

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
    const context = getAudioContext();
    this._attachClock(context);
    const requested = this._nextStartAt;
    this._nextStartAt = undefined;
    this._origin =
      (resuming ? context.currentTime : Math.max(context.currentTime, requested ?? context.currentTime + startLead)) -
      this._heldTime / this._rate;
    this._state = 'playing';
    this._revision++;
    this._endReported = false;

    if (resuming) {
      const shift = context.currentTime - this._pausedAt;

      for (const active of this._voices) {
        const { voice } = active;

        if (!voice.ended) {
          voice.resume?.();
          active.attack += shift;
          active.release += shift;
        }
      }
    }

    this._refreshMix();
    this._refill();

    return true;
  }

  public pause(): void {
    if (this._state !== 'playing') {
      return;
    }

    this._heldTime = this._currentTime();
    this._pausedAt = this._clock?.currentTime ?? 0;
    this._state = 'paused';
    this._revision++;
    clearTimeout(this._timer);
    this._timer = undefined;

    for (const { voice } of this._voices) {
      if (!voice.ended) {
        voice.pause?.();
      }
    }

    this._refreshMix();
  }

  public resume(): boolean {
    return this.play();
  }

  /** A retriggered sustained note starts a fresh sample envelope; it is not reconstructed historical PCM. */
  public seek(beat: number, policy = this._options.seekPolicy ?? 'next-attack'): void {
    if (this._state === 'destroyed') {
      return;
    }

    if (policy !== 'next-attack' && policy !== 'retrigger') {
      throw new RangeError('Unknown musical seek policy.');
    }

    const requested = this.sequence.tempo.beatToTime(Math.min(this.sequence.length, Math.max(0, finite(beat, 'Seek beat'))));
    const time = Math.min(requested, this._loop?.end ?? this.sequence.duration);
    const playing = this._state === 'playing';
    const paused = this._state === 'paused';
    this._reset(time);
    this._state = paused ? 'paused' : 'idle';
    this._retrigger = policy === 'retrigger';

    if (playing) {
      this.play();
    }
  }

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

  /** Preserve the playhead and already sounding notes while replacing future tempo conversion. */
  public setTempo(tempo: TempoMap): void {
    if (this._state === 'destroyed') {
      return;
    }

    const position = this._position(this._currentTime());
    this._cancelFuture();
    this.sequence = new MusicalSequence({
      tempo,
      length: this.sequence.length,
      tracks: this.sequence.tracks,
      timeSignatures: this.sequence.timeSignatures,
    });
    this._compile();
    const time = this._absoluteBeatToTime(position.absoluteBeat);
    this._reanchor(time);
    this._retimeReleases();
    this._refreshMix();
    this._refill();
  }

  /** Replace future events; the caller owns graph rebinding before this method. Existing audible notes are retained. */
  public update(sequence: MusicalSequence, bindings: readonly MusicalTrackBinding[]): void {
    if (this._state === 'destroyed') {
      return;
    }

    const tracks = this._bind(sequence, bindings);
    const current = this._position(this._currentTime());
    const oldTracks = this._tracks;
    this._cancelFuture();

    for (const active of this._voices) {
      const id = oldTracks[active.track]?.id;
      active.track = tracks.findIndex(track => track.id === id);
    }

    this.sequence = sequence;
    this._tracks = tracks;
    this._mixChanges.length = 0;
    this._compile();
    this._reanchor(this._absoluteBeatToTime(Math.min(current.absoluteBeat, this._loop ? Infinity : sequence.length)));
    this._refreshMix();
    this._refill();
  }

  public setTrackVolume(index: number, volume: number, transition?: MusicalMixTransition): MusicalBoundary | null {
    return this._mixChange(index, { volume: this._checkedVolume(volume) }, transition);
  }

  public setTrackMute(index: number, muted: boolean, transition?: MusicalMixTransition): MusicalBoundary | null {
    return this._mixChange(index, { muted }, transition);
  }

  public setTrackSolo(index: number, solo: boolean, transition?: MusicalMixTransition): MusicalBoundary | null {
    return this._mixChange(index, { solo }, transition);
  }

  public read(target?: MusicalClockSnapshot, contextTime = this._clock?.currentTime ?? 0): MusicalClockSnapshot {
    finite(contextTime, 'Audio context time');
    const time = this._state === 'playing' ? (contextTime - this._origin) * this._rate : this._heldTime;
    const { beat, absoluteBeat } = this._position(time);
    const snapshot: MusicalClockSnapshot = target ?? {
      authority: 'authored',
      revision: 0,
      contextTime: 0,
      state: 'idle',
      beat: 0,
      absoluteBeat: 0,
      beatPhase: 0,
      bar: 0,
      barPhase: 0,
      bpm: 120,
      playbackRate: 1,
    };
    snapshot.authority = 'authored';
    snapshot.revision = this._revision;
    snapshot.contextTime = contextTime;
    snapshot.state = this._state;
    snapshot.beat = beat;
    snapshot.absoluteBeat = absoluteBeat;
    snapshot.beatPhase = beat - Math.floor(beat);
    snapshot.bar = this.sequence.timeSignatures.barAt(beat);
    snapshot.barPhase = this.sequence.timeSignatures.phaseAt(beat);
    snapshot.bpm = this.sequence.tempo.tempoAt(beat);
    snapshot.playbackRate = this._rate;

    return snapshot;
  }

  public quantize({ division = 1, after = this._clock?.currentTime ?? 0, lead = startLead }: MusicalQuantization = {}): MusicalBoundary {
    if (this._state !== 'playing' || !this._clock) {
      throw new Error('Quantization requires a playing authored transport.');
    }

    if (!Number.isFinite(lead) || lead < 0 || !Number.isFinite(after)) {
      throw new RangeError('Quantization requires a finite audio time and nonnegative lead.');
    }

    const reference = Math.max(after, this._clock.currentTime + lead);
    const position = this._position((reference - this._origin) * this._rate);

    const next = (beat: number): number => {
      if (division === 'bar') {
        return this.sequence.timeSignatures.nextBar(beat);
      }

      const step = division === 'beat' ? 1 : positive(division, 'Beat subdivision');
      const scaled = beat / step;

      return Math.ceil(scaled - Math.min(1e-10, Number.EPSILON * Math.max(1, Math.abs(scaled)) * 4)) * step;
    };

    let beat = next(position.beat);
    let cycle = position.cycle;
    const loop = this._loop;

    if (loop && beat >= loop.endBeat) {
      cycle++;
      beat = next(loop.startBeat);

      if (beat >= loop.endBeat) {
        throw new RangeError('The loop contains no boundary at the requested subdivision.');
      }
    }

    if (!loop && beat > this.sequence.length) {
      throw new RangeError('No requested boundary remains in this arrangement.');
    }

    const absoluteBeat = beat + cycle * (loop?.beatSpan ?? 0);
    const contextTime = this._origin + this._absoluteBeatToTime(absoluteBeat) / this._rate;

    return { authority: 'authored', revision: this._revision, contextTime, beat, absoluteBeat };
  }

  public isCurrent(boundary: MusicalBoundary): boolean {
    return (
      boundary.authority === 'authored' &&
      boundary.revision === this._revision &&
      this._state === 'playing' &&
      boundary.contextTime >= (this._clock?.currentTime ?? Infinity)
    );
  }

  /** @internal Convert an unwrapped authored position using this playback instance's current mapping. */
  public contextTimeAt(absoluteBeat: number): number {
    return this._origin + this._absoluteBeatToTime(finite(absoluteBeat, 'Absolute beat')) / this._rate;
  }

  private _bind(sequence: MusicalSequence, bindings: readonly MusicalTrackBinding[]): Track[] {
    if (bindings.length !== sequence.tracks.length) {
      throw new RangeError('Bind exactly one source to each sequence track.');
    }

    return bindings.map((binding, index) => ({
      ...binding,
      id: sequence.tracks[index]?.id ?? `track-${index}`,
      volume: this._checkedVolume(binding.volume ?? 1),
      muted: binding.muted ?? false,
      solo: binding.solo ?? false,
    }));
  }

  private _compile(): void {
    const { sequence } = this;
    const notes: TimedNote[] = [];

    for (let track = 0; track < sequence.tracks.length; track++) {
      const data = sequence.tracks[track]!;

      for (const { beat, duration, note, velocity = 1 } of data.notes) {
        if (velocity === 0) {
          continue;
        }

        const endBeat = sustainedRelease(Math.min(sequence.length, beat + duration), sequence.length, data.sustain ?? []);
        notes.push({
          index: notes.length,
          track,
          beat,
          endBeat,
          time: sequence.tempo.beatToTime(beat),
          end: sequence.tempo.beatToTime(endBeat),
          note,
          velocity,
          offset: 0,
        });
      }

      for (const { beat, velocity = 1, offset = 0 } of data.triggers ?? []) {
        if (!this._tracks[track]?.sound) {
          throw new TypeError('Sample trigger events require a bound Sound.');
        }

        if (velocity !== 0) {
          notes.push({
            index: notes.length,
            track,
            beat,
            endBeat: sequence.length,
            time: sequence.tempo.beatToTime(beat),
            end: sequence.duration,
            note: null,
            velocity,
            offset,
          });
        }
      }
    }

    this._notes = notes.sort((first, second) => first.time - second.time);
    const loop = this._loopBeats;

    if (loop) {
      const start = sequence.tempo.beatToTime(loop.start);
      const end = sequence.tempo.beatToTime(loop.end);

      if (start < 0 || end <= start || loop.end > sequence.length) {
        throw new RangeError('Loop bounds must form a positive interval within the sequence.');
      }

      this._loop = { start, end, span: end - start, startBeat: loop.start, endBeat: loop.end, beatSpan: loop.end - loop.start };
    }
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

  private _checkedRate(rate: number): number {
    if (!Number.isFinite(rate) || rate < 0.05 || rate > 16) {
      throw new RangeError('Musical playback rate must be in [0.05, 16].');
    }

    return rate;
  }

  private _gains(tracks: ReadonlyArray<Pick<Track, 'volume' | 'muted' | 'solo'>>): number[] {
    const solo = tracks.some(track => track.solo);

    return tracks.map(track => (!track.muted && (!solo || track.solo) ? track.volume : 0));
  }

  private _currentTime(): number {
    return this._state === 'playing' && this._clock
      ? Math.max(this._startTime, (this._clock.currentTime - this._origin) * this._rate)
      : this._heldTime;
  }

  private _position(time: number): { beat: number; cycle: number; absoluteBeat: number } {
    const position = Math.max(this._startTime, time);
    const loop = this._loop;
    const cycle = loop && position >= loop.end ? Math.floor((position - loop.end) / loop.span) + 1 : 0;
    const local = loop && cycle > 0 ? loop.start + ((position - loop.end) % loop.span) : Math.min(position, this.sequence.duration);
    const beat = this.sequence.tempo.timeToBeat(local as Seconds);

    return { beat, cycle, absoluteBeat: beat + cycle * (loop?.beatSpan ?? 0) };
  }

  private _absoluteBeatToTime(beat: number): number {
    const loop = this._loop;

    if (!loop || beat < loop.endBeat) {
      return this.sequence.tempo.beatToTime(beat);
    }

    const cycle = Math.floor((beat - loop.endBeat) / loop.beatSpan) + 1;
    const localBeat = loop.startBeat + ((beat - loop.endBeat) % loop.beatSpan);

    return this.sequence.tempo.beatToTime(localBeat) + cycle * loop.span;
  }

  private _attachClock(context: AudioContext | undefined): void {
    this._clock?.removeEventListener?.('statechange', this._onContextState);
    this._clock = context;
    this._clock?.addEventListener?.('statechange', this._onContextState);
  }

  private readonly _onContextState = (): void => {
    clearTimeout(this._timer);
    this._timer = undefined;
    this._revision++;

    if (this._clock?.state === 'closed') {
      this.stop();
      this._options._onEnd?.();
    } else if (this._clock?.state === 'running') {
      this._refreshMix();
      this._refill();
    }
  };

  private _reset(time: number): void {
    clearTimeout(this._timer);
    this._timer = undefined;
    this._attachClock(undefined);
    this._heldTime = this._startTime = this._scheduledThrough = time;
    this._revision++;
    this._retrigger = false;
    this._mixChanges.length = 0;
    const voices = this._voices;
    this._voices = [];

    for (const { voice } of voices) {
      if (!voice.ended) {
        voice.stop();
      }
    }
  }

  private _cancelFuture(): void {
    const now = this._clock?.currentTime ?? 0;
    this._voices = this._voices.filter(active => {
      if (active.attack > now) {
        active.voice.stop();

        return false;
      }

      return !active.voice.ended;
    });
  }

  private _reanchor(time: number): void {
    this._heldTime = this._startTime = time;
    this._scheduledThrough = time + Number.EPSILON * Math.max(1, time) * 4;

    if (this._clock) {
      this._origin = this._clock.currentTime - time / this._rate;
    }

    this._revision++;
  }

  private _retimeReleases(): void {
    const now = this._clock?.currentTime ?? 0;

    for (const active of this._voices) {
      if (!active.voice.noteOff || active.release <= now) {
        continue;
      }

      const endBeat =
        Math.min(active.event.endBeat, this._loop?.endBeat ?? this.sequence.length) + active.cycle * (this._loop?.beatSpan ?? 0);
      active.release = this._origin + this._absoluteBeatToTime(endBeat) / this._rate;
      active.voice.noteOff(Math.max(now, active.release));
    }
  }

  private readonly _refill = (): void => {
    clearTimeout(this._timer);
    this._timer = undefined;

    if (this._state !== 'playing' && this._state !== 'ended') {
      return;
    }

    this._voices = this._voices.filter(({ voice }) => !voice.ended);
    const now = this._currentTime();

    if (!this._loop && now >= this.sequence.duration && this._state === 'playing') {
      this._heldTime = this.sequence.duration;
      this._state = 'ended';
      this._revision++;
    }

    if (this._state === 'ended' && this._voices.length === 0) {
      if (!this._endReported) {
        this._endReported = true;
        this._options._onEnd?.();
      }

      return;
    }

    if (this._clock?.state === 'suspended' || this._clock?.state === 'closed') {
      return;
    }

    if (this._state === 'playing' && !this._audio.locked) {
      const start = Math.max(now, this._scheduledThrough);
      const end = now + this._lookAhead * this._rate;

      if (start < end) {
        try {
          if (this._retrigger) {
            this._retrigger = false;
            this._reconstruct(now);
          }

          this._schedule(start, end);
          this._scheduleControls(start, end);
          this._scheduledThrough = end;
          this._pruneMix(now);
        } catch (error) {
          this.stop();

          throw error;
        }
      }
    }

    this._timer = setTimeout(
      () => {
        try {
          this._refill();
        } catch (error) {
          if (this._options._onError) {
            this._options._onError(error);
          } else {
            throw error;
          }
        }
      },
      Math.max(1, Math.min(25, this._lookAhead * 500)),
    );
  };

  private _schedule(start: number, end: number): void {
    const loop = this._loop;
    let remaining = this._capacity;

    if (!loop) {
      this._queueWindow(start, end, 0, 0, this.sequence.duration, 0, remaining);

      return;
    }

    let cycle = Math.max(0, Math.floor((start - loop.end) / loop.span) + 1);
    const hasLoopEvent = this._notes.some(({ time }) => time >= loop.start && time < loop.end);

    for (let scanned = 0; scanned < this._capacity; scanned++, cycle++) {
      const cycleEnd = loop.end + cycle * loop.span;
      const anchor = cycle === 0 ? 0 : loop.end + (cycle - 1) * loop.span;
      const localStart = cycle === 0 ? 0 : loop.start;

      if (anchor >= end || (cycle > 0 && !hasLoopEvent)) {
        return;
      }

      if (cycleEnd > start) {
        remaining = this._queueWindow(Math.max(anchor, start), Math.min(cycleEnd, end), localStart, anchor, loop.end, cycle, remaining);
      }
    }

    throw new RangeError('The audio scheduling window exceeds its bounded loop capacity.');
  }

  private _queueWindow(
    from: number,
    through: number,
    localStart: number,
    anchor: number,
    releaseLimit: number,
    cycle: number,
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

    for (let index = low; index < this._notes.length; index++) {
      const event = this._notes[index]!;
      const attack = anchor + (event.time - localStart);

      if (attack >= through || event.time >= releaseLimit) {
        break;
      }

      if (remaining <= 0) {
        throw new RangeError('The audio scheduling window exceeds maxEventsPerRefill; no events were silently dropped.');
      }

      remaining--;
      this._queue(event, attack, anchor + (Math.min(event.end, releaseLimit) - localStart), cycle, event.beat);
    }

    return remaining;
  }

  private _queue(event: TimedNote, attack: number, release: number, cycle: number, expressionBeat: number): void {
    const startAt = this._origin + attack / this._rate;
    const releaseAt = this._origin + release / this._rate;
    const track = this._tracks[event.track]!;
    const gain = this._options._applyMix ? 1 : this._gains(this._tracks)[event.track]!;
    let voice: NoteVoice;

    if (event.note === null) {
      voice = this._audio.play(track.sound!, {
        startAt,
        late: 'skip',
        loop: false,
        volume: gain * event.velocity,
        time: event.offset,
        ...(track.bus ? { bus: track.bus } : {}),
      });
    } else {
      const options: InstrumentPlayOptions & { variationSeed: number; variationIndex: number } = {
        note: event.note,
        noteVelocity: event.velocity,
        startAt,
        late: 'skip',
        volume: gain,
        variationSeed: this._seed,
        variationIndex: (event.index + cycle * this._notes.length) >>> 0,
        ...(track.bus ? { bus: track.bus } : {}),
      };
      voice = this._audio.play(track.instrument, options);
    }

    if (voice.ended) {
      return;
    }

    this._voices.push({ track: event.track, voice, event, cycle, attack: startAt, release: releaseAt });

    if (event.note !== null) {
      voice.noteOff?.(releaseAt);
      voice.setExpression?.(this._controlState(event.track, expressionBeat), startAt);
    }
  }

  private _reconstruct(time: number): void {
    const position = this._position(time);
    const localTime = this.sequence.tempo.beatToTime(position.beat);
    const offset = time - localTime;
    let remaining = this._capacity;

    for (const event of this._notes) {
      if (
        event.note === null ||
        event.time >= localTime ||
        event.end <= localTime ||
        (position.cycle > 0 && event.time < this._loop!.start)
      ) {
        continue;
      }

      if (--remaining < 0) {
        throw new RangeError('Sustained seek reconstruction exceeds maxEventsPerRefill.');
      }

      this._queue(event, time, offset + Math.min(event.end, this._loop?.end ?? this.sequence.duration), position.cycle, position.beat);
    }
  }

  private _controlState(track: number, beat: number): MusicalControlValues {
    const values: { pitchBend: number; expression: number; pan: number } = { pitchBend: 0, expression: 1, pan: 0 };

    for (const change of this.sequence.tracks[track]?.controls ?? []) {
      if (change.beat > beat) {
        break;
      }

      const amount = !change.transition ? 1 : Math.min(1, (beat - change.beat) / change.transition);

      for (const key of ['pitchBend', 'expression', 'pan'] as const) {
        if (change[key] !== undefined) {
          values[key] += (change[key] - values[key]) * amount;
        }
      }
    }

    return values;
  }

  private _scheduleControls(start: number, end: number): void {
    for (const active of this._voices) {
      if (!active.voice.setExpression || active.event.note === null || active.track < 0) {
        continue;
      }

      const offset = active.cycle * (this._loop?.span ?? 0);

      for (const change of this.sequence.tracks[active.track]?.controls ?? []) {
        const time = this.sequence.tempo.beatToTime(change.beat) + offset;
        const at = this._origin + time / this._rate;

        if (time < start || time >= end || at <= active.attack || at >= active.release) {
          continue;
        }

        const duration =
          (this.sequence.tempo.beatToTime(change.beat + (change.transition ?? 0)) - this.sequence.tempo.beatToTime(change.beat)) /
          this._rate;
        active.voice.setExpression(change, at, duration);
      }
    }
  }

  private _mixChange(index: number, patch: MixPatch, transition?: MusicalMixTransition): MusicalBoundary | null {
    this._track(index);

    if ((patch.muted !== undefined && typeof patch.muted !== 'boolean') || (patch.solo !== undefined && typeof patch.solo !== 'boolean')) {
      throw new TypeError('Track mute and solo require booleans.');
    }

    const fade = transition?.fadeBeats ?? 0;

    if (!Number.isFinite(fade) || fade < 0) {
      throw new RangeError('A musical fade must have a finite nonnegative duration.');
    }

    if (!transition?.division && fade === 0) {
      Object.assign(this._tracks[index]!, patch);
      this._refreshMix();

      return null;
    }

    if (!this._options._applyMix) {
      throw new Error('Scheduled track transitions require native timeline bus routing.');
    }

    const now = this._currentTime();
    this._pruneMix(now);

    if (this._mixChanges.length >= maximumMixChanges) {
      throw new RangeError('Too many pending musical mix changes.');
    }

    const boundary = transition?.division ? this.quantize(transition) : this._currentBoundary();
    this._mixChanges.push({ track: index, beat: boundary.absoluteBeat, fadeBeats: fade, patch });
    this._mixChanges.sort((first, second) => first.beat - second.beat);
    this._refreshMix();

    return boundary;
  }

  private _currentBoundary(): MusicalBoundary {
    if (this._state !== 'playing' || !this._clock) {
      throw new Error('A musical gain transition requires a playing transport.');
    }

    const position = this._position(this._currentTime());

    return {
      authority: 'authored',
      revision: this._revision,
      contextTime: this._clock.currentTime,
      beat: position.beat,
      absoluteBeat: position.absoluteBeat,
    };
  }

  private _pruneMix(now: number): void {
    while (this._mixChanges[0] && this._absoluteBeatToTime(this._mixChanges[0].beat + this._mixChanges[0].fadeBeats) <= now) {
      const change = this._mixChanges.shift()!;
      Object.assign(this._tracks[change.track]!, change.patch);
    }
  }

  private _refreshMix(): void {
    if (!this._options._applyMix) {
      const gains = this._gains(this._tracks);

      for (const { track, voice } of this._voices) {
        if (!voice.ended && track >= 0) {
          voice.volume = gains[track]!;
        }
      }

      return;
    }

    if (!this._clock) {
      return;
    }

    const now = this._currentTime();
    const states = this._tracks.map(track => ({ volume: track.volume, muted: track.muted, solo: track.solo }));
    const gains = this._gains(states);
    const curves: GainEnvelope[][] = gains.map(gain => [{ start: -Infinity, end: -Infinity, from: gain, to: gain }]);

    for (const change of this._mixChanges) {
      const time = this._absoluteBeatToTime(change.beat);
      const end = this._absoluteBeatToTime(change.beat + change.fadeBeats);
      const from = change.from && time <= now ? change.from : curves.map(curve => valueAt(curve.at(-1)!, time));
      Object.assign(states[change.track]!, change.patch);
      const to = change.to && time <= now ? change.to : this._gains(states);
      change.from = from;
      change.to = to;

      for (let track = 0; track < curves.length; track++) {
        curves[track]!.push({ start: time, end, from: from[track]!, to: to[track]! });
      }
    }

    for (let track = 0; track < curves.length; track++) {
      const curve = curves[track]!;
      let current = 0;

      while (current + 1 < curve.length && curve[current + 1]!.start <= now) {
        current++;
      }

      const points: MusicalGainPoint[] = [{ time: this._clock.currentTime, value: valueAt(curve[current]!, now), linear: false }];

      if (this._state === 'playing') {
        for (let index = current; index < curve.length; index++) {
          const envelope = curve[index]!;
          const next = curve[index + 1]?.start ?? Infinity;
          const end = Math.min(envelope.end, next);

          if (envelope.start > now) {
            points.push({ time: this._origin + envelope.start / this._rate, value: envelope.from, linear: false });
          }

          if (end > now && Number.isFinite(end)) {
            points.push({ time: this._origin + end / this._rate, value: valueAt(envelope, end), linear: envelope.end > envelope.start });
          }
        }
      }

      this._options._applyMix(track, points);
    }
  }
}
