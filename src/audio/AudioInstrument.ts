import { seconds } from '#core/units';

import type { AudioBus } from './AudioBus';
import { getAudioContext, isAudioContextReady } from './audioContext';
import type { AudioEffect } from './AudioEffect';
import { AudioRegion, type AudioRegionOptions } from './AudioRegion';
import type { AudioSystem } from './AudioSystem';
import type { BaseVoice } from './BaseVoice';
import { Envelope } from './Envelope';
import { validateInstrumentExpression } from './instrumentExpression';
import { NoopVoice } from './NoopVoice';
import type { Pausable, PlayOptions, Preparable, Voice, VoiceProfile } from './Playable';
import { installVoiceEffects, snapshotPlayOptions } from './playbackEffects';
import type { PlaybackPreparationOptions } from './PreparedPlayback';
import { type InstrumentLayer, SampleInstrumentVoice } from './SampleInstrumentVoice';
import { Sound, type SoundPlayOptions } from './Sound';
import { seedVoiceFromPlayOptions, seedVoiceSends } from './spatialOptions';

/** Supplies pitch bend, expression and stereo pan for an instrument performance. */
export interface InstrumentExpression {
  /** Musical pitch bend in semitones, independent of spatial velocity. Range [-48, 48]. */
  readonly pitchBend?: number;
  /** Multiplicative expression gain in [0, 1], independent of the voice volume. */
  readonly expression?: number;
  /** Stereo pan applied after sample-layer mixing. Range [-1, 1]. */
  readonly pan?: number;
}

export interface InstrumentPlayOptions extends PlayOptions, InstrumentExpression, Pick<SoundPlayOptions, 'startAt' | 'late'> {
  /** MIDI key in [0, 127]. Defaults to middle C (60). */
  readonly note?: number;
  /** Normalized attack velocity in [0, 1]. Zero returns a silent, ended voice. Default 1. */
  readonly noteVelocity?: number;
  /** Whether another key is held by this performer. Selects first/legato mappings. */
  readonly legato?: boolean;
  /** Explicit nonnegative occurrence index makes variation independent of other players. */
  readonly variationIndex?: number;
  /** Unsigned 32-bit seed overriding the instrument's variation seed. */
  readonly variationSeed?: number;
}

/** A single played note, potentially comprising several sample layers. */
export interface InstrumentVoice extends Voice, Pausable {
  readonly note: number;
  readonly noteVelocity: number;
  readonly pitchBend: number;
  readonly expression: number;
  readonly pan: number;
  /** Native parameter changes at an audio-clock deadline. A later write replaces that parameter's future changes. */
  setExpression(expression: InstrumentExpression, at?: number, transition?: number): void;
  /** Release at an audio-clock deadline; a still-future gate can be retimed. One-shot layers play out. */
  noteOff(at?: number): void;
}

/** Selects sample regions and limits simultaneous voices. A seed makes randomized region selection repeatable. */
export interface AudioInstrumentOptions {
  readonly regions: ReadonlyArray<AudioRegion | AudioRegionOptions | Sound>;
  /** Active and scheduled notes per AudioSystem. The oldest is stopped when full. Default 32. */
  readonly maxVoices?: number;
  /** How velocity scales amplitude after region selection. Default 'linear'. */
  readonly velocityGain?: 'linear' | 'squared' | 'fixed';
  readonly effects?: readonly AudioEffect[];
  /** Named variation groups select by cycle, seeded random, or a seeded repeating shuffle without adjacent repeats. */
  readonly selection?: 'round-robin' | 'random' | 'shuffle';
  readonly seed?: number;
}

class SilentInstrumentVoice extends NoopVoice implements InstrumentVoice {
  public readonly paused = false;
  public readonly pitchBend = 0;
  public readonly expression = 1;
  public readonly pan = 0;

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

  public setExpression(): void {
    // A skipped note has no native parameters to automate.
  }
}

const randomUint = (seed: number): number => {
  let value = seed | 0;
  value = Math.imul(value ^ (value >>> 16), 0x21f0aaad);
  value = Math.imul(value ^ (value >>> 15), 0x735a2d97);

  return (value ^ (value >>> 15)) >>> 0;
};

const groupSeed = (name: string, seed: number): number => {
  let value = seed;

  for (let index = 0; index < name.length; index++) {
    value = Math.imul(value ^ name.charCodeAt(index), 16777619);
  }

  return randomUint(value);
};

/**
 * A polyphonic mapping over borrowed Sound payloads. Sample clips and buffers
 * are shared. The instrument owns its played notes, while the caller owns the
 * Sounds and reusable effect defaults.
 */
export class AudioInstrument implements Preparable<InstrumentPlayOptions, BaseVoice & InstrumentVoice> {
  public readonly regions: readonly AudioRegion[];
  public readonly maxVoices: number;
  public readonly velocityGain: NonNullable<AudioInstrumentOptions['velocityGain']>;
  public readonly effects: readonly AudioEffect[];
  public readonly selection: NonNullable<AudioInstrumentOptions['selection']>;
  public readonly seed: number;
  private readonly _active = new Map<
    AudioSystem,
    { readonly owned: Set<SampleInstrumentVoice>; readonly started: Set<SampleInstrumentVoice> }
  >();
  private readonly _occurrences = new WeakMap<AudioSystem, Float64Array>();
  private readonly _lifetime = new AbortController();
  private _chokeOrder = 0;
  private _destroyed = false;

  public constructor(source: AudioInstrumentOptions | Sound | AudioRegion) {
    const options: AudioInstrumentOptions = source instanceof Sound || source instanceof AudioRegion ? { regions: [source] } : source;
    this.regions = Object.freeze(
      options.regions.map(region =>
        region instanceof AudioRegion ? region : new AudioRegion(region instanceof Sound ? { sound: region } : region),
      ),
    );
    this.effects = Object.freeze([...(options.effects ?? [])]);
    this.maxVoices = options.maxVoices ?? 32;
    this.velocityGain = options.velocityGain ?? 'linear';
    this.selection = options.selection ?? 'round-robin';
    this.seed = options.seed ?? 0;

    if (!Number.isSafeInteger(this.maxVoices) || this.maxVoices < 1) {
      throw new RangeError('Instrument maxVoices must be a positive safe integer.');
    }

    if (!['linear', 'squared', 'fixed'].includes(this.velocityGain)) {
      throw new RangeError('Invalid instrument velocity gain curve.');
    }

    if (
      !['round-robin', 'random', 'shuffle'].includes(this.selection) ||
      !Number.isInteger(this.seed) ||
      this.seed < 0 ||
      this.seed > 0xffffffff
    ) {
      throw new RangeError('Instrument selection requires a valid mode and an unsigned 32-bit seed.');
    }

    if (this.regions.length === 0 || this.regions.length > 4096) {
      throw new RangeError('An instrument requires between 1 and 4096 regions.');
    }
  }

  public get destroyed(): boolean {
    return this._destroyed;
  }

  /** @internal Create independent playback ownership over retained sample mappings. */
  public _withRegions(regions: readonly AudioRegion[]): AudioInstrument {
    this._assertLive();

    return new AudioInstrument({
      regions,
      maxVoices: this.maxVoices,
      velocityGain: this.velocityGain,
      effects: this.effects,
      selection: this.selection,
      seed: this.seed,
    });
  }

  /** Wait for all distinct borrowed samples to be playable; cancellation never unloads them. */
  public async prepare(options: PlaybackPreparationOptions = {}): Promise<this> {
    const { signal } = options;
    this._assertLive();
    signal?.throwIfAborted();

    const pending = Promise.all([...new Set(this.regions.map(region => region.sound))].map(sound => sound.loaded));

    const signals = signal ? [signal, this._lifetime.signal] : [this._lifetime.signal];
    let abort!: () => void;
    const cancellation = new Promise<never>((_, reject) => {
      abort = (): void => {
        const reason: unknown = signals.find(candidate => candidate.aborted)?.reason;
        reject(reason instanceof Error ? reason : new DOMException('Instrument preparation was cancelled.', 'AbortError'));
      };
    });

    for (const candidate of signals) {
      candidate.addEventListener('abort', abort, { once: true });
    }

    try {
      await Promise.race([pending, cancellation]);
    } finally {
      for (const candidate of signals) {
        candidate.removeEventListener('abort', abort);
      }
    }

    signal?.throwIfAborted();
    this._assertLive();

    for (const region of this.regions) {
      const sample = region.sound._instrumentSample();

      if (
        !sample ||
        region.start >= sample.end - sample.base ||
        (region.end !== undefined && region.end > sample.end - sample.base) ||
        (region.loop && region.loop[1] > sample.end - sample.base)
      ) {
        throw new Error('An instrument region has no playable sample or has a loop outside its sample.');
      }
    }

    return this;
  }

  /** Implements Playable. Start notes through AudioSystem.play. */
  public createVoice(system: AudioSystem, options: InstrumentPlayOptions): InstrumentVoice {
    return this._createVoice(system, options, false);
  }

  /** Build a new held voice for {@link AudioSystem.prepare} without invoking ordinary playback. */
  public createPreparedVoice(system: AudioSystem, options: InstrumentPlayOptions): BaseVoice & InstrumentVoice {
    const voice = this._createVoice(system, options, true);

    if (!(voice instanceof SampleInstrumentVoice) || voice.ended) {
      throw new Error('The source could not create a prepared voice. Load it and check its playback window and pool first.');
    }

    return voice;
  }

  private _createVoice(system: AudioSystem, options: InstrumentPlayOptions, prepare: boolean): InstrumentVoice {
    this._assertLive();
    options = snapshotPlayOptions(this, options);
    const note = options.note ?? 60;
    const velocity = options.noteVelocity ?? 1;
    const bus = options.bus ?? system.sound;
    const silence = (): InstrumentVoice => new SilentInstrumentVoice(bus, note, velocity);
    const { startAt, late } = options;
    this._validatePlay(note, velocity, startAt);
    validateInstrumentExpression(options);

    if (velocity === 0 || bus.destroyed) {
      return silence();
    }

    if (!isAudioContextReady()) {
      system._warnPlaybackWhileLocked('instrument');

      return silence();
    }

    const context = getAudioContext();

    if (late === 'skip' && startAt !== undefined && startAt < context.currentTime && !prepare) {
      return silence();
    }

    const { index, seed } = this._selectionFor(system, note, options);

    if (options.variationIndex === undefined) {
      this._occurrences.get(system)![note] = index >= Number.MAX_SAFE_INTEGER ? 0 : index + 1;
    }

    const layers = this._mapLayers(note, velocity, options, index, seed);

    if (!layers?.length) {
      return silence();
    }

    return this._start(system, bus, context, note, velocity, options, layers, prepare) ?? silence();
  }

  private _selectionFor(system: AudioSystem, note: number, options: InstrumentPlayOptions): { index: number; seed: number } {
    let occurrences = this._occurrences.get(system);

    if (!occurrences) {
      occurrences = new Float64Array(128);
      this._occurrences.set(system, occurrences);
    }

    const index = options.variationIndex ?? occurrences[note]!;
    const seed = options.variationSeed ?? this.seed;

    if (!Number.isSafeInteger(index) || index < 0 || !Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) {
      throw new RangeError('Instrument variation requires a nonnegative safe occurrence index and an unsigned 32-bit seed.');
    }

    return { index, seed };
  }

  private _validatePlay(note: number, velocity: number, startAt: number | undefined): void {
    if (!Number.isInteger(note) || note < 0 || note > 127 || !Number.isFinite(velocity) || velocity < 0 || velocity > 1) {
      throw new RangeError('An instrument note needs a MIDI key [0, 127] and normalized velocity [0, 1].');
    }

    if (startAt !== undefined && (!Number.isFinite(startAt) || startAt < 0)) {
      throw new RangeError('Instrument startAt must be finite, nonnegative AudioContext seconds.');
    }
  }

  private _mapLayers(
    note: number,
    velocity: number,
    options: InstrumentPlayOptions,
    index: number,
    seed: number,
  ): InstrumentLayer[] | undefined {
    const volume = this.velocityGain === 'fixed' ? 1 : velocity ** (this.velocityGain === 'squared' ? 2 : 1);
    const layers: InstrumentLayer[] = [];
    const random = randomUint(seed ^ randomUint(index)) / 0x100000000;
    const groups = new Map<string, AudioRegion[]>();
    const selected: AudioRegion[] = [];

    for (const region of this.regions) {
      if (!this._matchesSelection(region, note, velocity, options.legato === true, index, random)) {
        continue;
      }

      if (region.variation === undefined) {
        selected.push(region);
      } else {
        const key = `${region.trigger === 'release' ? 'release' : 'attack'}:${region.variation}`;
        const group = groups.get(key);

        if (group) {
          group.push(region);
        } else {
          groups.set(key, [region]);
        }
      }
    }

    for (const [name, group] of groups) {
      const count = group.length;
      const selectedSeed = groupSeed(name, seed ^ note);
      let choice = index % count;

      if (this.selection === 'random') {
        choice = randomUint(selectedSeed ^ randomUint(index)) % count;
      } else if (this.selection === 'shuffle') {
        for (let cursor = count - 1; cursor > 0; cursor--) {
          const other = randomUint(selectedSeed ^ cursor) % (cursor + 1);
          [group[cursor], group[other]] = [group[other]!, group[cursor]!];
        }
      }

      selected.push(group[choice]!);
    }

    for (const region of selected) {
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

  private _matchesSelection(region: AudioRegion, note: number, velocity: number, legato: boolean, index: number, random: number): boolean {
    return (
      region.matches(note, velocity) &&
      !(region.trigger === 'first' && legato) &&
      (region.trigger !== 'legato' || legato) &&
      (!region.sequence || index % region.sequence[1] === region.sequence[0] - 1) &&
      !(region.randomRange && (random < region.randomRange[0] || random >= region.randomRange[1]))
    );
  }

  private _layer(
    region: AudioRegion,
    sample: NonNullable<ReturnType<Sound['_instrumentSample']>>,
    note: number,
    volume: number,
    options: InstrumentPlayOptions,
  ): InstrumentLayer | undefined {
    const offset = sample.base + region.start + Math.max(0, region.trigger === 'release' ? 0 : (options.time ?? 0));
    const end = region.end === undefined ? sample.end : sample.base + region.end;
    const relativePitch = region.fixedPitch ? 0 : note - region.rootNote;
    const rate =
      (options.playbackRate ?? 1) * 2 ** (((relativePitch + region.transpose) * 100 + region.tune + (options.detune ?? 0)) / 1200);

    if (!Number.isFinite(rate) || rate <= 0 || !Number.isFinite(offset)) {
      throw new RangeError('Instrument playback requires a finite positive rate and finite sample offset.');
    }

    if (end > sample.end || region.start >= sample.end - sample.base) {
      throw new RangeError('Instrument sample window lies outside its borrowed Sound.');
    }

    if (offset >= end) {
      return undefined;
    }

    let loop: readonly [number, number] | undefined;

    if (!region.oneShot && (options.loop ?? region.loop !== undefined)) {
      const [loopStart, loopEnd] = region.loop ?? [region.start, end - sample.base];
      loop = [sample.base + loopStart, sample.base + loopEnd];

      if (loop[1] > end) {
        throw new RangeError('Instrument loop lies outside its sample.');
      }
    }

    return {
      buffer: sample.buffer,
      offset,
      end,
      loop,
      oneShot: region.oneShot,
      rate,
      gain: region.gain * volume,
      pan: region.pan,
      envelope: new Envelope({ attack: seconds(0.005), decay: seconds(0), sustainLevel: 1, release: seconds(0.04), ...region.envelope }),
      trigger: region.trigger === 'release' ? 'release' : 'attack',
      group: region.group,
      offBy: region.offBy,
      offMode: region.offMode,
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
    prepare: boolean,
  ): InstrumentVoice | undefined {
    const { startAt, late } = options;
    const state = this._active.get(system) ?? { owned: new Set<SampleInstrumentVoice>(), started: new Set<SampleInstrumentVoice>() };
    const active = state.owned;
    this._active.set(system, state);
    let voice: SampleInstrumentVoice | undefined;
    const usesChokes = layers.some(layer => (layer.group ?? 0) > 0 || (layer.offBy ?? 0) > 0);

    const activate = (): boolean => {
      if (state.started.size >= this.maxVoices) {
        state.started.values().next().value?.stop();
      }

      if (!voice || voice.ended || this.destroyed || voice.bus.destroyed || state.started.size >= this.maxVoices) {
        return false;
      }

      state.started.add(voice);

      return true;
    };

    const chokeChanged = (): void => {
      if (!voice) {
        return;
      }

      for (const other of [...active]) {
        if (other !== voice) {
          other._syncChoke(voice);
          voice._syncChoke(other);
        }
      }
    };

    const finished = (): void => {
      if (voice) {
        active.delete(voice);
        state.started.delete(voice);

        if (usesChokes) {
          chokeChanged();
        }
      }

      if (active.size === 0 && this._active.get(system) === state) {
        this._active.delete(system);
      }
    };

    try {
      voice = new SampleInstrumentVoice({
        audioContext: context,
        output: context.createGain(),
        system,
        bus,
        prepare,
        volume: options.muted ? 0 : (options.volume ?? 1),
        note,
        noteVelocity: velocity,
        layers,
        startAt,
        late,
        finished,
        activate,
        pitchBend: options.pitchBend,
        expression: options.expression,
        pan: options.pan,
        chokeOrder: this._chokeOrder++,
        ...(usesChokes ? { chokeChanged } : {}),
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
    this._lifetime.abort(new Error('The instrument was destroyed during preparation.'));
    const errors: unknown[] = [];

    for (const voices of this._active.values()) {
      for (const voice of voices.owned) {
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
