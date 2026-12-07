import type { Seconds } from '#core/units';
import type { AnimatedSprite } from '#rendering/sprite/AnimatedSprite';

import type { AnimationTarget } from './AnimationPose';

/**
 * When an {@link AnimationTickable} runs within the animation pass. Every
 * `Evaluate` participant (controllers, frame-animated sprites) on a clock runs before any
 * `Finalize` participant, which derives state from finished poses - world
 * transforms, attached nodes, constraints.
 */
export enum AnimationPhase {
  Evaluate = 0,
  Finalize = 1,
}

/** Anything the {@link AnimationSystem} can advance on the frame or fixed-step clock. */
export interface AnimationTickable {
  readonly destroyed: boolean;
  /** Defaults to {@link AnimationPhase.Evaluate}. */
  readonly animationPhase?: AnimationPhase;
  /** Defaults to the frame clock; `fixed` advances once per simulation step before physics. */
  readonly animationClock?: 'frame' | 'fixed';
  update(delta: number): unknown;
}

interface DeferredAnimation extends AnimationTickable {
  _updateAnimation(delta: number, system: AnimationSystem): unknown;
  _holdAnimationCompletion?(hold: boolean): void;
  _settleAnimationPass?(notify: boolean): void;
  _completeAnimationPass(notify: boolean): void;
  _failAnimation?(error: unknown): void;
}

interface DeferredFinalizer extends AnimationTickable {
  _finalizeAnimation(delta: number): unknown;
}

interface AnimationPass {
  readonly parent: AnimationPass | null;
  current: AnimationTickable | null;
  evaluating: boolean;
  readonly evaluators: Array<AnimationTickable | null>;
  readonly finalizers: Array<AnimationTickable | null>;
  readonly targets: Set<object>;
  readonly completions: Map<DeferredAnimation, object>;
  readonly completionHolds: Array<DeferredAnimation | null>;
  completionHoldCount: number;
  readonly removed: Set<object>;
}

const createPass = (parent: AnimationPass | null = null): AnimationPass => ({
  parent,
  current: null,
  evaluating: false,
  evaluators: [],
  finalizers: [],
  targets: new Set(),
  completions: new Map(),
  completionHolds: [],
  completionHoldCount: 0,
  removed: new Set(),
});

/**
 * Owns and advances the {@link AnimatedSprite}s whose frame playback is
 * currently running, the attached {@link AnimationController}s, and other
 * {@link AnimationTickable}s, driving them once per frame from {@link Application.update}
 * - the {@link SystemMethods.preFrame} phase, at
 * {@link SystemOrder.CoreAnimation}. Opt-in fixed participants run at the
 * same system order in each `fixedUpdate` step, before scene physics.
 *
 * Registration is automatic and requires no user wiring: an
 * {@link AnimatedSprite} registers itself here as soon as it is both *playing*
 * and *attached* to a scene tree owned by an {@link Application}, and
 * deregisters on `stop()`/`pause()`, on clip completion, on detach from the
 * tree, and on `destroy()`. A sprite that is never attached to a tree (e.g. one
 * drawn immediate-mode via `context.render(sprite)`) is never registered, and
 * must be ticked by hand with {@link AnimatedSprite.update} - which stays
 * public exactly for that case.
 *
 * Participants run in two phases: every {@link AnimationPhase.Evaluate}
 * participant before any {@link AnimationPhase.Finalize} one, then controller
 * notifications. Shared controller targets are finalized once. Both phases
 * are snapshotted at the start of a pass: new registrations wait for the next
 * pass, and removed participants do no further scheduled work in this pass.
 * Manual controller updates and evaluations remain immediate.
 * @stable
 */
export class AnimationSystem {
  private _sprites = new Set<AnimationTickable>();
  private _finalizers = new Set<AnimationTickable>();
  private _fixed = new Set<AnimationTickable>();
  private _fixedFinalizers = new Set<AnimationTickable>();
  private _pass = createPass();
  private _activePass: AnimationPass | null = null;
  private _destroyed = false;

  /** Number of participants registered across both clocks. */
  public get size(): number {
    return this._sprites.size + this._finalizers.size + this._fixed.size + this._fixedFinalizers.size;
  }

  /**
   * Register `sprite` so it is advanced on its selected clock. Idempotent, and a
   * no-op for a destroyed sprite or a destroyed system. Called automatically
   * by {@link AnimatedSprite}; there is no need to call it by hand.
   */
  public add(sprite: AnimationTickable): this {
    if (this._destroyed || sprite.destroyed) {
      return this;
    }

    const finalize = sprite.animationPhase === AnimationPhase.Finalize;
    const fixed = sprite.animationClock === 'fixed';
    const evaluators = fixed ? this._fixed : this._sprites;
    const finalizers = fixed ? this._fixedFinalizers : this._finalizers;
    const participants = finalize ? finalizers : evaluators;

    if (!participants.has(sprite)) {
      this.remove(sprite);
      participants.add(sprite);
    }

    return this;
  }

  /** Remove `sprite` from the system. Called automatically on stop/pause/complete/detach/destroy. */
  public remove(sprite: AnimationTickable): this {
    const registered = this.has(sprite);

    this._sprites.delete(sprite);
    this._finalizers.delete(sprite);
    this._fixed.delete(sprite);
    this._fixedFinalizers.delete(sprite);

    if (registered) {
      const animation = sprite as Partial<DeferredAnimation>;

      for (let pass = this._activePass; pass !== null; pass = pass.parent) {
        pass.removed.add(sprite);
        pass.completions.delete(sprite as DeferredAnimation);
      }

      animation._completeAnimationPass?.(false);
    }

    return this;
  }

  /** Whether `sprite` is currently registered on either clock. */
  public has(sprite: AnimationTickable): boolean {
    return this._sprites.has(sprite) || this._finalizers.has(sprite) || this._fixed.has(sprite) || this._fixedFinalizers.has(sprite);
  }

  /**
   * Advance every registered sprite by the frame `delta`, which arrives in
   * seconds. Sprites destroyed since the last frame are
   * evicted rather than ticked, so a destroyed node can never be driven after
   * teardown. Iterates a snapshot so playback callbacks that register or
   * deregister sprites do not corrupt the loop.
   */
  public preFrame(delta: Seconds): void {
    this._advance(this._sprites, this._finalizers, delta);
  }

  /** Advance the fixed-clock participants before the simulation/physics systems of this step. */
  public fixedUpdate(step: Seconds): void {
    this._advance(this._fixed, this._fixedFinalizers, step);
  }

  /** @internal Queue the completion of the controller currently evaluated by this system. */
  public _deferCompletion(animation: DeferredAnimation, target: object): boolean {
    const pass = this._activePass;

    if (pass === null || !pass.evaluating || pass.current !== animation) {
      return false;
    }

    if (!pass.completions.has(animation)) {
      animation._holdAnimationCompletion?.(true);
      pass.completionHolds[pass.completionHoldCount++] = animation;
    }

    pass.completions.set(animation, target);

    if (typeof (target as Partial<AnimationTarget>).animationApplied === 'function') {
      pass.targets.add(target);
    }

    return true;
  }

  private _advance(evaluate: Set<AnimationTickable>, finalize: Set<AnimationTickable>, delta: Seconds): void {
    if (this._destroyed || (evaluate.size === 0 && finalize.size === 0)) {
      return;
    }

    const previous = this._activePass;
    const pass = previous === null ? this._pass : createPass(previous);
    const evaluators = pass.evaluators;
    const finalizers = pass.finalizers;
    let evaluatorCount = 0;
    let finalizerCount = 0;

    for (const participant of evaluate) {
      evaluators[evaluatorCount++] = participant;
    }

    for (const participant of finalize) {
      finalizers[finalizerCount++] = participant;
    }

    this._activePass = pass;

    try {
      pass.evaluating = true;
      this._run(evaluate, evaluators, evaluatorCount, delta, pass);
      pass.evaluating = false;
      this._run(finalize, finalizers, finalizerCount, delta, pass);
      this._complete(pass);
    } finally {
      this._releaseCompletionHolds(pass);

      // Keep buffer capacity without retaining participants after the pass,
      // including entries skipped by removal, destruction or an exception.
      for (let i = 0; i < evaluatorCount; i++) {
        evaluators[i] = null;
      }

      for (let i = 0; i < finalizerCount; i++) {
        finalizers[i] = null;
      }

      pass.current = null;
      pass.targets.clear();
      pass.completions.clear();
      pass.removed.clear();
      this._activePass = previous;
    }
  }

  private _run(
    participants: Set<AnimationTickable>,
    snapshot: Array<AnimationTickable | null>,
    count: number,
    delta: Seconds,
    pass: AnimationPass,
  ): void {
    for (let i = 0; i < count; i++) {
      const participant = snapshot[i];

      if (!participant || !participants.has(participant) || pass.removed.has(participant)) {
        continue;
      }

      if (participant.destroyed) {
        this.remove(participant);
        continue;
      }

      pass.current = participant;

      const animation = participant as Partial<DeferredAnimation>;
      const finalizer = participant as Partial<DeferredFinalizer>;

      try {
        if (pass.evaluating && typeof animation._updateAnimation === 'function') {
          animation._updateAnimation(delta, this);
        } else if (!pass.evaluating && pass.targets.has(participant) && typeof finalizer._finalizeAnimation === 'function') {
          pass.targets.delete(participant);
          finalizer._finalizeAnimation(delta);
        } else {
          participant.update(delta);
        }
      } catch (error) {
        if (!pass.evaluating) {
          this._failTarget(participant, pass, error);
        }

        throw error;
      }
    }

    pass.current = null;
  }

  private _complete(pass: AnimationPass): void {
    for (const target of pass.targets) {
      if (this._canComplete(target, pass)) {
        try {
          (target as Partial<AnimationTarget>).animationApplied?.();
        } catch (error) {
          this._failTarget(target, pass, error);

          throw error;
        }
      }
    }

    // All target work succeeded. A listener on an earlier controller must not
    // prevent an already-finalized run on a later controller from settling.
    this._releaseCompletionHolds(pass);

    for (const [animation, target] of pass.completions) {
      const notify = this._canComplete(animation, pass) && this.has(animation) && this._canComplete(target, pass);

      animation._settleAnimationPass?.(notify);
    }

    for (const [animation, target] of pass.completions) {
      const notify = this.has(animation) && this._canComplete(animation, pass) && this._canComplete(target, pass);

      animation._completeAnimationPass(notify);
      pass.completions.delete(animation);
    }
  }

  private _failTarget(target: object, pass: AnimationPass, error: unknown): void {
    for (const [animation, pendingTarget] of pass.completions) {
      if (pendingTarget === target) {
        animation._failAnimation?.(error);
      }
    }
  }

  private _releaseCompletionHolds(pass: AnimationPass): void {
    while (pass.completionHoldCount > 0) {
      const index = --pass.completionHoldCount;
      const animation = pass.completionHolds[index];

      pass.completionHolds[index] = null;
      animation?._holdAnimationCompletion?.(false);
    }
  }

  private _canComplete(target: object, pass: AnimationPass): boolean {
    return !this._destroyed && (target as Partial<AnimationTickable>).destroyed !== true && !pass.removed.has(target);
  }

  /**
   * Deregister every sprite immediately. Playback state is left as-is - the
   * sprites are simply no longer advanced by this system.
   */
  public clear(): this {
    for (const participants of [this._sprites, this._finalizers, this._fixed, this._fixedFinalizers]) {
      for (const participant of participants) {
        this.remove(participant);
      }
    }

    return this;
  }

  /** Tear down the system. Deregisters every sprite and makes subsequent updates no-ops. */
  public destroy(): void {
    this.clear();
    this._destroyed = true;
  }
}
