import type { Seconds } from '#core/units';
import type { AnimatedSprite } from '#rendering/sprite/AnimatedSprite';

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
 * participant before any {@link AnimationPhase.Finalize} one. Update iteration
 * uses a snapshot so `onFrame`/`onComplete` handlers may freely play, stop,
 * add or destroy sprites during the same frame without corrupting the loop.
 * @stable
 */
export class AnimationSystem {
  private _sprites = new Set<AnimationTickable>();
  private _finalizers = new Set<AnimationTickable>();
  private _fixed = new Set<AnimationTickable>();
  private _fixedFinalizers = new Set<AnimationTickable>();
  private _pass = 0;
  private _activePass = 0;
  private _destroyed = false;

  /** @internal Nonzero only during a system-driven evaluation/finalization pass. */
  public get _activePassId(): number {
    return this._activePass;
  }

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

    const participants = fixed ? (finalize ? this._fixedFinalizers : this._fixed) : finalize ? this._finalizers : this._sprites;

    if (!participants.has(sprite)) {
      this.remove(sprite);
      participants.add(sprite);
    }

    return this;
  }

  /** Remove `sprite` from the system. Called automatically on stop/pause/complete/detach/destroy. */
  public remove(sprite: AnimationTickable): this {
    this._sprites.delete(sprite);
    this._finalizers.delete(sprite);
    this._fixed.delete(sprite);
    this._fixedFinalizers.delete(sprite);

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

  private _advance(evaluate: Set<AnimationTickable>, finalize: Set<AnimationTickable>, delta: Seconds): void {
    if (this._destroyed || (evaluate.size === 0 && finalize.size === 0)) {
      return;
    }

    const previous = this._activePass;

    this._activePass = ++this._pass;

    try {
      this._run(evaluate, delta);
      this._run(finalize, delta);
    } finally {
      this._activePass = previous;
    }
  }

  private _run(participants: Set<AnimationTickable>, delta: Seconds): void {
    if (participants.size === 0) {
      return;
    }

    for (const participant of [...participants]) {
      if (!participants.has(participant)) {
        continue;
      }

      if (participant.destroyed) {
        participants.delete(participant);
        continue;
      }

      participant.update(delta);
    }
  }

  /**
   * Deregister every sprite immediately. Playback state is left as-is - the
   * sprites are simply no longer advanced by this system.
   */
  public clear(): this {
    this._sprites.clear();
    this._finalizers.clear();
    this._fixed.clear();
    this._fixedFinalizers.clear();

    return this;
  }

  /** Tear down the system. Deregisters every sprite and makes subsequent updates no-ops. */
  public destroy(): void {
    this.clear();
    this._destroyed = true;
  }
}
