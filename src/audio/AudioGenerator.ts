import { clamp } from '#math/utils';

import { getAudioContext, isAudioContextReady } from './audioContext';
import type { AudioEffect } from './AudioEffect';
import { AudioGeneratorVoice } from './AudioGeneratorVoice';
import type { AudioSystem } from './AudioSystem';
import type { BaseVoice } from './BaseVoice';
import type { Envelope } from './Envelope';
import { NoopVoice } from './NoopVoice';
import type { Pausable, Playable, PlayOptions, Preparable, RatePitched, Voice, VoiceProfile } from './Playable';
import { installVoiceEffects, snapshotPlayOptions } from './playbackEffects';
import { SoundPoolStrategy } from './Sound';
import { seedVoiceFromPlayOptions, seedVoiceSends } from './spatialOptions';

/** Selects the waveform produced by a synthesized oscillator, such as a sine wave or a sawtooth. */
export type OscillatorType = 'sine' | 'square' | 'sawtooth' | 'triangle';

/** Construction options for {@link AudioGenerator}. */
export interface AudioGeneratorOptions {
  /** Reusable insert defaults for each independent generator voice. */
  effects?: readonly AudioEffect[];
  /** Oscillator frequency in Hz. Default 440 (A4). */
  frequency?: number;
  /** Oscillator waveform. Default `'sine'`. */
  type?: OscillatorType;
  /** Pitch detune in cents. Default 0. */
  detune?: number;
  /** Optional ADSR envelope. Default `null` (no envelope). */
  envelope?: Envelope | null;
  /** Default volume applied to new voices. Range [0, 1]. Default 1. */
  volume?: number;
  /** Default muted flag (starts a voice at volume 0). Default false. */
  muted?: boolean;
  /** Maximum concurrent voices. Default 8. */
  poolSize?: number;
  /** Eviction strategy when the pool is full. Default `FirstInFirstOut`. */
  poolStrategy?: SoundPoolStrategy;
  /**
   * Priority shared by every voice this generator starts. The `LowestPriority`
   * strategy cannot tell such voices apart, so it evicts the oldest; this field
   * does not change eviction. Default 0.
   */
  priority?: number;
}

/** Internal record tracking an active voice for pool management. */
const generatorSettings = Symbol('generatorSettings');
interface GeneratorRequest extends PlayOptions {
  [generatorSettings]?: { frequency: number; type: OscillatorType; envelope: Envelope | null };
}

interface PooledGeneratorVoice {
  readonly voice: AudioGeneratorVoice;
  readonly startedAt: number;
}

/**
 * Procedural tone generator - produces audio from an `OscillatorNode` without
 * any decoded asset. Good for prototyping, game-jam SFX, retro bleeps, and
 * synth-style tones.
 *
 * `AudioGenerator` is a **data descriptor**: it holds the current synth settings
 * (`frequency`, `type`, `detune`, `envelope`) and default playback parameters.
 * Each `AudioSystem.play(generator, options)` snapshots those settings into a
 * fresh {@link AudioGeneratorVoice} and returns it. For per-note playback, set
 * `generator.frequency` (or use {@link AudioGenerator.setNote}) before playing:
 *
 * ```ts
 * generator.setNote(69);            // A4
 * const voice = app.audio.play(generator);
 * // ...later
 * if ('detune' in voice) voice.detune = 1200; // up one octave
 * voice.stop();                     // triggers the envelope release, if any
 * ```
 *
 * Routes through the system's `sound` bus by default.
 */
export class AudioGenerator implements Preparable<PlayOptions, BaseVoice & Pausable & RatePitched> {
  /** Current oscillator frequency in Hz. Snapshotted into each new voice. */
  public frequency: number;
  /** Current oscillator waveform. */
  public type: OscillatorType;
  /** Current pitch detune in cents. */
  public detune: number;
  /** Optional ADSR envelope applied to each voice. */
  public envelope: Envelope | null;
  /** Default volume for new voices. Range [0, 1]. */
  public volume: number;
  /** Default muted flag (starts a voice at volume 0). */
  public muted: boolean;
  /** Reusable insert defaults, captured once per request. */
  public effects: readonly AudioEffect[];

  private _poolSize: number;
  private _poolStrategy: SoundPoolStrategy;
  /** Priority shared by every voice this generator starts; it does not change eviction. */
  public priority: number;

  private readonly _activeVoices: PooledGeneratorVoice[] = [];

  public get poolSize(): number {
    return this._poolSize;
  }

  public set poolSize(value: number) {
    this._poolSize = Math.max(1, Math.floor(value));
    this._evictDownTo(this._poolSize);
  }

  public get poolStrategy(): SoundPoolStrategy {
    return this._poolStrategy;
  }

  public set poolStrategy(value: SoundPoolStrategy) {
    this._poolStrategy = value;
  }

  public constructor(options: AudioGeneratorOptions = {}) {
    this.frequency = options.frequency ?? 440;
    this.type = options.type ?? 'sine';
    this.detune = options.detune ?? 0;
    this.envelope = options.envelope ?? null;
    this.volume = clamp(options.volume ?? 1, 0, 1);
    this.muted = options.muted ?? false;
    this.effects = options.effects ?? [];

    this._poolSize = Math.max(1, Math.floor(options.poolSize ?? 8));
    this._poolStrategy = options.poolStrategy ?? SoundPoolStrategy.FirstInFirstOut;
    this.priority = options.priority ?? 0;
  }

  /** Set {@link AudioGenerator.frequency} from a MIDI note number (69 = A4 = 440 Hz). */
  public setNote(midiNote: number): this {
    this.frequency = AudioGenerator.midiToFrequency(midiNote);

    return this;
  }

  /** Frequency in Hz for a MIDI note number, without mutating the generator. */
  public static midiToFrequency(midiNote: number): number {
    return 440 * Math.pow(2, (midiNote - 69) / 12);
  }

  /**
   * Implements {@link Playable}. Called by {@link AudioSystem.play}.
   *
   * Snapshots the current synth settings into a new {@link AudioGeneratorVoice}.
   * Returns an already-ended {@link NoopVoice} when the `AudioContext` is still
   * locked by the autoplay policy - oscillators are ephemeral and cannot be
   * deferred. An eviction callback can also fill the available pool slot;
   * this call then returns an already-ended voice without starting an oscillator.
   */
  public createVoice(system: AudioSystem, options: PlayOptions): Voice {
    return this._createVoice(system, options, false);
  }

  /** Build a new held voice for {@link AudioSystem.prepare} without invoking ordinary playback. */
  public createPreparedVoice(system: AudioSystem, options: PlayOptions): BaseVoice & Pausable & RatePitched {
    const voice = this._createVoice(system, options, true);

    if (!(voice instanceof AudioGeneratorVoice) || voice.ended) {
      throw new Error('The source could not create a prepared voice. Load it and check its playback window and pool first.');
    }

    return voice;
  }

  private _createVoice(system: AudioSystem, options: PlayOptions, prepare: boolean): Voice {
    options = snapshotPlayOptions(this, options);
    const settings = (options as GeneratorRequest)[generatorSettings] ?? {
      // A custom Playable can delegate after its own effect snapshot. Capture
      // the native oscillator settings at that delegation boundary as well.
      frequency: this.frequency,
      type: this.type,
      envelope: this.envelope,
    };
    const bus = options.bus ?? system.sound;

    if (!isAudioContextReady()) {
      system._warnPlaybackWhileLocked('generator');

      return new NoopVoice(bus);
    }

    this._pruneEndedVoices();

    this._evictDownTo(this._poolSize - 1);

    // onEnd may have reused the free slot or changed the capacity. Its voices
    // belong to the pool; chasing them with another eviction can never finish.
    if (this._activeVoices.length >= this._poolSize) {
      return new NoopVoice(bus);
    }

    const audioContext = getAudioContext();
    const output = audioContext.createGain();
    const detune = options.detune ?? this.detune;
    const volume = clamp(options.muted ? 0 : (options.volume ?? (this.muted ? 0 : this.volume)), 0, 1);

    const voice = new AudioGeneratorVoice({
      audioContext,
      output,
      bus,
      system,
      volume,
      frequency: settings.frequency,
      type: settings.type,
      detune,
      envelope: settings.envelope,
      prepare,
    });

    installVoiceEffects(voice, options);
    seedVoiceFromPlayOptions(voice, options);
    seedVoiceSends(voice, options);

    const pooled: PooledGeneratorVoice = { voice, startedAt: audioContext.currentTime };
    voice.onEnd.add((): void => {
      const index = this._activeVoices.indexOf(pooled);

      if (index !== -1) {
        this._activeVoices.splice(index, 1);
      }
    });
    this._activeVoices.push(pooled);

    return voice;
  }

  /** @internal Capture oscillator settings and the borrowed envelope before any deferral. */
  public _snapshotOptions(options: PlayOptions): PlayOptions {
    const captured: GeneratorRequest = {
      ...options,
      volume: options.muted ? 0 : (options.volume ?? (this.muted ? 0 : this.volume)),
      muted: false,
      detune: options.detune ?? this.detune,
      [generatorSettings]: {
        frequency: this.frequency,
        type: this.type,
        envelope: this.envelope,
      },
    };

    return captured;
  }

  /** Implements {@link Playable._profileVoice}. @internal */
  public _profileVoice(system: AudioSystem, options: PlayOptions): VoiceProfile {
    return {
      bus: options.bus ?? system.sound,
      pausable: true,
      duration: null,
      loop: null,
      playbackRate: 1,
      detune: options.detune ?? this.detune,
    };
  }

  /** Stop every currently active voice from this generator. */
  public stopAll(): this {
    const voices = [...this._activeVoices];
    this._activeVoices.length = 0;

    for (const pooled of voices) {
      pooled.voice.stop();
    }

    return this;
  }

  /** Stop all active voices. */
  public destroy(): void {
    this.stopAll();
  }

  private _pruneEndedVoices(): void {
    for (let i = this._activeVoices.length - 1; i >= 0; i--) {
      if (this._activeVoices[i]?.voice.ended === true) {
        this._activeVoices.splice(i, 1);
      }
    }
  }

  /** Select and detach excess voices before stopping any of them. */
  private _evictDownTo(limit: number): void {
    let victims: AudioGeneratorVoice[] | null = null;

    while (this._activeVoices.length > limit) {
      const victimIndex = this._pickEvictionVictim();
      const victim = this._activeVoices[victimIndex];

      if (!victim) {
        break;
      }

      this._activeVoices.splice(victimIndex, 1);

      // Ordinary play evicts at most one voice and needs no snapshot allocation.
      if (victims === null && this._activeVoices.length <= limit) {
        victim.voice.stop();

        return;
      }

      (victims ??= []).push(victim.voice);
    }

    if (victims === null) {
      return;
    }

    // Stopping dispatches user callbacks that can replenish the pool. Only
    // stop the detached victims, including those after a throwing callback.
    let failure: { error: unknown } | null = null;

    for (const voice of victims) {
      try {
        voice.stop();
      } catch (error) {
        failure ??= { error };
      }
    }

    if (failure !== null) {
      throw failure.error;
    }
  }

  /**
   * Index of the voice to stop when the pool is at capacity.
   *
   * Silent voices - paused by their caller or held by a paused or retained
   * scene - are considered only as a last resort - same rule, and same reason,
   * as {@link Sound}: such a voice is not a stale one, it is frozen exactly
   * where it stopped, but its `startedAt` keeps aging against the still-running
   * context clock, so both strategies would otherwise single it out. Evicting
   * it stops it for good, so the held note never comes back.
   */
  private _pickEvictionVictim(): number {
    const unpaused = this._pickVictim(false);

    return unpaused !== -1 ? unpaused : this._pickVictim(true);
  }

  /** Apply the configured strategy over the candidates, optionally including paused voices. */
  private _pickVictim(includePaused: boolean): number {
    if (this._poolStrategy === SoundPoolStrategy.LeastRecentlyUsed) {
      // Oscillators are open-ended, so "closest to end" degenerates to oldest.
      let oldest = -1;
      let oldestTime = Infinity;

      for (let i = 0; i < this._activeVoices.length; i++) {
        const pooled = this._activeVoices[i];

        if (pooled === undefined || (!includePaused && pooled.voice._isHalted)) {
          continue;
        }

        if (pooled.startedAt < oldestTime) {
          oldestTime = pooled.startedAt;
          oldest = i;
        }
      }

      return oldest;
    }

    // FirstInFirstOut and LowestPriority (shared priority) → oldest.
    for (let i = 0; i < this._activeVoices.length; i++) {
      const pooled = this._activeVoices[i];

      if (pooled !== undefined && (includePaused || !pooled.voice._isHalted)) {
        return i;
      }
    }

    return -1;
  }
}
