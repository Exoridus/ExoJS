import type { Seconds } from '#core/units';
import { Signal } from '#core/Signal';
import { AudioBus } from '#audio/AudioBus';
import { AudioInstrument, type InstrumentVoice } from '#audio/AudioInstrument';
import { AudioRegion } from '#audio/AudioRegion';
import type { AudioSystem } from '#audio/AudioSystem';
import { BaseVoice } from '#audio/BaseVoice';
import { getAudioContext } from '#audio/audioContext';
import { NoopVoice } from '#audio/NoopVoice';
import type { Voice } from '#audio/Playable';

import type { AudioTimeline, AudioTimelineSnapshot } from './AudioTimeline';
import type { AudioTimelinePlayback, AudioTimelinePlayOptions, AudioTimelineSource, MusicalMixTransition } from './audioTimelineTypes';
import type { MusicalBoundary, MusicalClockSnapshot, MusicalQuantization } from './MusicalClock';
import { MusicalSequencePlayer, type MusicalTrackBinding } from './MusicalSequencePlayer';
import { TempoMap } from './TempoMap';
import { TimelineCleanup } from './TimelineCleanup';
import type { MusicalGainPoint } from './TimelineGainAutomation';
import { TimelineResources } from './TimelineResources';

interface TrackBus {
  readonly id: string;
  readonly bus: AudioBus;
}

class SkippedTimelineVoice extends NoopVoice implements AudioTimelinePlayback {
  public readonly state = 'ended';
  public readonly paused = false;
  public readonly revision = 0;
  public readonly beat = 0;
  public readonly duration: Seconds;
  public readonly onScheduleError = new Signal<[error: Error]>();
  public time = 0;
  public bpm: number;
  public playbackRate = 1;

  public constructor(bus: AudioBus, snapshot: AudioTimelineSnapshot) {
    super(bus);
    this.duration = snapshot.sequence.duration;
    this.bpm = snapshot.sequence.tempo.tempoAt(0);
  }

  public pause(): void {
    // Skipped playback never creates a transport.
  }

  public resume(): void {
    // Skipped playback never creates a transport.
  }

  public seek(): void {
    // Skipped playback never creates a transport.
  }

  public seekBeat(): void {
    // Skipped playback never creates a transport.
  }

  public setTempo(): void {
    // Skipped playback never creates a transport.
  }

  public update(): void {
    // Skipped playback never creates a transport.
  }

  public setTrackVolume(): null {
    return null;
  }

  public setTrackMute(): null {
    return null;
  }

  public setTrackSolo(): null {
    return null;
  }

  public destroy(): void {
    this.onScheduleError.destroy();
  }

  public read(target?: MusicalClockSnapshot, contextTime = 0): MusicalClockSnapshot {
    return Object.assign(target ?? {}, {
      authority: 'authored' as const,
      revision: 0,
      contextTime,
      state: 'ended' as const,
      beat: 0,
      absoluteBeat: 0,
      beatPhase: 0,
      bar: 0,
      barPhase: 0,
      bpm: this.bpm,
      playbackRate: this.playbackRate,
    });
  }

  public quantize(): MusicalBoundary {
    throw new Error('An ended timeline has no future musical boundary.');
  }

  public isCurrent(): boolean {
    return false;
  }

  public cue(): Voice {
    return new NoopVoice(this.bus);
  }

  public getTrackBus(): AudioBus | undefined {
    return undefined;
  }
}

/** An independent musical transport in the existing native voice and bus graph. */
export class AudioTimelineVoice extends BaseVoice implements AudioTimelinePlayback {
  public readonly onScheduleError = new Signal<[error: Error]>();
  private readonly _input: GainNode;
  private readonly _allTrackBuses = new Set<AudioBus>();
  private readonly _resources = new TimelineResources();
  private _bindings: readonly MusicalTrackBinding[] = [];
  private _trackBuses: TrackBus[] = [];
  private _player: MusicalSequencePlayer | null = null;
  private _finalClock: MusicalClockSnapshot | null = null;
  private _cueBus: AudioBus | null = null;
  private readonly _cueVoices = new Set<Voice>();
  private _destroyed = false;

  /** @internal Constructed by AudioTimeline.createVoice. */
  public static create(
    system: AudioSystem,
    timeline: AudioTimeline,
    snapshot: AudioTimelineSnapshot,
    options: AudioTimelinePlayOptions,
    prepare: boolean,
  ): AudioTimelinePlayback {
    const bus = options.bus ?? system.music;

    if (system.locked || bus.destroyed) {
      if (system.locked) {
        system._warnPlaybackWhileLocked('musical timeline');
      }

      return new SkippedTimelineVoice(bus, snapshot);
    }

    return new AudioTimelineVoice(system, timeline, snapshot, options, prepare);
  }

  private constructor(
    system: AudioSystem,
    _timeline: AudioTimeline,
    snapshot: AudioTimelineSnapshot,
    options: AudioTimelinePlayOptions,
    prepare: boolean,
  ) {
    const context = getAudioContext();
    const input = context.createGain();
    const output = context.createGain();
    super({
      audioContext: context,
      output,
      bus: options.bus ?? system.music,
      system,
      volume: options.muted ? 0 : (options.volume ?? 1),
      prepare,
    });
    this._input = input;
    input.connect(output);

    try {
      const bindings = this._bindTracks({ ...snapshot, bindings: this._resources.retain(snapshot.bindings) });
      this._bindings = bindings;
      this._player = new MusicalSequencePlayer(system, snapshot.sequence, bindings, {
        ...(snapshot.loop ? { loop: snapshot.loop } : {}),
        ...(options.lookAhead === undefined ? {} : { lookAhead: options.lookAhead }),
        ...(options.startAt === undefined ? {} : { startAt: options.startAt }),
        playbackRate: options.playbackRate ?? 1,
        seed: options.seed ?? snapshot.seed,
        ...(options.seekPolicy ? { seekPolicy: options.seekPolicy } : {}),
        ...(options.maxEventsPerRefill ? { maxEventsPerRefill: options.maxEventsPerRefill } : {}),
        _applyMix: this._applyMix,
        _onVoicesChanged: this._pruneRetired,
        _onEnd: () => {
          if (this._cueVoices.size === 0) {
            this._finish();
          }
        },
        _onError: error => {
          try {
            this.onScheduleError.dispatch(error instanceof Error ? error : new Error(String(error)));
          } finally {
            this._finish();
          }
        },
      });
      const beat = options.beat ?? (options.time === undefined ? 0 : snapshot.sequence.tempo.timeToBeat(options.time as Seconds));

      if (beat !== 0) {
        this._player.seek(beat, options.seekPolicy);
      }

      this._initializeOptions(options);
      this._applyHold();
    } catch (error) {
      this._finish();

      throw error;
    }
  }

  public get state(): AudioTimelinePlayback['state'] {
    if (this._destroyed) {
      return 'destroyed';
    }

    return this._ended ? 'ended' : (this._player?.state ?? 'idle');
  }

  public get revision(): number {
    return this._finalClock?.revision ?? this._player?.revision ?? 0;
  }

  public get beat(): number {
    return this._finalClock?.beat ?? this._player?.beat ?? 0;
  }

  public get duration(): Seconds {
    return (this._player?.sequence.duration ?? 0) as Seconds;
  }

  public get time(): number {
    return this._player?.sequence.tempo.beatToTime(this.beat) ?? 0;
  }

  public set time(value: number) {
    this.seek(value);
  }

  public get paused(): boolean {
    return this._pauseRequested;
  }

  public get playbackRate(): number {
    return this._player?.playbackRate ?? 1;
  }

  public set playbackRate(value: number) {
    if (!this._ended && this._player) {
      this._stopCues();
      this._player.playbackRate = value;
    }
  }

  public get bpm(): number {
    return this._player?.sequence.tempo.tempoAt(this.beat) ?? 120;
  }

  public set bpm(value: number) {
    if (!this._player || this._ended) {
      return;
    }

    const beat = this.beat;
    const previous = this._player.sequence.tempo.changes.filter(change => change.beat < beat);
    this.setTempo(new TempoMap([...previous, { beat, bpm: value }]));
  }

  public pause(): void {
    this._pauseRequested = true;
    this._applyHold();
  }

  public resume(): void {
    this._pauseRequested = false;
    this._applyHold();
  }

  public seekBeat(beat: number, policy?: 'next-attack' | 'retrigger'): void {
    if (!this._ended) {
      this._stopCues();
      this._player?.seek(beat, policy);
    }
  }

  /** Seconds in the authored tempo map, distinct from AudioContext seconds and quarter-note seekBeat. */
  public seek(time: number): void {
    if (this._player) {
      this.seekBeat(this._player.sequence.tempo.timeToBeat(time as Seconds));
    }
  }

  public setTempo(tempo: TempoMap): void {
    if (!this._ended) {
      this._stopCues();
      this._player?.setTempo(tempo);
    }
  }

  public update(timeline: AudioTimeline): void {
    if (this._ended || !this._player) {
      return;
    }

    const snapshot = timeline._snapshot();
    this._player.validateUpdate(snapshot.sequence, snapshot.bindings, snapshot.loop ?? null);
    let retained: MusicalTrackBinding[];

    try {
      retained = this._resources.retain(snapshot.bindings);
    } catch (error) {
      this._resources.prune(this._bindings, source => this._player!.usesSource(source));

      throw error;
    }

    try {
      const bindings = this._bindTracks({ ...snapshot, bindings: retained });
      this._bindings = bindings;
      this._player.update(snapshot.sequence, bindings, snapshot.loop ?? null);
      this._pruneRetired();
    } catch (error) {
      // A native graph/allocation failure has no usable partial playback state.
      this._finish();

      throw error;
    }
  }

  public setTrackVolume(index: number, volume: number, transition?: MusicalMixTransition): MusicalBoundary | null {
    return this._ended ? null : (this._player?.setTrackVolume(index, volume, transition) ?? null);
  }

  public setTrackMute(index: number, muted: boolean, transition?: MusicalMixTransition): MusicalBoundary | null {
    return this._ended ? null : (this._player?.setTrackMute(index, muted, transition) ?? null);
  }

  public setTrackSolo(index: number, solo: boolean, transition?: MusicalMixTransition): MusicalBoundary | null {
    return this._ended ? null : (this._player?.setTrackSolo(index, solo, transition) ?? null);
  }

  public getTrackBus(index: number): AudioBus | undefined {
    return this._ended ? undefined : this._trackBuses[index]?.bus;
  }

  public read(target?: MusicalClockSnapshot, contextTime = this._audioContext.currentTime): MusicalClockSnapshot {
    const snapshot = this._finalClock ? Object.assign(target ?? {}, this._finalClock) : this._player!.read(target, contextTime);
    snapshot.contextTime = contextTime;
    snapshot.state = this.state;

    return snapshot;
  }

  public quantize(options?: MusicalQuantization): MusicalBoundary {
    return this._player!.quantize(options);
  }

  public isCurrent(boundary: MusicalBoundary): boolean {
    return !this._ended && this._player!.isCurrent(boundary);
  }

  public cue(
    source: AudioTimelineSource,
    options: MusicalQuantization & {
      readonly note?: number;
      readonly bus?: AudioBus;
      readonly volume?: number;
      readonly duration?: number;
    } = {},
  ): Voice {
    const boundary = this.quantize(options);
    const duration = options.duration ?? 1;

    if (!Number.isFinite(duration) || duration <= 0) {
      throw new RangeError('A musical cue duration must be positive quarter-note beats.');
    }

    const bus = options.bus ?? (this._cueBus ??= this._newBus('cue'));
    const instrument = source instanceof AudioRegion ? new AudioInstrument({ regions: [source] }) : source;
    let voice: Voice;

    try {
      if (instrument instanceof AudioInstrument) {
        const note: InstrumentVoice = this._system.play(instrument, {
          note: options.note ?? 60,
          startAt: boundary.contextTime,
          late: 'skip',
          bus,
          ...(options.volume === undefined ? {} : { volume: options.volume }),
        });
        note.noteOff(this._player!.contextTimeAt(boundary.absoluteBeat + duration));
        voice = note;
      } else {
        voice = this._system.play(instrument, {
          startAt: boundary.contextTime,
          late: 'skip',
          loop: false,
          bus,
          ...(options.volume === undefined ? {} : { volume: options.volume }),
        });
      }
    } catch (error) {
      if (source instanceof AudioRegion) {
        (instrument as AudioInstrument).destroy();
      }

      throw error;
    }

    if (!voice.ended) {
      this._cueVoices.add(voice);
      voice.onEnd.add(() => {
        this._cueVoices.delete(voice);

        if (source instanceof AudioRegion) {
          (instrument as AudioInstrument).destroy();
        }

        if (this._player?.state === 'ended' && this._cueVoices.size === 0 && this._player.activeVoiceCount === 0) {
          this._finish();
        }
      });
    } else if (source instanceof AudioRegion) {
      (instrument as AudioInstrument).destroy();
    }

    return voice;
  }

  public destroy(): void {
    this._destroyed = true;
    this._finish();
  }

  protected override _applyHold(): void {
    if (this._ended || !this._player) {
      return;
    }

    const hold = this._preparing || this._held || this._pauseRequested;

    if (hold) {
      this._player.pause();
    } else {
      this._player.play();
    }

    for (const voice of this._cueVoices) {
      if ('pause' in voice && 'resume' in voice) {
        const pausable = voice as Voice & { pause(): void; resume(): void };

        if (hold) {
          pausable.pause();
        } else {
          pausable.resume();
        }
      }
    }
  }

  protected override _routeThroughPanner(panner: PannerNode): void {
    this._input.disconnect();
    this._input.connect(panner);
    panner.connect(this._output);
  }

  protected override _routeDirect(): void {
    this._input.disconnect();
    this._input.connect(this._output);
  }

  protected override _teardownSource(): void {
    const cleanup = new TimelineCleanup();

    if (this._player) {
      this._finalClock = this._player.read();
      this._finalClock.revision++;
    }

    cleanup.release(() => this._player?.destroy());
    cleanup.release(() => this._stopCues());
    cleanup.release(() => this._resources.destroy());
    this._bindings = [];

    for (const bus of this._allTrackBuses) {
      cleanup.release(() => bus.destroy());
    }

    this._allTrackBuses.clear();
    this._trackBuses.length = 0;
    cleanup.release(() => this._input.disconnect());
    cleanup.release(() => this.onScheduleError.destroy());
    cleanup.finish();
  }

  private _newBus(id: string): AudioBus {
    const bus = new AudioBus(`timeline:${id}`, { parent: this.bus });
    const output = bus.getOutputNode();

    if (!output) {
      bus.destroy();

      throw new Error('A musical track requires an initialized native audio bus.');
    }

    // The native bus still owns its effects and nodes; only its graph destination is the aggregate voice.
    output.disconnect();
    output.connect(this._input);
    this._allTrackBuses.add(bus);

    return bus;
  }

  private _bindTracks(snapshot: AudioTimelineSnapshot): MusicalTrackBinding[] {
    const tracks = snapshot.sequence.tracks.map((track, index): TrackBus => {
      const id = track.id ?? `track-${index}`;

      return this._trackBuses.find(existing => existing.id === id) ?? { id, bus: this._newBus(id) };
    });

    for (const retired of this._trackBuses) {
      if (!tracks.includes(retired)) {
        const gain = retired.bus.getInputNode()?.gain;

        if (gain) {
          if (typeof gain.cancelAndHoldAtTime === 'function') {
            gain.cancelAndHoldAtTime(this._audioContext.currentTime);
          } else {
            const value = gain.value;
            gain.cancelScheduledValues(this._audioContext.currentTime);
            gain.setValueAtTime(value, this._audioContext.currentTime);
          }
        }
      }
    }

    this._trackBuses = tracks;

    return snapshot.bindings.map((binding, index) => ({ ...binding, bus: tracks[index]!.bus }));
  }

  private readonly _applyMix = (track: number, points: readonly MusicalGainPoint[]): void => {
    const gain = this._trackBuses[track]?.bus.getInputNode()?.gain;

    if (!gain || points.length === 0) {
      return;
    }

    gain.cancelScheduledValues(points[0]!.time);

    for (const point of points) {
      if (point.linear) {
        gain.linearRampToValueAtTime(point.value, point.time);
      } else {
        gain.setValueAtTime(point.value, point.time);
      }
    }
  };

  private readonly _pruneRetired = (): void => {
    if (!this._player) {
      return;
    }

    const cleanup = new TimelineCleanup();
    cleanup.release(() => this._resources.prune(this._bindings, source => this._player!.usesSource(source)));
    const current = new Set(this._trackBuses.map(track => track.bus));

    for (const bus of this._allTrackBuses) {
      if (bus !== this._cueBus && !current.has(bus) && !this._player.usesBus(bus)) {
        this._allTrackBuses.delete(bus);
        cleanup.release(() => bus.destroy());
      }
    }

    cleanup.finish();
  };

  private _stopCues(): void {
    const cleanup = new TimelineCleanup();
    const voices = [...this._cueVoices];
    this._cueVoices.clear();

    for (const voice of voices) {
      cleanup.release(() => voice.stop());
    }

    cleanup.finish();
  }
}
