import type { CompletionOutcome } from '#core/Completion';
import { logger } from '#core/Logger';

import { Ease } from './Ease';
import { TweenRun } from './TweenRun';
import type { TweenSystem } from './TweenSystem';
import type { EasingFunction, TweenLifecycleCallback, TweenUpdateCallback } from './types';
import { TweenState } from './types';

/** Whether `K` is a readonly property of `T` - including a getter without a setter. */
// Mapped over `K extends keyof T`, the left side keeps `T`'s readonly modifier
// and the right side strips it; a `Record` keeps neither, so both stay mapped.
type IsReadonlyKey<T, K extends keyof T> =
  // eslint-disable-next-line @typescript-eslint/consistent-indexed-object-style -- see above.
  (<G>() => G extends { [Q in K]: T[K] } ? 1 : 2) extends <G>() => G extends { -readonly [Q in K]: T[K] } ? 1 : 2 ? false : true;

/**
 * Whether `V` is a continuous number a tween can pass fractional values
 * through: plain `number`, or a branded unit over it (`number & { brand }`).
 * A numeric literal union or numeric enum is discrete - an intermediate value
 * like `1.5` is no member of it.
 */
// `number` is assignable to a numeric enum and to each of its members, so plain
// assignability cannot tell an enum from `number`; their template-literal forms
// differ (`${number}` versus `"0" | "1"`). A brand shows as an extra key.
type IsContinuousNumber<V> = V extends number
  ? `${number}` extends `${V}`
    ? true
    : [Exclude<keyof V, keyof number>] extends [never]
      ? false
      : true
  : false;

/**
 * The properties of `T` a tween may write: mutable, continuous numbers.
 * Readonly and getter-only properties and discrete numeric types (literal
 * unions, numeric enums) are excluded.
 */
export type TweenableKeys<T> = {
  [K in keyof T]-?: IsContinuousNumber<NonNullable<T[K]>> extends true ? (IsReadonlyKey<T, K> extends true ? never : K) : never;
}[keyof T];

/** Number-valued properties of `T` a tween must not write: readonly, getter-only or discrete. */
type BlockedNumericKeys<T> = Exclude<{ [K in keyof T]-?: NonNullable<T[K]> extends number ? K : never }[keyof T], TweenableKeys<T>>;

/**
 * The end values {@link Tween.to} accepts for `T`. Blocked numeric properties
 * are spelled out as `never` rather than left out: a target whose only numbers
 * are blocked would otherwise collapse to `{}`, which accepts any object.
 */
type TweenProperties<T> = Partial<Record<TweenableKeys<T>, number>> & Partial<Record<BlockedNumericKeys<T>, never>>;

const cancelled: CompletionOutcome = Object.freeze({ status: 'cancelled' });
const completed: CompletionOutcome = Object.freeze({ status: 'completed', value: undefined });

/**
 * Why `key` cannot be assigned on `target`, or `null` when it can. Only what the
 * runtime can observe: an accessor without a setter, a non-writable data
 * property, or a missing property on a non-extensible object.
 */
const writeBlocker = (target: object, key: string): string | null => {
  for (let owner: object | null = target; owner !== null; owner = Object.getPrototypeOf(owner) as object | null) {
    const descriptor = Object.getOwnPropertyDescriptor(owner, key);

    if (descriptor === undefined) {
      continue;
    }

    if (descriptor.get !== undefined || descriptor.set !== undefined) {
      return descriptor.set === undefined ? 'has a getter but no setter' : null;
    }

    if (descriptor.writable === false) {
      return 'is read-only';
    }

    return owner === target || Object.isExtensible(target) ? null : 'is inherited and the target is not extensible';
  }

  return Object.isExtensible(target) ? null : 'does not exist and the target is not extensible';
};

/**
 * Animates numeric properties of `target` from their current value to a
 * configured end value over a duration in seconds. Supports easing, delay,
 * repeat (with optional yoyo), chaining, and lifecycle callbacks
 * ({@link Tween.onStart}, {@link Tween.onUpdate}, {@link Tween.onComplete},
 * {@link Tween.onRepeat}).
 *
 * Tweens are typically created via {@link TweenSystem.create}, which binds
 * them to that system; {@link Tween.start} then enters them into its update
 * loop so they advance once per frame. Stand-alone usage is supported by
 * calling {@link Tween.update} manually with a frame delta.
 *
 * Start values are captured lazily on the first update after {@link Tween.start},
 * so target properties may be mutated between configuration and start without
 * affecting the captured baseline.
 *
 * Only number-typed properties on `target` are interpolated; non-number
 * properties listed in {@link Tween.to} emit a console warning and are skipped.
 *
 * @example
 * ```ts
 * app.tweens.create(sprite.position)
 *     .to({ x: 200 }, 1.5)
 *     .easing(Ease.cubicInOut)
 *     .yoyo()
 *     .repeat(-1)
 *     .start();
 * ```
 * @stable
 */
export class Tween<T extends object = object> {
  private readonly _target: T;
  private _state: TweenState = TweenState.Idle;

  private _properties: TweenProperties<T> = {};
  private _startValues: Record<string, number> | null = null;
  private _duration = 0;
  private _delay = 0;
  private _easing: EasingFunction = Ease.linear;

  private _elapsed = 0;
  private _delayElapsed = 0;

  /**
   * Remaining repeat cycles. -1 = infinite.
   * At start this is set to _repeatTotal. Decremented on each cycle boundary.
   */
  private _repeatCount = 0;
  /** The value as configured by .repeat(). Preserved for reset. */
  private _repeatTotal = 0;
  private _yoyo = false;
  /** Current playback direction: 1 = forward, -1 = reverse. */
  private _direction: 1 | -1 = 1;

  private _onStart: TweenLifecycleCallback | null = null;
  private _onUpdate: TweenUpdateCallback | null = null;
  private _onComplete: TweenLifecycleCallback | null = null;
  private _onRepeat: TweenLifecycleCallback | null = null;

  private _chained: Tween | null = null;
  private _system: TweenSystem | null = null;
  private _run: TweenRun | undefined;
  private _revision = 0;

  /** Whether onStart has already fired this tween lifecycle. */
  private _startFired = false;

  public constructor(target: T) {
    this._target = target;
  }

  public get target(): T {
    return this._target;
  }

  /** Identity of the latest play or start, including runs without a handle. @internal */
  public get _execution(): number {
    return this._revision;
  }

  public get state(): TweenState {
    return this._state;
  }

  /**
   * Current eased progress in 0..1. Reflects the eased t after applying the
   * easing function, not the raw elapsed/duration ratio.
   *
   * Returns `0` while the tween is in the delay phase (state is `Active` but
   * the configured delay has not yet elapsed), except for a zero-duration
   * tween, which reports `1` immediately, delay included.
   */
  public get progress(): number {
    if (this._duration === 0) {
      return 1;
    }

    const rawT = Math.min(this._elapsed / this._duration, 1);
    const t = this._direction === 1 ? rawT : 1 - rawT;

    return this._easing(t);
  }

  /**
   * Set target end-values and duration in seconds. Replaces any prior to().
   * The starting values are captured lazily on first update() after start(),
   * so mutating target between to() and start() is safe.
   *
   * Only mutable, continuous numeric properties of `target` are accepted (see
   * {@link TweenableKeys}): readonly and getter-only properties and discrete
   * numeric types such as numeric enums are rejected at compile time. For
   * untyped callers, a property the runtime can tell is not assignable - a
   * getter without a setter, a read-only data property - throws here rather
   * than on the first frame; a discrete type cannot be told apart from a
   * number at runtime. Non-numeric keys are still skipped with a warning when
   * the tween starts.
   *
   * @throws TypeError If a listed property cannot be assigned on `target`.
   */
  public to(properties: TweenProperties<T>, duration: number): this {
    for (const key of Object.keys(properties)) {
      const blocker = writeBlocker(this._target, key);

      if (blocker !== null) {
        throw new TypeError(`Tween: property "${key}" ${blocker} on the target, so it cannot be tweened.`);
      }
    }

    this._properties = { ...properties };
    this._duration = duration;
    this._startValues = null;

    return this;
  }

  /** Delay in seconds before the tween begins interpolating. Default 0. */
  public delay(seconds: number): this {
    this._delay = seconds;

    return this;
  }

  /** Easing function applied to the normalized time. Default Ease.linear. */
  public easing(easingFunction: EasingFunction): this {
    this._easing = easingFunction;

    return this;
  }

  /**
   * Number of additional repeat cycles. -1 = infinite. Default 0 (runs once).
   *
   * The argument counts cycles **after** the first, not the total cycle
   * count - `repeat(2)` runs the animation three times total (the initial
   * pass plus two repeats).
   *
   * @example
   * ```ts
   * tween.repeat(0);   // runs once
   * tween.repeat(1);   // runs twice
   * tween.repeat(2);   // runs three times
   * tween.repeat(-1);  // runs forever
   * ```
   */
  public repeat(count: number): this {
    this._repeatTotal = count;

    return this;
  }

  /**
   * Reverse playback direction on each repeat cycle. Only meaningful when
   * combined with repeat(). Calling yoyo() without repeat() is a no-op.
   */
  public yoyo(enabled = true): this {
    this._yoyo = enabled;

    return this;
  }

  /**
   * Register a callback fired once when the tween begins interpolating
   * (after any configured delay has elapsed). Fires only on the first
   * cycle - repeats do not re-trigger it.
   */
  public onStart(callback: TweenLifecycleCallback): this {
    this._onStart = callback;

    return this;
  }

  /**
   * Register a callback fired on every active update. Receives the eased
   * progress in 0..1 - already direction-flipped for yoyo cycles.
   */
  public onUpdate(callback: TweenUpdateCallback): this {
    this._onUpdate = callback;

    return this;
  }

  /**
   * Register a callback fired when the tween finishes naturally (all repeat
   * cycles exhausted). Does NOT fire when the tween is stopped via
   * {@link Tween.stop}.
   */
  public onComplete(callback: TweenLifecycleCallback): this {
    this._onComplete = callback;

    return this;
  }

  /**
   * Register a callback fired at the boundary of each repeat cycle, after
   * the cycle counter is decremented and before the next cycle begins. Not
   * fired on the final cycle's completion (use {@link Tween.onComplete}
   * for that).
   */
  public onRepeat(callback: TweenLifecycleCallback): this {
    this._onRepeat = callback;

    return this;
  }

  /**
   * Start a new execution, cancelling any previous execution. The handle tracks
   * this execution across pauses and repeats. Zero-duration tweens apply their
   * final values on the first update after their delay.
   *
   * Since v0.21 this returns a {@link TweenRun}. Replace `const tween = configured.start()`
   * with `const tween = configured.play()` when keeping the tween for fluent or imperative
   * control. Pass the run to a sequence's `waitFor()` to observe this execution.
   *
   * Registers the tween with its system, if one is assigned - both for the
   * first start and after an eviction caused by natural completion or
   * {@link Tween.stop}, so it (re)starts receiving frame updates either way.
   * Stand-alone tweens (no system) are unaffected.
   */
  public start(): TweenRun {
    const run = new TweenRun(this);

    this._begin(run);

    return run;
  }

  /** Start or restart the tween and retain it for fluent configuration or imperative control. */
  public play(): this {
    this._begin(undefined);

    return this;
  }

  private _begin(run: TweenRun | undefined): void {
    this._settle(cancelled);
    this._run = run;
    ++this._revision;
    this._state = TweenState.Active;
    this._elapsed = 0;
    this._delayElapsed = 0;
    this._startValues = null;
    this._startFired = false;
    this._direction = 1;
    this._repeatCount = this._repeatTotal;
    this._system?.add(this);
  }

  /** Pause the tween. update() calls are ignored while paused. */
  public pause(): this {
    if (this._state === TweenState.Active) {
      this._state = TweenState.Paused;
    }

    return this;
  }

  /** Resume a paused tween from where it left off. */
  public resume(): this {
    if (this._state === TweenState.Paused) {
      this._state = TweenState.Active;
    }

    return this;
  }

  /**
   * Stop the tween without finishing. Target properties stay at their
   * current interpolated values. onComplete does NOT fire. The tween is
   * removed from its system if one is assigned - unconditionally rather
   * than state-gated, which for anything the system does not hold (an idle
   * or already-finished tween) is simply a no-op. The system binding itself
   * survives, so a later {@link Tween.start} re-enters the update list.
   */
  public stop(): this {
    if (this._state === TweenState.Active || this._state === TweenState.Paused) {
      this._state = TweenState.Stopped;
    }

    this._system?.remove(this);
    this._settle(cancelled);

    return this;
  }

  /**
   * When this tween completes naturally, automatically start `next`.
   * Returns `next` for fluent chaining:
   *   `fadeIn.chain(moveOut).play()` - note that play() here starts moveOut,
   *   so typically you only call start() on the first tween.
   */
  public chain(next: Tween): Tween {
    this._chained = next;

    return next;
  }

  /**
   * Bind this tween to a system, without entering it into that system's
   * update list - {@link Tween.start} does the entering. Called by
   * TweenSystem.create(), TweenSystem.sequence(), TweenSystem.add() and
   * TweenSequencer. Not part of the public fluent API.
   * @internal
   */
  public _attachSystem(system: TweenSystem): void {
    if (this._system !== system) {
      this._system?.remove(this);
      this._system = system;
    }
  }

  /**
   * Advance the tween by deltaSeconds. Called by TweenSystem each frame, or
   * manually for stand-alone usage. No-ops when Paused, Stopped, or Complete.
   */
  public update(deltaSeconds: number): void {
    if (this._state !== TweenState.Active) {
      return;
    }

    const revision = this._revision;

    try {
      this._advance(deltaSeconds, revision);
    } catch (error) {
      if (this._revision === revision && this._canPrepareNextCycle()) {
        this._state = TweenState.Stopped;
        this._system?.remove(this);
        this._settle({ status: 'failed', error });
      }

      throw error;
    }
  }

  private _advance(deltaSeconds: number, revision: number): void {
    // A destroyed target (SceneNode's `destroyed` flag) has nothing left to
    // interpolate. Without this, an infinitely repeating tween outlives its
    // target and keeps writing to it forever, pinning it in memory.
    const destroyed = (this._target as { destroyed?: unknown }).destroyed === true;

    if (!this._isActive(revision)) {
      return;
    }

    if (destroyed) {
      this.stop();

      return;
    }

    // Handle delay phase.
    if (this._delayElapsed < this._delay) {
      this._delayElapsed += deltaSeconds;

      if (this._delayElapsed < this._delay) {
        return;
      }

      // Carry overflow past delay into elapsed.
      const overflow = this._delayElapsed - this._delay;
      this._delayElapsed = this._delay;
      deltaSeconds = overflow;
    }

    // Lazy snapshot of start values on the first update after delay.
    if (this._startValues === null) {
      this._captureStartValues(revision);

      if (!this._isActive(revision)) {
        return;
      }
    }

    // Fire onStart once.
    if (!this._startFired) {
      this._startFired = true;
      this._onStart?.();

      if (!this._isActive(revision)) {
        return;
      }
    }

    this._elapsed += deltaSeconds;

    // Clamp to duration for this cycle, remembering the overshoot so it can
    // carry into the next repeat cycle below.
    const overflow = this._elapsed - this._duration;

    if (overflow >= 0) {
      this._elapsed = this._duration;
    }

    // Apply interpolation.
    if (this._applyProgress(revision) && this._elapsed >= this._duration) {
      if (this._repeatCount === -1 || this._repeatCount > 0) {
        this._repeatCycle(overflow, revision);
      } else {
        this._complete(revision);
      }
    }
  }

  private _repeatCycle(overflow: number, revision: number): void {
    if (this._repeatCount !== -1) {
      this._repeatCount--;
    }

    this._onRepeat?.();

    // Pausing defers property writes, but still prepares the next cycle.
    if (this._revision !== revision || !this._canPrepareNextCycle()) {
      return;
    }

    if (this._yoyo) {
      this._direction = this._direction === 1 ? -1 : 1;
    }

    // Carry the overshoot at most one extra cycle per update.
    this._elapsed = overflow > 0 ? Math.min(overflow, this._duration) : 0;

    if (overflow > 0) {
      this._applyProgress(revision);
    }
  }

  private _canPrepareNextCycle(): boolean {
    return this._state === TweenState.Active || this._state === TweenState.Paused;
  }

  private _isActive(revision: number): boolean {
    return this._revision === revision && this._state === TweenState.Active;
  }

  private _captureStartValues(revision: number): void {
    const snap: Record<string, number> = {};
    const keys = Object.keys(this._properties) as Array<keyof T>;

    for (const key of keys) {
      const val = this._target[key];

      if (!this._isActive(revision)) {
        return;
      }

      if (typeof val !== 'number') {
        logger.warn(`property "${String(key)}" is not a number on target (got ${typeof val}). It will be skipped.`, {
          source: 'Tween',
          once: `tween:non-numeric-prop:${String(key)}`,
        });
        continue;
      }

      snap[String(key)] = val;
    }

    if (this._isActive(revision)) {
      this._startValues = snap;
    }
  }

  private _applyProgress(revision: number): boolean {
    if (this._startValues === null || this._state !== TweenState.Active) {
      return false;
    }

    const rawT = this._duration === 0 ? 1 : Math.min(this._elapsed / this._duration, 1);
    const t = this._direction === 1 ? rawT : 1 - rawT;
    const easedT = this._easing(t);

    if (!this._isActive(revision)) {
      return false;
    }

    const keys = Object.keys(this._startValues);
    const properties = this._properties as Partial<Record<string, number>>;

    for (const key of keys) {
      const start = this._startValues[key];
      const end = properties[key];

      if (start === undefined || end === undefined) {
        continue;
      }

      (this._target as Record<string, unknown>)[key] = start + (end - start) * easedT;

      if (!this._isActive(revision)) {
        return false;
      }
    }

    this._onUpdate?.(easedT);

    return this._isActive(revision);
  }

  private _complete(revision: number): void {
    // Ensure the target is at its final interpolated position.
    this._elapsed = this._duration;

    if (!this._applyProgress(revision)) {
      return;
    }

    this._state = TweenState.Complete;
    this._system?.remove(this);
    this._settle(completed);
    this._onComplete?.();

    // Fire chained tween, if any.
    this._chained?.play();
  }

  private _settle(outcome: CompletionOutcome): void {
    const run = this._run;

    this._run = undefined;
    run?._settle(outcome);
  }
}
