import { seconds } from '#core/units';

import type { AudioBus } from './AudioBus';
import { getAudioContext, isAudioContextReady } from './audioContext';
import type { AudioEffect } from './AudioEffect';
import type { AudioRegion } from './AudioRegion';
import type { AudioSystem } from './AudioSystem';
import { Envelope } from './Envelope';
import { NoopVoice } from './NoopVoice';
import type { Pausable, Playable, PlayOptions, Voice, VoiceProfile } from './Playable';
import { installVoiceEffects, snapshotPlayOptions } from './playbackEffects';
import type { PlaybackPreparationOptions } from './PreparedPlayback';
import { type InstrumentLayer, SampleInstrumentVoice } from './SampleInstrumentVoice';
import type { Sound, SoundPlayOptions } from './Sound';
import { seedVoiceFromPlayOptions, seedVoiceSends } from './spatialOptions';

export interface InstrumentPlayOptions extends PlayOptions, Pick<SoundPlayOptions, 'startAt' | 'late'> {
  /** MIDI key in [0, 127]. Defaults to middle C (60). */
  readonly note?: number;
  /** Normalized attack velocity in [0, 1]. Zero returns a silent, ended voice. Default 1. */
  readonly noteVelocity?: number;
}

/** A single played note, potentially comprising several sample layers. */
export interface InstrumentVoice extends Voice, Pausable {
  readonly note: number;
  readonly noteVelocity: number;
  /** Release gated layers at an absolute audio-context time. One-shot layers play out. */
  noteOff(at?: number): void;
}

export interface AudioInstrumentOptions {
  readonly regions: readonly AudioRegion[];
  /** Active and scheduled notes per AudioSystem. The oldest is stopped when full. Default 32. */
  readonly maxVoices?: number;
  /** How velocity scales amplitude after region selection. Default 'linear'. */
  readonly velocityGain?: 'linear' | 'squared' | 'fixed';
  readonly effects?: readonly AudioEffect[];
}

class SilentInstrumentVoice extends NoopVoice implements InstrumentVoice {
  public readonly paused = false;

  public constructor(
    bus: NoopVoice['bus'],
    public readonly note: number,
    public readonly noteVelocity: number,
  ) {
    super(bus);
  }

  public pause(): void {
    // An ended note has no playback position to retain.
  }

  public resume(): void {
    // An ended note cannot be restarted.
  }

  public noteOff(): void {
    // No sample layer exists to release.
  }
}

/**
 * A polyphonic mapping over borrowed Sound payloads. Sample clips and buffers
 * are shared. The instrument owns its played notes, while the caller owns the
 * Sounds and reusable effect defaults.
 */
export class AudioInstrument implements Playable {
  public readonly regions: readonly AudioRegion[];
  public readonly maxVoices: number;
  public readonly velocityGain: NonNullable<AudioInstrumentOptions['velocityGain']>;
  public readonly effects: readonly AudioEffect[];
  private readonly _active = new Map<AudioSystem, Set<SampleInstrumentVoice>>();
  private _destroyed = false;

  public constructor(options: AudioInstrumentOptions) {
    this.regions = Object.freeze([...options.regions]);
    this.effects = Object.freeze([...(options.effects ?? [])]);
    this.maxVoices = options.maxVoices ?? 32;
    this.velocityGain = options.velocityGain ?? 'linear';

    if (!Number.isSafeInteger(this.maxVoices) || this.maxVoices < 1) {
      throw new RangeError('Instrument maxVoices must be a positive safe integer.');
    }

    if (!['linear', 'squared', 'fixed'].includes(this.velocityGain)) {
      throw new RangeError('Invalid instrument velocity gain curve.');
    }
  }

  public get destroyed(): boolean {
    return this._destroyed;
  }

  /** Wait for all distinct borrowed samples to be playable; cancellation never unloads them. */
  public async prepare(options: PlaybackPreparationOptions = {}): Promise<this> {
    const { signal } = options;
    this._assertLive();
    signal?.throwIfAborted();

    const pending = Promise.all([...new Set(this.regions.map(region => region.sound))].map(sound => sound.loaded));

    if (signal) {
      let abort!: () => void;
      const cancellation = new Promise<never>((_, reject) => {
        abort = (): void =>
          reject(signal.reason instanceof Error ? signal.reason : new DOMException('Instrument preparation was cancelled.', 'AbortError'));
      });
      signal.addEventListener('abort', abort, { once: true });

      try {
        await Promise.race([pending, cancellation]);
      } finally {
        signal.removeEventListener('abort', abort);
      }
    } else {
      await pending;
    }

    signal?.throwIfAborted();
    this._assertLive();

    for (const region of this.regions) {
      const sample = region.sound._instrumentSample();

      if (!sample || (region.loop && region.loop[1] > sample.end - sample.base)) {
        throw new Error('An instrument region has no playable sample or has a loop outside its sample.');
      }
    }

    return this;
  }

  /** Implements Playable. Start notes through AudioSystem.play. */
  public createVoice(system: AudioSystem, options: InstrumentPlayOptions): InstrumentVoice {
    this._assertLive();
    options = snapshotPlayOptions(this, options);
    const note = options.note ?? 60;
    const velocity = options.noteVelocity ?? 1;
    const bus = options.bus ?? system.sound;
    const silence = (): InstrumentVoice => new SilentInstrumentVoice(bus, note, velocity);
    const { startAt, late } = options;
    this._validatePlay(note, velocity, startAt);

    if (velocity === 0 || bus.destroyed) {
      return silence();
    }

    if (!isAudioContextReady()) {
      system._warnPlaybackWhileLocked('instrument');

      return silence();
    }

    const context = getAudioContext();

    if (late === 'skip' && startAt !== undefined && startAt < context.currentTime && !options._prepare) {
      return silence();
    }

    const layers = this._mapLayers(note, velocity, options);

    if (!layers?.length) {
      return silence();
    }

    return this._start(system, bus, context, note, velocity, options, layers) ?? silence();
  }

  private _validatePlay(note: number, velocity: number, startAt: number | undefined): void {
    if (!Number.isInteger(note) || note < 0 || note > 127 || !Number.isFinite(velocity) || velocity < 0 || velocity > 1) {
      throw new RangeError('An instrument note needs a MIDI key [0, 127] and normalized velocity [0, 1].');
    }

    if (startAt !== undefined && (!Number.isFinite(startAt) || startAt < 0)) {
      throw new RangeError('Instrument startAt must be finite, nonnegative AudioContext seconds.');
    }
  }

  private _mapLayers(note: number, velocity: number, options: InstrumentPlayOptions): InstrumentLayer[] | undefined {
    const volume = this.velocityGain === 'fixed' ? 1 : velocity ** (this.velocityGain === 'squared' ? 2 : 1);
    const layers: InstrumentLayer[] = [];

    for (const region of this.regions) {
      if (!region.matches(note, velocity)) {
        continue;
      }

      const sample = region.sound._instrumentSample();

      if (!sample) {
        return undefined;
      }

      const layer = this._layer(region, sample, note, volume, options);

      if (layer) {
        layers.push(layer);
      }
    }

    return layers;
  }

  private _layer(
    region: AudioRegion,
    sample: NonNullable<ReturnType<Sound['_instrumentSample']>>,
    note: number,
    volume: number,
    options: InstrumentPlayOptions,
  ): InstrumentLayer | undefined {
    const offset = sample.base + Math.max(0, options.time ?? 0);
    const relativePitch = region.fixedPitch ? 0 : note - region.rootNote;
    const rate =
      (options.playbackRate ?? 1) * 2 ** (((relativePitch + region.transpose) * 100 + region.tune + (options.detune ?? 0)) / 1200);

    if (!Number.isFinite(rate) || rate <= 0 || !Number.isFinite(offset)) {
      throw new RangeError('Instrument playback requires a finite positive rate and finite sample offset.');
    }

    if (offset >= sample.end) {
      return undefined;
    }

    let loop: readonly [number, number] | undefined;

    if (!region.oneShot && (options.loop ?? region.loop !== undefined)) {
      const [start, end] = region.loop ?? [0, sample.end - sample.base];
      loop = [sample.base + start, sample.base + end];

      if (loop[1] > sample.end) {
        throw new RangeError('Instrument loop lies outside its sample.');
      }
    }

    return {
      buffer: sample.buffer,
      offset,
      end: sample.end,
      loop,
      oneShot: region.oneShot,
      rate,
      gain: region.gain * volume,
      pan: region.pan,
      envelope: new Envelope({ attack: seconds(0.005), decay: seconds(0), sustainLevel: 1, release: seconds(0.04), ...region.envelope }),
    };
  }

  private _start(
    system: AudioSystem,
    bus: AudioBus,
    context: AudioContext,
    note: number,
    velocity: number,
    options: InstrumentPlayOptions,
    layers: readonly InstrumentLayer[],
  ): InstrumentVoice | undefined {
    const { startAt, late } = options;
    let active = this._active.get(system) ?? new Set<SampleInstrumentVoice>();

    if (active.size >= this.maxVoices) {
      active.values().next().value?.stop();
      active = this._active.get(system) ?? active;

      if (this.destroyed || bus.destroyed || active.size >= this.maxVoices) {
        return undefined;
      }
    }

    this._active.set(system, active);
    let voice: SampleInstrumentVoice | undefined;

    const finished = (): void => {
      if (voice) {
        active.delete(voice);
      }

      if (active.size === 0 && this._active.get(system) === active) {
        this._active.delete(system);
      }
    };

    try {
      voice = new SampleInstrumentVoice({
        audioContext: context,
        output: context.createGain(),
        system,
        bus,
        prepare: options._prepare === true,
        volume: options.muted ? 0 : (options.volume ?? 1),
        note,
        noteVelocity: velocity,
        layers,
        startAt,
        late,
        finished,
      });
      active.add(voice);
      installVoiceEffects(voice, options);
      seedVoiceFromPlayOptions(voice, options);
      seedVoiceSends(voice, options);

      if (options._startHeld) {
        voice._setHeld(true);
      }

      voice.begin();

      return voice;
    } catch (error) {
      voice?._cancelImmediately();
      finished();

      throw error;
    }
  }

  /** @internal Describe an instrument's existing pausable capability to scene owners. */
  public _profileVoice(system: AudioSystem, options: InstrumentPlayOptions): VoiceProfile {
    return { bus: options.bus ?? system.sound, pausable: true, duration: null, loop: null, playbackRate: null, detune: null };
  }

  /** Stop this instrument's notes and disallow subsequent play. Borrowed samples stay alive. */
  public destroy(): void {
    this._destroyed = true;
    const errors: unknown[] = [];

    for (const voices of this._active.values()) {
      for (const voice of voices) {
        try {
          voice.stop();
        } catch (error) {
          errors.push(error);
        }
      }
    }

    if (errors.length > 0) {
      throw new AggregateError(errors, 'Instrument note cleanup failed.');
    }
  }

  private _assertLive(): void {
    if (this.destroyed) {
      throw new Error('Cannot use a destroyed AudioInstrument.');
    }
  }
}
