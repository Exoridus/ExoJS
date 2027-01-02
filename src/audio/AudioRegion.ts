import type { EnvelopeOptions } from './Envelope';
import type { Sound } from './Sound';

/** Maps a sample to a range of keys and velocities. Use rootNote for the original pitch or fixedPitch to play the same pitch across keys. */
export interface AudioRegionOptions {
  /** Borrowed decoded sample or Sound clip. */
  readonly sound: Sound;
  /** Inclusive MIDI key boundaries. Defaults to the full MIDI range. */
  readonly keyRange?: readonly [number, number];
  /** Inclusive normalized velocity boundaries. Defaults to [0, 1]. */
  readonly velocityRange?: readonly [number, number];
  /** MIDI key that plays the sample at its original pitch. Default 60. */
  readonly rootNote?: number;
  /** Semitone offset independent of the selected key. */
  readonly transpose?: number;
  /** Fine pitch offset in cents. */
  readonly tune?: number;
  /** Ignore key relative to rootNote, retaining transpose and tuning. */
  readonly fixedPitch?: boolean;
  /** Half-open playback window, in seconds relative to the borrowed Sound. */
  readonly start?: number;
  readonly end?: number;
  /** Half-open loop boundaries in seconds relative to the sample or clip. */
  readonly loop?: readonly [number, number];
  /** Let the sample play out after note-off. Incompatible with looping. */
  readonly oneShot?: boolean;
  readonly gain?: number;
  /** Stereo pan in [-1, 1]. Use the note's spatial position for positional playback. */
  readonly pan?: number;
  readonly envelope?: EnvelopeOptions;
  /** Alternatives with the same name select one matching region; other groups still layer. */
  readonly variation?: string;
  /** One-based round-robin position and cycle length. Useful for imported mappings. */
  readonly sequence?: readonly [number, number];
  /** Half-open interval of the note's deterministic random value in [0, 1). */
  readonly randomRange?: readonly [number, number];
  /** 'first' and 'legato' depend on the caller's explicit legato state. Default 'attack'. */
  readonly trigger?: 'attack' | 'release' | 'first' | 'legato';
  /** Starting this attack region chokes older layers whose offBy equals this nonzero group. */
  readonly group?: number;
  readonly offBy?: number;
  /** A choke uses a 5 ms fade by default, or the region's release envelope. */
  readonly offMode?: 'fast' | 'normal';
}

const pair = (values: readonly [number, number], min: number, max: number, name: string): readonly [number, number] => {
  const [low, high] = values;

  if (!Number.isFinite(low) || !Number.isFinite(high) || low < min || high > max || low > high) {
    throw new RangeError(`Invalid instrument ${name}.`);
  }

  return Object.freeze([low, high]);
};

const bounded = (value: number, min: number, max: number, name: string): number => {
  if (!Number.isFinite(value) || value < min || value > max) {
    throw new RangeError(`Invalid instrument ${name}.`);
  }

  return value;
};

const playback = (options: AudioRegionOptions): Pick<AudioRegion, 'start' | 'end' | 'trigger' | 'oneShot' | 'loop'> => {
  const start = bounded(options.start ?? 0, 0, Infinity, 'sample start');
  const end = options.end === undefined ? undefined : bounded(options.end, start, Infinity, 'sample end');
  const trigger = options.trigger ?? 'attack';
  const oneShot = trigger === 'release' || (options.oneShot ?? false);
  const loop = options.loop === undefined ? undefined : pair(options.loop, 0, Infinity, 'loop');

  if (loop && (oneShot || loop[0] === loop[1] || loop[0] < start || loop[1] > (end ?? Infinity))) {
    throw new RangeError('An instrument loop must have positive length, lie inside the sample window and cannot be one-shot.');
  }

  if (end === start) {
    throw new RangeError('An instrument sample window must have positive length.');
  }

  if (!['attack', 'release', 'first', 'legato'].includes(trigger)) {
    throw new RangeError('Invalid instrument region trigger.');
  }

  return { start, end, trigger, oneShot, loop };
};

const selection = (options: AudioRegionOptions): Pick<AudioRegion, 'variation' | 'sequence' | 'randomRange'> => {
  const variation = options.variation;

  if (variation !== undefined && (variation.trim().length === 0 || variation.length > 128)) {
    throw new RangeError('Instrument variation groups require a nonempty name of at most 128 characters.');
  }

  const sequence = options.sequence === undefined ? undefined : pair(options.sequence, 1, 128, 'sequence');

  if (sequence && !sequence.every(Number.isInteger)) {
    throw new RangeError('Instrument sequence positions and lengths must be integers.');
  }

  const randomRange = options.randomRange === undefined ? undefined : pair(options.randomRange, 0, 1, 'random range');

  if (randomRange && randomRange[0] === randomRange[1]) {
    throw new RangeError('Instrument random ranges must have positive length.');
  }

  return { variation, sequence, randomRange };
};

const choke = (options: AudioRegionOptions): Pick<AudioRegion, 'group' | 'offBy' | 'offMode'> => {
  const group = bounded(options.group ?? 0, 0, 2147483647, 'group');
  const offBy = bounded(options.offBy ?? 0, 0, 2147483647, 'offBy');
  const offMode = options.offMode ?? 'fast';

  if (!Number.isInteger(group) || !Number.isInteger(offBy) || !['fast', 'normal'].includes(offMode)) {
    throw new RangeError('Instrument choke groups require integer identities and a valid offMode.');
  }

  return { group, offBy, offMode };
};

/** An immutable sample mapping. Overlapping matches play together. */
export class AudioRegion {
  public readonly sound: Sound;
  public readonly keyRange: readonly [number, number];
  public readonly velocityRange: readonly [number, number];
  public readonly rootNote: number;
  public readonly transpose: number;
  public readonly tune: number;
  public readonly fixedPitch: boolean;
  public readonly start: number;
  public readonly end: number | undefined;
  public readonly loop: readonly [number, number] | undefined;
  public readonly oneShot: boolean;
  public readonly gain: number;
  public readonly pan: number;
  public readonly envelope: Readonly<EnvelopeOptions>;
  public readonly variation: string | undefined;
  public readonly sequence: readonly [number, number] | undefined;
  public readonly randomRange: readonly [number, number] | undefined;
  public readonly trigger: NonNullable<AudioRegionOptions['trigger']>;
  public readonly group: number;
  public readonly offBy: number;
  public readonly offMode: NonNullable<AudioRegionOptions['offMode']>;

  public constructor(options: AudioRegionOptions) {
    this.sound = options.sound;
    this.keyRange = pair(options.keyRange ?? [0, 127], 0, 127, 'key range');
    this.velocityRange = pair(options.velocityRange ?? [0, 1], 0, 1, 'velocity range');
    this.rootNote = bounded(options.rootNote ?? 60, 0, 127, 'root note');

    if (!this.keyRange.every(Number.isInteger) || !Number.isInteger(this.rootNote)) {
      throw new RangeError('Instrument keys must be integers.');
    }

    this.transpose = bounded(options.transpose ?? 0, -127, 127, 'transposition');
    this.tune = bounded(options.tune ?? 0, -1200, 1200, 'tuning');
    this.fixedPitch = options.fixedPitch ?? false;
    const window = playback(options);
    this.start = window.start;
    this.end = window.end;
    this.trigger = window.trigger;
    this.oneShot = window.oneShot;
    this.loop = window.loop;

    this.gain = bounded(options.gain ?? 1, 0, 1, 'gain');
    this.pan = bounded(options.pan ?? 0, -1, 1, 'pan');
    this.envelope = Object.freeze({ ...options.envelope });
    const variants = selection(options);
    this.variation = variants.variation;
    this.sequence = variants.sequence;
    this.randomRange = variants.randomRange;
    const groups = choke(options);
    this.group = groups.group;
    this.offBy = groups.offBy;
    this.offMode = groups.offMode;

    if (this.trigger === 'release' && this.group !== 0) {
      throw new RangeError('Release regions cannot originate choke groups.');
    }

    Object.freeze(this);
  }

  public matches(note: number, velocity: number): boolean {
    return note >= this.keyRange[0] && note <= this.keyRange[1] && velocity >= this.velocityRange[0] && velocity <= this.velocityRange[1];
  }

  /** @internal Rebind a mapping to a retained sample descriptor without copying its PCM. */
  public _withSound(sound: Sound): AudioRegion {
    return new AudioRegion({
      sound,
      keyRange: this.keyRange,
      velocityRange: this.velocityRange,
      rootNote: this.rootNote,
      transpose: this.transpose,
      tune: this.tune,
      fixedPitch: this.fixedPitch,
      start: this.start,
      ...(this.end === undefined ? {} : { end: this.end }),
      ...(this.loop === undefined ? {} : { loop: this.loop }),
      oneShot: this.oneShot,
      gain: this.gain,
      pan: this.pan,
      envelope: this.envelope,
      ...(this.variation === undefined ? {} : { variation: this.variation }),
      ...(this.sequence === undefined ? {} : { sequence: this.sequence }),
      ...(this.randomRange === undefined ? {} : { randomRange: this.randomRange }),
      trigger: this.trigger,
      group: this.group,
      offBy: this.offBy,
      offMode: this.offMode,
    });
  }
}
