/**
 * How a channel combines contributions. `'number'` blends linearly,
 * `'angle'` (degrees) blends along the shortest arc, and `'discrete'` never
 * blends: the most recently started contribution wins.
 */
export type AnimationChannelKind = 'number' | 'angle' | 'discrete';

/** A numeric animatable value of a target. */
export interface NumericAnimationChannel {
  readonly kind: 'number' | 'angle';
  /** Value the channel returns to wherever no active animation drives it. */
  readonly rest: number;
  write(value: number): void;
  /**
   * A typed array the value can be stored into directly, at {@link offset},
   * instead of calling {@link write}: the cheap path for targets that keep
   * their state in typed arrays. `write` must have the same effect.
   */
  readonly buffer?: Float64Array;
  readonly offset?: number;
}

/** A non-interpolated animatable value of a target, such as a frame or an attachment name. */
export interface DiscreteAnimationChannel {
  readonly kind: 'discrete';
  readonly rest: unknown;
  write(value: unknown): void;
}

/** Binds one animated property to either interpolated numbers or discrete values. */
export type AnimationChannel = NumericAnimationChannel | DiscreteAnimationChannel;

/**
 * A target that exposes named channels of its own instead of, or in addition
 * to, plain property paths - a skeleton exposing `'bone/rotation'`, say.
 */
export interface AnimationTarget {
  /** A target with its own finalizer declares the clock that owns its pose. */
  readonly animationClock?: 'frame' | 'fixed';
  /** The channel for `path`, or `undefined` to fall back to property-path resolution. */
  resolveAnimationChannel(path: string): AnimationChannel | undefined;
  /**
   * Optional preparation for coupled numeric channels, such as a quaternion.
   * Called before the ordinary layer fold. `current` is the pose below the
   * layer; `values` contains weighted contribution sums, and `weights` their
   * totals. A target may normalize or align its channel groups in `current`
   * and `values`. It must not change weights, bind channels, or retain these
   * borrowed arrays. Targets without this hook keep the scalar blend path.
   */
  animationLayerBlending?(pose: AnimationPose, current: Float64Array, values: Float64Array, weights: Float64Array, additive: boolean): void;
  /**
   * Called after the system's evaluators wrote their poses, before controller
   * events are dispatched. Shared targets are finalized once per pass.
   * Manual controller updates and evaluations call this immediately. Derive
   * world transforms and attached nodes here so events observe the final pose.
   */
  animationApplied?(): void;
}

const isAnimationTarget = (target: object): target is AnimationTarget =>
  typeof (target as Partial<AnimationTarget>).resolveAnimationChannel === 'function';

const unwritten = Symbol('unwritten animation channel');

interface FrameTarget {
  readonly textureFrame: unknown;
  readonly scale: { readonly x: number; readonly y: number; set(x: number, y: number): unknown };
  setTextureFrame(frame: never, resetSize?: boolean): unknown;
}

const isFrameTarget = (target: object): target is FrameTarget => typeof (target as Partial<FrameTarget>).setTextureFrame === 'function';

const frameChannel = (target: FrameTarget): DiscreteAnimationChannel => {
  const current = target.textureFrame as { clone?: () => unknown };

  return {
    kind: 'discrete',
    rest: typeof current.clone === 'function' ? current.clone() : current,
    write(frame) {
      // Sized from the frame like AnimatedSprite, but the node's own scale survives the swap.
      const { x, y } = target.scale;

      target.setTextureFrame(frame as never, true);
      target.scale.set(x, y);
    },
  };
};

/**
 * Resolve `path` as a dot-separated property path on `root`. A sprite's
 * `'frame'` is its texture frame. A numeric property named `rotation` or
 * `angle` blends as an angle in degrees.
 */
const resolvePropertyChannel = (root: object, path: string): AnimationChannel | undefined => {
  if (path === 'frame' && isFrameTarget(root)) {
    return frameChannel(root);
  }

  const keys = path.split('.');
  let owner: Record<string, unknown> = root as Record<string, unknown>;

  for (let i = 0; i < keys.length - 1; i++) {
    const next = owner[keys[i]!];

    if (typeof next !== 'object' || next === null) {
      return undefined;
    }

    owner = next as Record<string, unknown>;
  }

  const key = keys[keys.length - 1]!;
  const rest = owner[key];

  if (typeof rest === 'number') {
    return {
      kind: key === 'rotation' || key === 'angle' ? 'angle' : 'number',
      rest,
      write(value: number) {
        owner[key] = value;
      },
    };
  }

  if (rest === undefined || typeof rest === 'function') {
    return undefined;
  }

  return {
    kind: 'discrete',
    rest,
    write(value) {
      owner[key] = value;
    },
  };
};

const describeTarget = (target: object): string => {
  const name = (target as { readonly constructor?: { readonly name?: string } }).constructor?.name;

  return name === undefined || name === '' ? 'object' : name;
};

/** Signed difference `to - from` wrapped into [-180, 180). */
const shortestArc = (from: number, to: number): number => {
  const delta = (to - from) % 360;

  if (delta >= 180) {
    return delta - 360;
  }

  return delta < -180 ? delta + 360 : delta;
};

/**
 * The blending workspace an {@link AnimationController} evaluates into: one
 * slot per resolved channel of its target, with the channel's rest value,
 * the value under construction, and per-layer accumulators.
 *
 * Procedural {@link AnimationSource}s resolve their channels with
 * {@link channel} once, in `bind`, and contribute values with {@link add} and
 * {@link set} while sampling. Everything else here belongs to the controller.
 */
export class AnimationPose {
  private readonly _channels: AnimationChannel[] = [];
  private readonly _buffers: Array<Float64Array | null> = [];
  private _offsets = new Int32Array(0);
  private readonly _indices = new Map<string, number>();
  private readonly _paths: string[] = [];
  private _capacity = 0;
  private _rest = new Float64Array(0);
  private _current = new Float64Array(0);
  private _value = new Float64Array(0);
  private _weight = new Float64Array(0);
  private _angle = new Uint8Array(0);
  private _discreteRest: unknown[] = [];
  private _discreteCurrent: unknown[] = [];
  private _discreteValue: unknown[] = [];
  private _discreteWritten: unknown[] = [];
  private _discreteSet = new Uint8Array(0);
  private _additive = false;
  private readonly _blendLayer: AnimationTarget['animationLayerBlending'];

  public constructor(public readonly target: object) {
    this._blendLayer = (target as Partial<AnimationTarget>).animationLayerBlending?.bind(target);
  }

  /** Number of channels resolved so far. Grows as sources bind. */
  public get size(): number {
    return this._channels.length;
  }

  /** The path a channel index was resolved from. */
  public path(index: number): string {
    return this._paths[index]!;
  }

  public kind(index: number): AnimationChannelKind {
    return this._channels[index]!.kind;
  }

  /**
   * The index of the channel at `path`, resolving it on first use: through the
   * target's {@link AnimationTarget.resolveAnimationChannel} when it has one,
   * otherwise as a property path. The channel's rest value is read here, once.
   *
   * @throws When the target has no such channel.
   */
  public channel(path: string): number {
    const known = this._indices.get(path);

    if (known !== undefined) {
      return known;
    }

    const target = this.target;
    const channel = (isAnimationTarget(target) ? target.resolveAnimationChannel(path) : undefined) ?? resolvePropertyChannel(target, path);

    if (channel === undefined) {
      throw new Error(`Animation channel "${path}" does not exist on ${describeTarget(target)}.`);
    }

    const index = this._channels.length;

    this._grow(index + 1);
    this._channels.push(channel);
    this._paths.push(path);
    this._indices.set(path, index);

    this._buffers.push(channel.kind !== 'discrete' && channel.buffer !== undefined ? channel.buffer : null);
    this._offsets[index] = channel.kind !== 'discrete' ? (channel.offset ?? 0) : 0;

    if (channel.kind === 'discrete') {
      this._discreteRest[index] = channel.rest;
      this._discreteCurrent[index] = channel.rest;
      this._discreteWritten[index] = unwritten;
    } else {
      this._rest[index] = channel.rest;
      this._current[index] = channel.rest;
      this._angle[index] = channel.kind === 'angle' ? 1 : 0;
    }

    return index;
  }

  /**
   * Contribute `value` to a numeric channel with `weight`. Within an override
   * layer the contributions are averaged by weight, angles along the shortest
   * arc from the value below; within an additive layer `value` is an offset.
   */
  public add(index: number, value: number, weight: number): void {
    if (weight <= 0) {
      return;
    }

    if (this._angle[index] === 1 && !this._additive) {
      const below = this._current[index]!;

      value = below + shortestArc(below, value);
    }

    this._value[index]! += value * weight;
    this._weight[index]! += weight;
  }

  /** Set a discrete channel. Within a layer the last call wins; sources are sampled oldest first. */
  public set(index: number, value: unknown): void {
    this._discreteValue[index] = value;
    this._discreteSet[index] = 1;
  }

  /** The value of a channel as evaluated so far this pass. */
  public get(index: number): unknown {
    return this._channels[index]!.kind === 'discrete' ? this._discreteCurrent[index] : this._current[index];
  }

  /**
   * Weighted numeric contribution sum in the current layer, or `undefined`
   * before a contribution. Coupled sources can align subsequent contributions
   * to the same layer instead of to a previous frame's finalized target.
   */
  public getLayerContribution(index: number): number | undefined {
    return this._weight[index]! > 0 ? this._value[index] : undefined;
  }

  /** @internal Reset every channel to its rest value. */
  public _begin(): void {
    const count = this._channels.length;

    for (let i = 0; i < count; i++) {
      this._current[i] = this._rest[i]!;
      this._discreteCurrent[i] = this._discreteRest[i];
    }
  }

  /** @internal Clear the accumulators for the next layer. */
  public _beginLayer(additive: boolean): void {
    const count = this._channels.length;

    this._additive = additive;
    this._value.fill(0, 0, count);
    this._weight.fill(0, 0, count);
    this._discreteSet.fill(0, 0, count);
  }

  /**
   * @internal Fold the accumulated layer into the pose. A channel the layer's
   * sources only partly cover keeps the rest of the value below.
   */
  public _endLayer(weight: number, mask: Float32Array | null): void {
    const count = this._channels.length;

    this._blendLayer?.(this, this._current, this._value, this._weight, this._additive);

    for (let i = 0; i < count; i++) {
      const effective = mask === null ? weight : weight * mask[i]!;

      if (effective <= 0) {
        continue;
      }

      if (this._discreteSet[i] === 1) {
        if (!this._additive && effective >= 0.5) {
          this._discreteCurrent[i] = this._discreteValue[i];
        }

        continue;
      }

      const total = this._weight[i]!;

      if (total <= 0) {
        continue;
      }

      const below = this._current[i]!;

      if (this._additive) {
        this._current[i] = below + this._value[i]! * effective;
        continue;
      }

      const layered = total >= 1 ? this._value[i]! / total : this._value[i]! + below * (1 - total);

      this._current[i] = below + (layered - below) * effective;
    }
  }

  /**
   * @internal Write the evaluated pose. Numeric channels are written every
   * pass, so an animated property belongs to the controller; discrete
   * channels only when their value changes, since swapping a frame or an
   * attachment is not free.
   */
  public _apply(finalize = true): void {
    const channels = this._channels;

    for (let i = 0; i < channels.length; i++) {
      const channel = channels[i]!;

      if (channel.kind === 'discrete') {
        const value = this._discreteCurrent[i];

        if (value !== this._discreteWritten[i]) {
          channel.write(value);
          this._discreteWritten[i] = value;
        }
      } else {
        const buffer = this._buffers[i];

        // A non-inlined call boxes its double argument; a typed-array store does not allocate.
        if (buffer === null || buffer === undefined) {
          channel.write(this._current[i]!);
        } else {
          buffer[this._offsets[i]!] = this._current[i]!;
        }
      }
    }

    if (finalize) {
      (this.target as Partial<AnimationTarget>).animationApplied?.();
    }
  }

  private _grow(size: number): void {
    if (size <= this._capacity) {
      return;
    }

    const capacity = Math.max(8, this._capacity * 2, size);

    const grow = <T extends Float64Array | Uint8Array>(source: T, create: (length: number) => T): T => {
      const next = create(capacity);

      next.set(source);

      return next;
    };

    this._rest = grow(this._rest, length => new Float64Array(length));
    this._current = grow(this._current, length => new Float64Array(length));
    this._value = grow(this._value, length => new Float64Array(length));
    this._weight = grow(this._weight, length => new Float64Array(length));
    this._angle = grow(this._angle, length => new Uint8Array(length));
    this._discreteSet = grow(this._discreteSet, length => new Uint8Array(length));

    const offsets = new Int32Array(capacity);

    offsets.set(this._offsets);
    this._offsets = offsets;
    this._capacity = capacity;
  }
}
