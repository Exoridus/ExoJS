import type { BaseVoice } from '#audio/BaseVoice';
import { AudioInstrument } from '#audio/AudioInstrument';
import { AudioRegion } from '#audio/AudioRegion';
import type { AudioSystem } from '#audio/AudioSystem';
import type { Preparable } from '#audio/Playable';
import type { PlaybackPreparationOptions } from '#audio/PreparedPlayback';
import { Sound } from '#audio/Sound';

import { AudioTimelineTrack } from './AudioTimelineTrack';
import type {
  AudioTimelineOptions,
  AudioTimelinePlayback,
  AudioTimelinePlayOptions,
  AudioTimelineSource,
  AudioTimelineTrackOptions,
} from './audioTimelineTypes';
import { AudioTimelineVoice } from './AudioTimelineVoice';
import { MusicalSequence, type MusicalSequenceTrack } from './MusicalSequence';
import type { MusicalSequenceLoop, MusicalTrackBinding } from './MusicalSequencePlayer';
import { positive } from './musicalTime';
import { TempoMap } from './TempoMap';
import { type MusicalPosition, TimeSignatureMap } from './TimeSignatureMap';

/** @internal Immutable request state; references borrow their instrument and decoded samples. */
export interface AudioTimelineSnapshot {
  readonly sequence: MusicalSequence;
  readonly bindings: readonly MusicalTrackBinding[];
  readonly loop: MusicalSequenceLoop | undefined;
  readonly seed: number;
}

/**
 * Direct sample and instrument authoring over the native AudioContext scheduler.
 * Each AudioSystem.play call snapshots authored data and returns an independent native voice.
 */
export class AudioTimeline implements Preparable<AudioTimelinePlayOptions, BaseVoice & AudioTimelinePlayback> {
  public tempo: TempoMap;
  public timeSignatures: TimeSignatureMap;
  public loop: boolean | MusicalSequenceLoop;
  public length: number | undefined;
  public seed: number;
  private readonly _tracks: AudioTimelineTrack[] = [];
  private readonly _instruments = new Map<AudioTimelineTrack, AudioInstrument>();
  private readonly _ownedInstruments = new Set<AudioInstrument>();
  private readonly _voices = new Set<AudioTimelinePlayback>();
  private readonly _preparations = new Set<AbortController>();
  private _nextTrackId = 0;
  private _destroyed = false;

  public constructor({ bpm = 120, tempo, timeSignatures, length, loop = false, seed = 0 }: AudioTimelineOptions = {}) {
    this.tempo = tempo ?? new TempoMap([{ beat: 0, bpm }]);
    this.timeSignatures = timeSignatures ?? new TimeSignatureMap();
    this.length = length;
    this.loop = loop;
    this.seed = seed;
  }

  public get destroyed(): boolean {
    return this._destroyed;
  }

  public get tracks(): readonly AudioTimelineTrack[] {
    return this._tracks;
  }

  /** A constant authored tempo. Use tempo for a changing map. */
  public get bpm(): number {
    return this.tempo.tempoAt(0);
  }

  public set bpm(value: number) {
    this.tempo = new TempoMap([{ beat: 0, bpm: value }]);
  }

  public addTrack(source: AudioTimelineSource, options: AudioTimelineTrackOptions = {}): AudioTimelineTrack {
    this._assertLive();

    if (!(source instanceof Sound) && !(source instanceof AudioRegion) && !(source instanceof AudioInstrument)) {
      throw new TypeError('An audio track binds a Sound, AudioRegion, or AudioInstrument.');
    }

    let id = options.id;

    if (id === undefined) {
      do {
        id = `track-${this._nextTrackId++}`;
      } while (this._tracks.some(track => track.id === id));
    }

    if (typeof id !== 'string' || id.length === 0 || this._tracks.some(track => track.id === id)) {
      throw new TypeError('An audio track identity must be nonempty and unique in its timeline.');
    }

    const track = new AudioTimelineTrack(this, source, id, options);
    const instrument =
      source instanceof AudioInstrument
        ? source
        : new AudioInstrument({ regions: [source instanceof AudioRegion ? source : new AudioRegion({ sound: source })] });
    this._tracks.push(track);
    this._instruments.set(track, instrument);

    if (source !== instrument) {
      this._ownedInstruments.add(instrument);
    }

    return track;
  }

  public removeTrack(track: AudioTimelineTrack): boolean {
    this._assertLive();
    const index = this._tracks.indexOf(track);

    if (index === -1) {
      return false;
    }

    this._tracks.splice(index, 1);
    this._instruments.delete(track);

    return true;
  }

  /** Convert a notated zero-based bar/beat to an authored quarter-note position. */
  public position(position: MusicalPosition): number {
    return this.timeSignatures.positionToBeat(position);
  }

  public toSequence(): MusicalSequence {
    this._assertLive();
    const tracks = this._tracks.map(track => track._snapshot());

    return new MusicalSequence({
      tempo: this.tempo,
      timeSignatures: this.timeSignatures,
      length: this.length ?? this._derivedLength(tracks),
      tracks,
    });
  }

  public static fromSequence(
    sequence: MusicalSequence,
    sources: ReadonlyArray<AudioTimelineSource | ({ readonly source: AudioTimelineSource } & AudioTimelineTrackOptions)>,
    options: Pick<AudioTimelineOptions, 'loop' | 'seed'> = {},
  ): AudioTimeline {
    if (sources.length !== sequence.tracks.length) {
      throw new RangeError('Bind exactly one source to each musical sequence track.');
    }

    const timeline = new AudioTimeline({
      tempo: sequence.tempo,
      timeSignatures: sequence.timeSignatures,
      length: sequence.length,
      ...options,
    });

    try {
      for (let index = 0; index < sources.length; index++) {
        const binding = sources[index]!;
        const track = sequence.tracks[index]!;
        const direct = binding instanceof Sound || binding instanceof AudioRegion || binding instanceof AudioInstrument;
        const source = direct ? binding : binding.source;
        const metadata = { ...(track.name === undefined ? {} : { name: track.name }), ...(track.id === undefined ? {} : { id: track.id }) };
        const trackOptions = direct ? metadata : { ...metadata, ...binding };
        timeline.addTrack(source, trackOptions)._import(track);
      }

      return timeline;
    } catch (error) {
      timeline.destroy();

      throw error;
    }
  }

  /** Resolve borrowed samples once. This never unlocks audio, creates a context, or starts notes. */
  public async prepare(options: PlaybackPreparationOptions = {}): Promise<this> {
    this._assertLive();
    const { signal } = options;
    signal?.throwIfAborted();
    const controller = new AbortController();
    const abort = (): void => controller.abort(signal?.reason);
    signal?.addEventListener('abort', abort, { once: true });
    this._preparations.add(controller);

    try {
      await Promise.all(
        [...new Set(this._instruments.values())].map(instrument => instrument.prepare({ ...options, signal: controller.signal })),
      );
      controller.signal.throwIfAborted();
      this._assertLive();
      this._snapshot();

      return this;
    } catch (error) {
      controller.abort(error);

      throw error;
    } finally {
      signal?.removeEventListener('abort', abort);
      this._preparations.delete(controller);
    }
  }

  /** @internal Capture the score when AudioSystem accepts a request, including scene deferral. */
  public _snapshotOptions(options: AudioTimelinePlayOptions): AudioTimelinePlayOptions {
    return { ...options, _timeline: options._timeline ?? this._snapshot() };
  }

  /** Implements Playable. Start music through AudioSystem.play. */
  public createVoice(system: AudioSystem, options: AudioTimelinePlayOptions = {}): AudioTimelinePlayback {
    return this._createVoice(system, options, false);
  }

  /** Build a new held voice for {@link AudioSystem.prepare} without invoking ordinary playback. */
  public createPreparedVoice(system: AudioSystem, options: AudioTimelinePlayOptions): BaseVoice & AudioTimelinePlayback {
    const voice = this._createVoice(system, options, true);

    if (!(voice instanceof AudioTimelineVoice) || voice.ended) {
      throw new Error('The source could not create a prepared voice. Load it and check its playback window and pool first.');
    }

    return voice;
  }

  private _createVoice(system: AudioSystem, options: AudioTimelinePlayOptions, prepare: boolean): AudioTimelinePlayback {
    this._assertLive();
    const snapshot = options._timeline ?? this._snapshot();
    const voice = AudioTimelineVoice.create(system, this, snapshot, options, prepare);

    if (!voice.ended) {
      this._voices.add(voice);
      voice.onEnd.add(() => this._voices.delete(voice));
    }

    return voice;
  }

  /** @internal Scene lifecycle capability profile, with seconds-based seeking kept distinct from seekBeat. */
  public _profileVoice(
    system: AudioSystem,
    options: AudioTimelinePlayOptions,
  ): { bus: AudioSystem['music']; pausable: boolean; duration: number; loop: null; playbackRate: null; detune: null } {
    return {
      bus: options.bus ?? system.music,
      pausable: true,
      duration: this.toSequence().duration,
      loop: null,
      playbackRate: null,
      detune: null,
    };
  }

  /** Stop this timeline's voices and release implicit instruments. Borrowed Sounds remain caller-owned. */
  public destroy(): void {
    if (this._destroyed) {
      return;
    }

    this._destroyed = true;
    const errors: unknown[] = [];

    for (const preparation of this._preparations) {
      preparation.abort(new Error('Audio timeline was destroyed while preparing its samples.'));
    }

    this._preparations.clear();

    for (const resource of [...this._voices, ...this._ownedInstruments]) {
      try {
        resource.destroy();
      } catch (error) {
        errors.push(error);
      }
    }

    this._voices.clear();
    this._ownedInstruments.clear();
    this._instruments.clear();
    this._tracks.length = 0;

    if (errors.length > 0) {
      throw new AggregateError(errors, 'Audio timeline cleanup failed.');
    }
  }

  /** @internal */
  public _snapshot(): AudioTimelineSnapshot {
    const sequence = this.toSequence();
    const loop = this.loop === true ? { start: 0, end: sequence.length } : this.loop || undefined;

    if (
      loop &&
      (!Number.isFinite(loop.start) || loop.start < 0 || !Number.isFinite(loop.end) || loop.end > sequence.length || loop.end <= loop.start)
    ) {
      throw new RangeError('An audio loop must be a positive interval within the authored score.');
    }

    if (!Number.isInteger(this.seed) || this.seed < 0 || this.seed > 0xffff_ffff) {
      throw new RangeError('Timeline seed must be an unsigned 32-bit integer.');
    }

    const bindings = this._tracks.map((track, index): MusicalTrackBinding => {
      const { source, volume, muted, solo } = track;

      if (!Number.isFinite(volume) || volume < 0 || volume > 1 || typeof muted !== 'boolean' || typeof solo !== 'boolean') {
        throw new RangeError('Track volume must be in [0, 1] and mute/solo must be boolean.');
      }

      if ((sequence.tracks[index]!.triggers?.length ?? 0) > 0 && !(source instanceof Sound)) {
        throw new TypeError('Natural-duration sample triggers require a Sound track. Use note() on instruments or regions.');
      }

      return { instrument: this._instruments.get(track)!, ...(source instanceof Sound ? { sound: source } : {}), volume, muted, solo };
    });

    return Object.freeze({
      sequence,
      bindings: Object.freeze(bindings),
      loop: loop ? Object.freeze({ ...loop }) : undefined,
      seed: this.seed,
    });
  }

  private _derivedLength(tracks: readonly MusicalSequenceTrack[]): number {
    let last = 0;

    for (const track of tracks) {
      for (const note of track.notes) {
        last = Math.max(last, note.beat + note.duration);
      }

      for (const trigger of track.triggers ?? []) {
        last = Math.max(last, trigger.beat + 1);
      }

      for (const change of [...(track.sustain ?? []), ...(track.controls ?? [])]) {
        last = Math.max(last, change.beat);
      }
    }

    return last === 0 ? 0 : Math.ceil(positive(last, 'Authored length'));
  }

  private _assertLive(): void {
    if (this._destroyed) {
      throw new Error('Cannot use a destroyed audio timeline.');
    }
  }
}
