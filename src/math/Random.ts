import { RandomStateError } from './RandomStateError';

/** An owned, JSON-serializable snapshot of a {@link Random} stream. */
export interface RandomState {
  readonly algorithm: 'xoshiro128**';
  readonly version: 1;
  readonly seed: number;
  readonly words: readonly [number, number, number, number];
  readonly value: number;
}

const isUint32 = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 0xffffffff;

/** 32-bit left rotation. */
const rotl = (value: number, shift: number): number => ((value << shift) | (value >>> (32 - shift))) >>> 0;

/** Reciprocal of 2^32, mapping a 32-bit unsigned integer to the half-open `[0, 1)` interval. */
const normalize = 1 / 2 ** 32;

/**
 * Seedable pseudo-random number generator using the xoshiro128** algorithm.
 *
 * xoshiro128** (Blackman & Vigna, 2018) keeps a compact 128-bit state - four
 * 32-bit words - and produces high-quality 32-bit outputs that clear the full
 * BigCrush / PractRand test batteries. It replaces the previous Mersenne
 * Twister: ~16 bytes of state instead of ~2.5 KB, faster, and entirely 32-bit
 * (no 64-bit arithmetic), which suits JavaScript well.
 *
 * The generator is deterministic: calling `setSeed(s)` followed by the same
 * sequence of `next()` calls always produces the same output. Use `reset()`
 * to replay from the current seed without changing it.
 */
export class Random {
  private readonly _state = new Uint32Array(4);
  private _seed = 0;
  private _value = 0;

  public constructor(seed: number = Date.now()) {
    this.setSeed(seed);
  }

  /** The seed value currently in use. */
  public get seed(): number {
    return this._seed;
  }

  /** The last value produced by {@link next}, normalised to its requested range. */
  public get value(): number {
    return this._value;
  }

  /**
   * Capture an independent stream snapshot, including the seed used by
   * {@link reset} and the last ranged {@link value}. This allocates only when
   * called; later draws do not change a captured snapshot.
   *
   * @throws {RandomStateError} If the seed or last value is nonfinite and
   * therefore cannot round-trip through JSON. Existing drawing semantics are
   * unchanged; use a finite seed and range when persisting a stream.
   */
  public captureState(): RandomState {
    if (!Number.isFinite(this._seed) || !Number.isFinite(this._value)) {
      throw new RandomStateError('Random: a snapshot requires a finite seed and last value.');
    }

    return {
      algorithm: 'xoshiro128**',
      version: 1,
      seed: this._seed,
      words: [this._state[0]!, this._state[1]!, this._state[2]!, this._state[3]!],
      value: this._value,
    };
  }

  /**
   * Restore a snapshot or parsed JSON, validating every field before changing
   * this generator. Input data is copied, never retained. The next draw
   * continues the captured stream; {@link reset} rewinds to its saved seed.
   *
   * @throws {RandomStateError} If the format, version, finite seed/value or four
   * unsigned 32-bit words are invalid. The all-zero generator state is rejected.
   */
  public restoreState(state: unknown): this {
    if (state === null || typeof state !== 'object') {
      throw new RandomStateError('Random: expected a serialized state object.');
    }

    const { algorithm, version, seed, words, value } = state as Partial<RandomState>;

    if (algorithm !== 'xoshiro128**' || version !== 1) {
      throw new RandomStateError('Random: unsupported state algorithm or version.');
    }

    if (typeof seed !== 'number' || !Number.isFinite(seed) || typeof value !== 'number' || !Number.isFinite(value)) {
      throw new RandomStateError('Random: a snapshot requires a finite seed and last value.');
    }

    if (!Array.isArray(words) || words.length !== 4) {
      throw new RandomStateError('Random: a snapshot requires four unsigned 32-bit words.');
    }

    // Read external array entries once. Accessors must not change a checked word
    // between validation and publication, or leave a partially restored stream.
    const [s0, s1, s2, s3] = words;

    if (!isUint32(s0) || !isUint32(s1) || !isUint32(s2) || !isUint32(s3) || (s0 | s1 | s2 | s3) === 0) {
      throw new RandomStateError('Random: state words must be unsigned 32-bit integers and not all zero.');
    }

    this._state[0] = s0;
    this._state[1] = s1;
    this._state[2] = s2;
    this._state[3] = s3;
    this._seed = seed;
    this._value = value;

    return this;
  }

  /**
   * Set a new seed and reset the generator state. Returns `this` for
   * chaining.
   */
  public setSeed(seed: number): this {
    this._seed = seed;
    this.reset();

    return this;
  }

  /**
   * Reinitialise the generator from the current {@link seed} without
   * changing it - equivalent to rewinding to the start of the sequence.
   * Returns `this` for chaining.
   */
  public reset(): this {
    // Expand the 32-bit seed into the 128-bit state with SplitMix32 so even
    // low-entropy seeds (e.g. 0 or 1) yield a well-distributed initial state.
    let z = this._seed | 0;

    for (let i = 0; i < 4; i++) {
      z = (z + 0x9e3779b9) | 0;

      let t = z ^ (z >>> 16);
      t = Math.imul(t, 0x21f0aaad);
      t ^= t >>> 15;
      t = Math.imul(t, 0x735a2d97);
      t ^= t >>> 15;

      this._state[i] = t >>> 0;
    }

    this._value = 0;

    return this;
  }

  /**
   * Advance the generator and return a uniformly-distributed float in the
   * half-open interval `[min, max)`. Defaults to `[0, 1)`.
   */
  public next(min = 0, max = 1): number {
    // _state is a fixed Uint32Array(4); indices 0..3 are always present. Read the
    // four words into locals so the xoshiro128** advance avoids compound writes
    // to a typed-array slot the compiler treats as possibly-undefined.
    const state = this._state;
    let s0 = state[0]!;
    let s1 = state[1]!;
    let s2 = state[2]!;
    let s3 = state[3]!;

    const result = Math.imul(rotl(Math.imul(s1, 5), 7), 9) >>> 0;
    const t = s1 << 9;

    s2 ^= s0;
    s3 ^= s1;
    s1 ^= s2;
    s0 ^= s3;
    s2 ^= t;
    s3 = rotl(s3, 11);

    state[0] = s0;
    state[1] = s1;
    state[2] = s2;
    state[3] = s3;

    this._value = result * normalize * (max - min) + min;

    return this._value;
  }

  public destroy(): void {
    // no-op - pure value class, kept for Destroyable interface conformance
  }
}
