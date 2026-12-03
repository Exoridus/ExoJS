import type { Rectangle } from '#math/Rectangle';
import type { Spritesheet } from '#rendering/sprite/Spritesheet';

import type { AnimationPose } from './AnimationPose';
import { Ease, type EasingFunction } from './Ease';

/** Name of an {@link Ease} function, usable wherever clip data must stay JSON-serializable. */
export type AnimationEasingName = keyof typeof Ease;

/**
 * How a key moves to the next one. `'linear'` (the default) interpolates,
 * `'stepped'` holds the key's value until the next key, and an easing name or
 * function shapes the interpolation. Ignored on discrete tracks, which always
 * hold.
 */
export type AnimationInterpolation = 'linear' | 'stepped' | AnimationEasingName | EasingFunction;

/**
 * One keyframe: `[time, value, interpolation?]`, time in seconds from the start
 * of the clip. The interpolation describes the segment that starts at this key.
 */
export type AnimationKey<V = unknown> = readonly [time: number, value: V, interpolation?: AnimationInterpolation];

/** A named marker on a clip's timeline, dispatched when playback crosses it. Unchecked payloads remain `unknown`. */
export interface AnimationEvent {
  readonly name: string;
  /** Seconds from the start of the clip. */
  readonly time: number;
  readonly data?: unknown;
}

/**
 * Plain, JSON-compatible description of an {@link AnimationClip}.
 *
 * Each entry of `tracks` maps a channel path to its keys. What a path means
 * is decided by the target the clip is bound to: a property path such as
 * `'x'`, `'scale.y'` or `'tint.a'` on an ordinary object or scene node,
 * `'frame'` for a sprite's texture frame, or the target's own channel names
 * (a skeleton's `'bone/rotation'`). A track whose values are all numbers
 * interpolates; any other value type (strings, rectangles, booleans) makes it
 * a discrete track that holds each value until the next key.
 *
 * `E` describes an authored or independently validated event union. It does
 * not validate payloads loaded from JSON.
 */
export interface AnimationClipDefinition<E extends AnimationEvent = AnimationEvent> {
  readonly name?: string;
  /** Seconds. Defaults to the time of the last key or event; must not be shorter than either. */
  readonly duration?: number;
  /** Whether a state playing this clip loops unless the state says otherwise. Defaults to `false`. */
  readonly loop?: boolean;
  readonly tracks?: Readonly<Record<string, readonly AnimationKey[]>>;
  readonly events?: readonly E[];
}

/** Writes one source's contribution into the pose it was bound to. */
export interface AnimationSampler {
  /**
   * Contribute the value of every channel this source drives at `time`
   * (seconds, already wrapped or clamped to the source's duration) with
   * `weight`, through {@link AnimationPose.add} and {@link AnimationPose.set}.
   * Called on the hot path; must not allocate.
   */
  sample(time: number, weight: number): void;
}

/**
 * Anything an {@link AnimationController} state can play: an
 * {@link AnimationClip}, or a procedural source of your own.
 *
 * A source is immutable and shareable; {@link bind} is called once per
 * controller that plays it and returns that controller's sampler, which is
 * where channel indices and other per-instance caches belong.
 * The event type flows into the controller's {@link AnimationController.onEvent}.
 *
 * @example
 * ```ts
 * const sway: AnimationSource = {
 *   duration: Infinity,
 *   loop: true,
 *   events: [],
 *   bind(pose) {
 *     const tail = pose.channel('tail/rotation');
 *     return { sample: (time, weight) => pose.add(tail, Math.sin(time * 3) * 20, weight) };
 *   },
 * };
 * ```
 */
export interface AnimationSource<E extends AnimationEvent = AnimationEvent> {
  /** Seconds; `Infinity` for a source that never ends on its own. */
  readonly duration: number;
  readonly loop: boolean;
  /** Sorted by time. */
  readonly events: readonly E[];
  bind(pose: AnimationPose): AnimationSampler;
}

/** Options for {@link AnimationClip.frames}. */
export interface FrameAnimationOptions<E extends AnimationEvent = AnimationEvent> {
  readonly name?: string;
  /** Frames per second. Defaults to 12; ignored when `durations` is given. */
  readonly fps?: number;
  /** Seconds each frame is held, one per frame. */
  readonly durations?: readonly number[];
  /** Defaults to `true`. */
  readonly loop?: boolean;
  readonly events?: readonly E[];
  /** Channel the frames are written to. Defaults to `'frame'`, a sprite's texture frame. */
  readonly path?: string;
}

const modeLinear = 0;
const modeStepped = 1;
const modeEased = 2;

interface NumericTrack {
  readonly path: string;
  readonly times: Float64Array;
  readonly values: Float64Array;
  readonly modes: Uint8Array;
  readonly eases: ReadonlyArray<EasingFunction | null>;
}

interface DiscreteTrack {
  readonly path: string;
  readonly times: Float64Array;
  readonly values: readonly unknown[];
}

const resolveInterpolation = (
  interpolation: AnimationInterpolation | undefined,
  where: string,
): { mode: number; ease: EasingFunction | null } => {
  if (interpolation === undefined || interpolation === 'linear') {
    return { mode: modeLinear, ease: null };
  }

  if (interpolation === 'stepped') {
    return { mode: modeStepped, ease: null };
  }

  if (typeof interpolation === 'function') {
    return { mode: modeEased, ease: interpolation };
  }

  const ease = (Ease as Record<string, EasingFunction | undefined>)[interpolation];

  if (ease === undefined) {
    throw new Error(`${where} uses unknown interpolation "${String(interpolation)}"; use 'linear', 'stepped', an Ease name or a function.`);
  }

  return { mode: modeEased, ease };
};

/**
 * Index of the last key at or before `time`, or -1 before the first key.
 * Starts from `hint`, the previous answer, so forward playback is O(1).
 */
const findKey = (times: Float64Array, time: number, hint: number): number => {
  const last = times.length - 1;
  let index = Math.min(Math.max(hint, 0), last);

  if (times[index]! > time) {
    while (index >= 0 && times[index]! > time) {
      index--;
    }

    return index;
  }

  while (index < last && times[index + 1]! <= time) {
    index++;
  }

  return index;
};

const isKey = (value: unknown): value is AnimationKey => Array.isArray(value);

/** Validate one track's keys and compile them into a numeric or discrete track. */
const parseTrack = (path: string, input: readonly AnimationKey[], where: string): NumericTrack | DiscreteTrack => {
  // Typed local: `Array.isArray` would widen the tested reference to `any[]`.
  const keys: readonly AnimationKey[] = input;

  if (!Array.isArray(input) || keys.length === 0) {
    throw new Error(`${where} must have at least one key.`);
  }

  const times = new Float64Array(keys.length);
  let numberCount = 0;

  for (let i = 0; i < keys.length; i++) {
    const key: unknown = keys[i];
    const time: unknown = isKey(key) ? key[0] : Number.NaN;

    if (!isKey(key) || typeof time !== 'number' || !Number.isFinite(time) || time < 0) {
      throw new Error(`${where} key ${i} needs a finite, non-negative time.`);
    }

    if (i > 0 && time < times[i - 1]!) {
      throw new Error(`${where} key ${i} at ${time}s comes before the previous key at ${times[i - 1]!}s; keys must be sorted by time.`);
    }

    times[i] = time;

    if (typeof key[1] === 'number') {
      if (!Number.isFinite(key[1])) {
        throw new Error(`${where} key ${i} has a non-finite value.`);
      }

      numberCount++;
    }
  }

  if (numberCount === 0) {
    return { path, times, values: keys.map(key => key[1]) };
  }

  if (numberCount !== keys.length) {
    throw new Error(`${where} mixes numeric and non-numeric values; a track is either interpolated or discrete.`);
  }

  const modes = new Uint8Array(keys.length);
  const eases: Array<EasingFunction | null> = [];

  for (let i = 0; i < keys.length; i++) {
    const { mode, ease } = resolveInterpolation(keys[i]![2], `${where} key ${i}`);

    modes[i] = mode;
    eases.push(ease);
  }

  return { path, times, values: Float64Array.from(keys, key => key[1] as number), modes, eases };
};

class ClipSampler implements AnimationSampler {
  private readonly _numericChannels: Int32Array;
  private readonly _discreteChannels: Int32Array;
  private readonly _numericHints: Int32Array;
  private readonly _discreteHints: Int32Array;
  /** Numeric tracks bound to discrete channels (a draw order, an index) hold each key instead of interpolating. */
  private readonly _stepped: Uint8Array;

  public constructor(
    private readonly _pose: AnimationPose,
    private readonly _numeric: readonly NumericTrack[],
    private readonly _discrete: readonly DiscreteTrack[],
  ) {
    this._numericChannels = Int32Array.from(_numeric, track => _pose.channel(track.path));
    this._discreteChannels = Int32Array.from(_discrete, track => _pose.channel(track.path));
    this._numericHints = new Int32Array(_numeric.length);
    this._discreteHints = new Int32Array(_discrete.length);

    this._stepped = Uint8Array.from(this._numericChannels, channel => (_pose.kind(channel) === 'discrete' ? 1 : 0));
  }

  public sample(time: number, weight: number): void {
    const pose = this._pose;

    for (let i = 0; i < this._numeric.length; i++) {
      const track = this._numeric[i]!;
      const times = track.times;
      const index = findKey(times, time, this._numericHints[i]!);
      let value: number;

      if (index < 0) {
        value = track.values[0]!;
        this._numericHints[i] = 0;
      } else if (this._stepped[i] === 1) {
        this._numericHints[i] = index;
        pose.set(this._numericChannels[i]!, track.values[index]!);
        continue;
      } else {
        this._numericHints[i] = index;
        value = track.values[index]!;

        const mode = track.modes[index]!;

        if (index < times.length - 1 && mode !== modeStepped) {
          const start = times[index]!;
          let t = (time - start) / (times[index + 1]! - start);

          if (mode === modeEased) {
            t = track.eases[index]!(t);
          }

          value += (track.values[index + 1]! - value) * t;
        }
      }

      if (this._stepped[i] === 1) {
        pose.set(this._numericChannels[i]!, value);
      } else {
        pose.add(this._numericChannels[i]!, value, weight);
      }
    }

    for (let i = 0; i < this._discrete.length; i++) {
      const track = this._discrete[i]!;
      const index = findKey(track.times, time, this._discreteHints[i]!);

      this._discreteHints[i] = index < 0 ? 0 : index;
      pose.set(this._discreteChannels[i]!, track.values[index < 0 ? 0 : index]);
    }
  }
}

/**
 * Immutable, reusable keyframe animation: numeric and discrete tracks plus
 * timeline events. One clip can be played by any number of controllers at
 * once; each binds it to its own target.
 *
 * Numeric tracks interpolate between keys (see {@link AnimationInterpolation})
 * and hold their first and last value outside the keyed range. Rotation values
 * are interpolated as authored, so a key at 0 and one at 720 spin twice;
 * blending between clips takes the shortest path instead. Discrete tracks
 * (sprite frames, attachment names, visibility) never interpolate.
 *
 * A channel the clip does not key is left to other clips, layers and the
 * target's rest value.
 *
 * @example
 * ```ts
 * const bob = new AnimationClip({
 *   loop: true,
 *   tracks: {
 *     y: [[0, 0], [0.5, -8, 'sineInOut'], [1, 0]],
 *     'scale.x': [[0, 1], [0.5, 1.05], [1, 1]],
 *   },
 *   events: [{ time: 0.5, name: 'peak' }],
 * });
 * ```
 */
export class AnimationClip<const E extends AnimationEvent = AnimationEvent> implements AnimationSource<E> {
  public readonly name: string;
  public readonly duration: number;
  public readonly loop: boolean;
  public readonly events: readonly E[];
  /** Channel paths keyed by this clip, numeric tracks first. */
  public readonly paths: readonly string[];

  private readonly _numeric: readonly NumericTrack[];
  private readonly _discrete: readonly DiscreteTrack[];

  /** @throws When keys are unsorted or non-finite, a track mixes numbers with other values, or an interpolation is unknown. */
  public constructor(definition: AnimationClipDefinition<E>) {
    const name = definition.name ?? '';
    const label = name ? `AnimationClip "${name}"` : 'AnimationClip';
    const numeric: NumericTrack[] = [];
    const discrete: DiscreteTrack[] = [];
    let end = 0;

    for (const [path, keys] of Object.entries(definition.tracks ?? {})) {
      const track = parseTrack(path, keys, `${label} track "${path}"`);

      end = Math.max(end, track.times[track.times.length - 1]!);

      if ('modes' in track) {
        numeric.push(track);
      } else {
        discrete.push(track);
      }
    }

    const events = [...(definition.events ?? [])].sort((a, b) => a.time - b.time);

    for (const event of events) {
      if (typeof event.name !== 'string' || !Number.isFinite(event.time) || event.time < 0) {
        throw new Error(`${label} has an event without a name or with an invalid time (${JSON.stringify(event)}).`);
      }

      end = Math.max(end, event.time);
    }

    const duration = definition.duration ?? end;

    if (!Number.isFinite(duration) || duration < end) {
      throw new Error(`${label} duration ${duration}s must be finite and cover its last key or event at ${end}s.`);
    }

    this.name = name;
    this.duration = duration;
    this.loop = definition.loop ?? false;
    this.events = Object.freeze(events.map(event => Object.freeze({ ...event })));
    this._numeric = numeric;
    this._discrete = discrete;
    this.paths = Object.freeze([...numeric.map(track => track.path), ...discrete.map(track => track.path)]);
  }

  /**
   * A frame-by-frame clip for a sprite: one discrete `'frame'` key per
   * rectangle. Frames are copied, so the caller may reuse the originals.
   */
  public static frames<const E extends AnimationEvent = AnimationEvent>(
    frames: readonly Rectangle[],
    options: FrameAnimationOptions<E> = {},
  ): AnimationClip<E> {
    const label = options.name === undefined ? 'AnimationClip.frames()' : `AnimationClip.frames("${options.name}")`;

    if (frames.length === 0) {
      throw new Error(`${label} needs at least one frame.`);
    }

    const fps = options.fps ?? 12;
    const durations = options.durations;

    if (durations !== undefined && durations.length !== frames.length) {
      throw new Error(`${label} has ${durations.length} durations for ${frames.length} frames.`);
    }

    if (durations === undefined && (!Number.isFinite(fps) || fps <= 0)) {
      throw new Error(`${label} has an invalid fps value (${fps}).`);
    }

    const keys: Array<AnimationKey<Rectangle>> = [];
    let time = 0;

    for (let i = 0; i < frames.length; i++) {
      const hold = durations?.[i] ?? 1 / fps;

      if (!Number.isFinite(hold) || hold <= 0) {
        throw new Error(`${label} frame ${i} has an invalid duration (${hold}).`);
      }

      keys.push([time, frames[i]!.clone()]);
      time += hold;
    }

    return new AnimationClip({
      ...(options.name !== undefined ? { name: options.name } : {}),
      ...(options.events !== undefined ? { events: options.events } : {}),
      duration: time,
      loop: options.loop ?? true,
      tracks: { [options.path ?? 'frame']: keys },
    });
  }

  /** {@link frames} for one of a {@link Spritesheet}'s named animations. */
  public static fromSpritesheet<const E extends AnimationEvent = AnimationEvent>(
    spritesheet: Spritesheet,
    animation: string,
    options: FrameAnimationOptions<E> = {},
  ): AnimationClip<E> {
    const names = spritesheet.animations.get(animation);

    if (names === undefined) {
      throw new Error(`Spritesheet has no animation named "${animation}".`);
    }

    return AnimationClip.frames(
      names.map(frame => spritesheet.getFrame(frame)),
      { name: animation, ...options },
    );
  }

  public bind(pose: AnimationPose): AnimationSampler {
    return new ClipSampler(pose, this._numeric, this._discrete);
  }
}
