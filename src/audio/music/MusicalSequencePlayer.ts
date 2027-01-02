import type { AudioBus } from '#audio/AudioBus';
import { getAudioContext } from '#audio/audioContext';
import type { AudioInstrument, InstrumentPlayOptions } from '#audio/AudioInstrument';
import type { AudioSystem } from '#audio/AudioSystem';
import { finite } from '#audio/finite';
import type { Pausable, Voice } from '#audio/Playable';
import type { Sound } from '#audio/Sound';
import type { Seconds } from '#core/units';

import type { MusicalMixTransition } from './audioTimelineTypes';
import type { MusicalBoundary, MusicalClock, MusicalClockSnapshot, MusicalQuantization } from './MusicalClock';
import { type MusicalControlValues, MusicalSequence, type MusicalSustainChange } from './MusicalSequence';
import { positive } from './musicalTime';
import { type TempoMap } from './TempoMap';
import { TimelineCleanup } from './TimelineCleanup';
import { TimelineControls } from './TimelineControls';
import { type MusicalGainPoint, type MusicalMixPatch, TimelineGainAutomation } from './TimelineGainAutomation';

/** One binding per score track. Samples, instruments, and buses remain borrowed. */
export interface MusicalTrackBinding {
  readonly instrument: AudioInstrument;
  readonly sound?: Sound;
  readonly bus?: AudioBus;
  readonly volume?: number;
  readonly muted?: boolean;
  readonly solo?: boolean;
}

/** Marks the start and end of the passage to repeat during sequence playback. */
export interface MusicalSequenceLoop {
  readonly start: number;
  readonly end: number;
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
  /** @internal Reclaim retired track buses and retained resource descriptors. */
  readonly _onVoicesChanged?: () => void;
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
  readonly authored: Readonly<Pick<Track, 'volume' | 'muted' | 'solo'>>;
}

interface ActiveNote {
  track: number;
  readonly voice: NoteVoice;
  readonly event: TimedNote;
  readonly source: AudioInstrument | Sound;
  cycle: number;
  attack: number;
  release: number;
  controls: number;
}

interface Loop {
  readonly start: number;
  readonly end: number;
  readonly startBeat: number;
  readonly endBeat: number;
  readonly span: number;
  readonly beatSpan: number;
}

interface MusicalPosition {
  beat: number;
  cycle: number;
  absoluteBeat: number;
}

const startLead = 0.02;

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
  private _authoredTempo: TempoMap;
  private _notes: readonly TimedNote[] = [];
  private _controls: TimelineControls | null = null;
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
  private readonly _gainPlan: TimelineGainAutomation;
  private _endReported = false;
  private _nextStartAt: number | undefined;
  private _pausedAt = 0;
  private _pausedLead = 0;
  private _pausedEnded = false;
  private readonly _readPosition: MusicalPosition = { beat: 0, cycle: 0, absoluteBeat: 0 };

  public constructor(
    private readonly _audio: AudioSystem,
    sequence: MusicalSequence,
    bindings: readonly MusicalTrackBinding[],
    options: MusicalSequencePlayerOptions = {},
  ) {
    this.sequence = sequence;
    this._authoredTempo = sequence.tempo;
    this._options = options;
    this._lookAhead = positive(options.lookAhead ?? 0.1, 'Lookahead');
    this._rate = this._checkedRate(options.playbackRate ?? 1);
    this._capacity = options.maxEventsPerRefill ?? 4096;
    this._seed = options.seed ?? 0;
    this._nextStartAt = options.startAt;
    this._loopBeats = options.loop;
    this._tracks = this._bind(sequence, bindings);
    this._gainPlan = new TimelineGainAutomation(this._tracks, beat => this._absoluteBeatToTime(beat));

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

    this.validateUpdate(sequence, bindings, options.loop);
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
    const lead = this._remainingLead(now);
    const controls = this._captureControls();
    this._gainPlan.capture(this._position(now).absoluteBeat, now);
    this._cancelFuture();
    this._rate = value;
    this._reanchor(now, lead);
    this._retimeReleases();
    this._refreshControls(controls);
    this._refreshMix();
    this._refill();
  }

  public get activeVoiceCount(): number {
    return this._voices.filter(({ voice }) => !voice.ended).length;
  }

  /** @internal Resource/graph reclamation never revokes an audible native voice. */
  public usesSource(source: AudioInstrument | Sound): boolean {
    return this._voices.some(active => active.source === source && !active.voice.ended);
  }

  /** @internal Includes retired tracks whose native release tails still use this bus. */
  public usesBus(bus: AudioBus): boolean {
    return this._voices.some(active => active.voice.bus === bus && !active.voice.ended);
  }

  public play(): boolean {
    if (this._state === 'destroyed' || this._audio.locked) {
      return false;
    }

    if (this._state === 'playing') {
      return true;
    }

    if (this._state === 'ended') {
      return true;
    }

    const resuming = this._state === 'paused' && this._clock !== undefined;
    const context = getAudioContext();
    this._attachClock(context);
    const requested = this._nextStartAt;
    this._nextStartAt = undefined;
    this._origin =
      (resuming ? context.currentTime + this._pausedLead : Math.max(context.currentTime, requested ?? context.currentTime + startLead)) -
      this._heldTime / this._rate;
    this._state = resuming && this._pausedEnded ? 'ended' : 'playing';
    this._pausedEnded = false;
    this._revision++;

    if (this._state !== 'ended') {
      this._endReported = false;
    }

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
    if (this._state !== 'playing' && this._state !== 'ended') {
      return;
    }

    this._heldTime = this._currentTime();
    this._pausedEnded = this._state === 'ended';
    this._pausedLead = this._remainingLead(this._heldTime);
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
    try {
      this.stop();
    } finally {
      this._state = 'destroyed';
    }
  }

  /** Preserve the playhead and already sounding notes while replacing future tempo conversion. */
  public setTempo(tempo: TempoMap): void {
    if (this._state === 'destroyed') {
      return;
    }

    const previous = this._currentTime();
    const position = this._position(previous);
    const priorControls = this._controls!;
    const priorTime = this.sequence.tempo.beatToTime(position.beat);
    const lead = this._remainingLead(previous);
    const controls = this._captureControls();
    this._gainPlan.capture(position.absoluteBeat, previous);
    this._cancelFuture();
    this.sequence = new MusicalSequence({
      tempo,
      length: this.sequence.length,
      tracks: this.sequence.tracks,
      timeSignatures: this.sequence.timeSignatures,
    });
    this._compile();
    this._controls!.retain(priorControls, priorTime, tempo.beatToTime(position.beat), position.cycle);
    const time = this._absoluteBeatToTime(position.absoluteBeat);
    this._reanchor(time, lead);
    this._retimeReleases();
    this._refreshControls(controls);
    this._refreshMix();
    this._refill();
  }

  /** @internal Validate edits before the owning native voice mutates graph bindings. */
  public validateUpdate(
    sequence: MusicalSequence,
    bindings: readonly MusicalTrackBinding[],
    loop: MusicalSequenceLoop | null | undefined = this._loopBeats,
  ): void {
    this._bind(sequence, bindings);

    if (
      loop &&
      (!Number.isFinite(loop.start) || !Number.isFinite(loop.end) || loop.start < 0 || loop.end <= loop.start || loop.end > sequence.length)
    ) {
      throw new RangeError('Loop bounds must form a positive interval within the sequence.');
    }

    for (let index = 0; index < sequence.tracks.length; index++) {
      if ((sequence.tracks[index]!.triggers?.length ?? 0) > 0 && !bindings[index]?.sound) {
        throw new TypeError('Sample trigger events require a bound Sound.');
      }
    }
  }

  /** Replace future events; the caller owns graph rebinding before this method. Existing audible notes are retained. */
  public update(
    sequence: MusicalSequence,
    bindings: readonly MusicalTrackBinding[],
    loop: MusicalSequenceLoop | null | undefined = this._loopBeats,
  ): void {
    if (this._state === 'destroyed') {
      return;
    }

    this.validateUpdate(sequence, bindings, loop);
    const authoredTempo = sequence.tempo;

    if (authoredTempo === this._authoredTempo && authoredTempo !== this.sequence.tempo) {
      sequence = new MusicalSequence({
        tempo: this.sequence.tempo,
        tracks: sequence.tracks,
        length: sequence.length,
        timeSignatures: sequence.timeSignatures,
      });
    }

    const tempoChanged = sequence.tempo !== this.sequence.tempo;
    const tracks = this._bind(sequence, bindings);
    const sameLoop = loop?.start === this._loopBeats?.start && loop?.end === this._loopBeats?.end;
    const previous = this._currentTime();
    const current = this._position(previous);
    const priorControls = this._controls!;
    const priorTime = this.sequence.tempo.beatToTime(current.beat);
    const lead = this._remainingLead(previous);
    const controls = this._captureControls();
    this._gainPlan.capture(current.absoluteBeat, previous);
    const oldTracks = this._tracks;
    this._cancelFuture();

    for (const active of this._voices) {
      const id = oldTracks[active.track]?.id;
      active.track = sameLoop ? tracks.findIndex(track => track.id === id) : -1;
    }

    this._gainPlan.rebind(tracks, previous, !sameLoop);
    this.sequence = sequence;
    this._authoredTempo = authoredTempo;
    this._tracks = tracks;
    this._loopBeats = loop ?? undefined;
    this._compile();

    if (sameLoop) {
      this._controls!.retain(
        priorControls,
        priorTime,
        sequence.tempo.beatToTime(current.beat),
        current.cycle,
        tracks.map(track => oldTracks.findIndex(old => old.id === track.id)),
      );
    }

    const beat = sameLoop ? current.absoluteBeat : Math.min(current.beat, this._loop?.endBeat ?? sequence.length);
    this._reanchor(this._absoluteBeatToTime(Math.min(beat, this._loop ? Infinity : sequence.length)), lead);

    if (tempoChanged && sameLoop) {
      this._retimeReleases();
    }

    this._refreshControls(controls);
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
    const { beat, absoluteBeat } = this._position(time, this._readPosition);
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

    // The display position clamps at the arrangement end, but a requested
    // future boundary must not resolve backwards to that clamped endpoint.
    if (!this._loop && reference > this._origin + this.sequence.duration / this._rate) {
      throw new RangeError('No requested boundary remains in this arrangement.');
    }

    const position = this._position((reference - this._origin) * this._rate);

    const next = (beat: number): number => {
      if (division === 'bar') {
        return this.sequence.timeSignatures.nextBar(beat);
      }

      const step = division === 'beat' ? 1 : positive(division, 'Beat subdivision');
      const scaled = beat / step;

      return Math.max(0, Math.ceil(scaled - Math.min(1e-10, Number.EPSILON * Math.max(1, Math.abs(scaled)) * 4)) * step);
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

    for (const binding of bindings) {
      if (
        (binding.muted !== undefined && typeof binding.muted !== 'boolean') ||
        (binding.solo !== undefined && typeof binding.solo !== 'boolean')
      ) {
        throw new TypeError('Track mute and solo require booleans.');
      }
    }

    return bindings.map((binding, index) => ({
      ...binding,
      id: sequence.tracks[index]?.id ?? `track-${index}`,
      volume: this._checkedVolume(binding.volume ?? 1),
      muted: binding.muted ?? false,
      solo: binding.solo ?? false,
      authored: { volume: this._checkedVolume(binding.volume ?? 1), muted: binding.muted ?? false, solo: binding.solo ?? false },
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
    this._controls = new TimelineControls(sequence);
    const loop = this._loopBeats;
    this._loop = undefined;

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

  private _currentTime(): number {
    return this._state === 'playing' && this._clock
      ? Math.max(this._startTime, (this._clock.currentTime - this._origin) * this._rate)
      : this._heldTime;
  }

  private _position(time: number, target?: MusicalPosition): MusicalPosition {
    target ??= { beat: 0, cycle: 0, absoluteBeat: 0 };
    const position = Math.max(this._startTime, time);
    const loop = this._loop;
    const cycle = loop && position >= loop.end ? Math.floor((position - loop.end) / loop.span) + 1 : 0;
    const local = loop && cycle > 0 ? loop.start + ((position - loop.end) % loop.span) : Math.min(position, this.sequence.duration);
    const beat = this.sequence.tempo.timeToBeat(local as Seconds);

    target.beat = beat;
    target.cycle = cycle;
    target.absoluteBeat = beat + cycle * (loop?.beatSpan ?? 0);

    return target;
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
    const cleanup = new TimelineCleanup();
    this._gainPlan.reset(this._currentTime());
    clearTimeout(this._timer);
    this._timer = undefined;
    cleanup.release(() => this._attachClock(undefined));
    this._heldTime = this._startTime = this._scheduledThrough = time;
    this._pausedLead = 0;
    this._pausedEnded = false;
    this._revision++;
    this._retrigger = false;
    const voices = this._voices;
    this._voices = [];

    for (const { voice } of voices) {
      if (!voice.ended) {
        cleanup.release(() => voice.stop());
      }
    }

    cleanup.finish();
  }

  private _cancelFuture(): void {
    const now = this._state === 'paused' ? this._pausedAt : (this._clock?.currentTime ?? 0);
    const cleanup = new TimelineCleanup();
    this._voices = this._voices.filter(active => {
      if (active.attack > now) {
        cleanup.release(() => active.voice.stop());

        return !active.voice.ended;
      }

      return !active.voice.ended;
    });
    cleanup.finish();
  }

  private _remainingLead(time: number): number {
    if (!this._clock) {
      return 0;
    }

    const reference = this._state === 'paused' ? this._pausedAt : this._clock.currentTime;

    const lead = this._origin + time / this._rate - reference;

    return lead > 1e-9 ? lead : 0;
  }

  private _reanchor(time: number, lead = 0): void {
    this._heldTime = this._startTime = time;
    this._scheduledThrough = lead > 0 ? time : time + Number.EPSILON * Math.max(1, time) * 4;

    if (this._clock) {
      if (this._state === 'paused') {
        const shift = this._clock.currentTime - this._pausedAt;

        for (const active of this._voices) {
          active.attack += shift;
          active.release += shift;
        }

        this._pausedAt = this._clock.currentTime;
        this._pausedLead = lead;
      }

      this._origin = this._clock.currentTime + lead - time / this._rate;
    }

    this._revision++;
  }

  private _retimeReleases(): void {
    const now = this._clock?.currentTime ?? 0;

    for (const active of this._voices) {
      if (active.track < 0 || !active.voice.noteOff || active.release <= now) {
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

    const before = this._voices.length;
    this._voices = this._voices.filter(({ voice }) => !voice.ended);

    if (this._voices.length !== before) {
      this._options._onVoicesChanged?.();
    }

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

          if (now > this._scheduledThrough + Number.EPSILON * Math.max(1, now) * 4) {
            this._refreshControls();
          }

          this._schedule(start, end);
          this._scheduleControls(start, end);
          this._scheduledThrough = end;
          this._gainPlan.prune(now);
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
    const gain = this._options._applyMix ? 1 : this._gainPlan.gains()[event.track]!;
    let voice: NoteVoice;

    if (event.note === null) {
      voice = this._audio.play(track.sound!, {
        startAt,
        late: 'skip',
        loop: false,
        volume: gain * event.velocity * (track.sound!.muted ? 0 : track.sound!.volume),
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

    const active: ActiveNote = {
      track: event.track,
      voice,
      event,
      source: event.note === null ? track.sound! : track.instrument,
      cycle,
      attack: startAt,
      release: releaseAt,
      controls: 0,
    };
    this._voices.push(active);

    if (event.note !== null) {
      voice.noteOff?.(releaseAt);
      this._controls!.initialize(active, this.sequence.tempo.beatToTime(expressionBeat), startAt, this._rate);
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

  private _captureControls(): Map<ActiveNote, MusicalControlValues> {
    const captured = new Map<ActiveNote, MusicalControlValues>();
    const reference = this._state === 'paused' ? this._pausedAt : (this._clock?.currentTime ?? 0);
    const time = this._currentTime();

    for (const active of this._voices) {
      if (active.event.note !== null && active.track >= 0 && active.attack <= reference && active.release > reference) {
        const values = this._controls!.capture(active, time - active.cycle * (this._loop?.span ?? 0));

        if (values) {
          captured.set(active, values);
        }
      }
    }

    return captured;
  }

  private _refreshControls(preserved?: ReadonlyMap<ActiveNote, MusicalControlValues>): void {
    const now = this._clock?.currentTime ?? 0;
    const time = this._currentTime();

    for (const active of this._voices) {
      if (active.event.note !== null && active.track >= 0 && active.attack <= now && active.release > now) {
        this._controls!.initialize(active, time - active.cycle * (this._loop?.span ?? 0), now, this._rate, preserved?.get(active));
      }
    }
  }

  private _scheduleControls(start: number, end: number): void {
    let remaining = this._capacity;

    for (const active of this._voices) {
      if (active.event.note !== null && active.track >= 0) {
        remaining = this._controls!.schedule(
          active,
          active.cycle * (this._loop?.span ?? 0),
          start,
          end,
          this._origin,
          this._rate,
          remaining,
        );
      }
    }
  }

  private _mixChange(index: number, patch: MusicalMixPatch, transition?: MusicalMixTransition): MusicalBoundary | null {
    this._track(index);

    if ((patch.muted !== undefined && typeof patch.muted !== 'boolean') || (patch.solo !== undefined && typeof patch.solo !== 'boolean')) {
      throw new TypeError('Track mute and solo require booleans.');
    }

    const fade = transition?.fadeBeats ?? 0;

    if (!Number.isFinite(fade) || fade < 0) {
      throw new RangeError('A musical fade must have a finite nonnegative duration.');
    }

    const quantized = transition?.division !== undefined;

    if (!quantized && fade === 0 && !this._gainPlan.pending) {
      this._gainPlan.immediate(index, patch);
      this._refreshMix();

      return null;
    }

    if (!this._options._applyMix) {
      throw new Error('Scheduled track transitions require native timeline bus routing.');
    }

    const now = this._currentTime();
    this._gainPlan.prune(now);

    const boundary = quantized ? this.quantize(transition) : this._currentBoundary(fade === 0);
    this._gainPlan.add(index, patch, boundary.absoluteBeat, fade, now);
    this._refreshMix();

    return !quantized && fade === 0 ? null : boundary;
  }

  private _currentBoundary(allowHeld = false): MusicalBoundary {
    if ((!allowHeld && this._state !== 'playing') || !this._clock) {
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

  private _refreshMix(): void {
    if (!this._options._applyMix) {
      const gains = this._gainPlan.gains();

      for (const { track, voice, event, source } of this._voices) {
        if (!voice.ended && track >= 0) {
          const sample = event.note === null ? (source as Sound) : null;
          voice.volume = gains[track]! * (sample ? event.velocity * (sample.muted ? 0 : sample.volume) : 1);
        }
      }

      return;
    }

    if (this._clock) {
      this._gainPlan.apply(
        this._currentTime(),
        this._clock.currentTime,
        this._origin,
        this._rate,
        this._state === 'playing',
        this._options._applyMix,
      );
    }
  }
}
