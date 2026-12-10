import type { EnvelopeOptions } from './Envelope';
import type { Sound } from './Sound';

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
  /** Half-open loop boundaries in seconds relative to the sample or clip. */
  readonly loop?: readonly [number, number];
  /** Let the sample play out after note-off. Incompatible with looping. */
  readonly oneShot?: boolean;
  readonly gain?: number;
  /** Stereo pan in [-1, 1]. Use the note's spatial position for positional playback. */
  readonly pan?: number;
  readonly envelope?: EnvelopeOptions;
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

/** An immutable sample mapping. Overlapping matches play together. */
export class AudioRegion {
  public readonly sound: Sound;
  public readonly keyRange: readonly [number, number];
  public readonly velocityRange: readonly [number, number];
  public readonly rootNote: number;
  public readonly transpose: number;
  public readonly tune: number;
  public readonly fixedPitch: boolean;
  public readonly loop: readonly [number, number] | undefined;
  public readonly oneShot: boolean;
  public readonly gain: number;
  public readonly pan: number;
  public readonly envelope: Readonly<EnvelopeOptions>;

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
    this.oneShot = options.oneShot ?? false;
    this.loop = options.loop === undefined ? undefined : pair(options.loop, 0, Infinity, 'loop');

    if (this.loop && (this.oneShot || this.loop[0] === this.loop[1])) {
      throw new RangeError('An instrument loop must have positive length and cannot be one-shot.');
    }

    this.gain = bounded(options.gain ?? 1, 0, 1, 'gain');
    this.pan = bounded(options.pan ?? 0, -1, 1, 'pan');
    this.envelope = Object.freeze({ ...options.envelope });
  }

  public matches(note: number, velocity: number): boolean {
    return note >= this.keyRange[0] && note <= this.keyRange[1] && velocity >= this.velocityRange[0] && velocity <= this.velocityRange[1];
  }
}
