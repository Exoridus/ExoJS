import type { Seconds } from '#core/units';
import type { AnimatedSprite } from '#rendering/sprite/AnimatedSprite';

/**
 * When an {@link AnimationTickable} runs within the animation pass. Every
 * `Evaluate` participant (controllers, frame-animated sprites) runs before any
 * `Finalize` participant, which derives state from finished poses - world
 * transforms, attached nodes, constraints.
 */
export enum AnimationPhase {
  Evaluate = 0,
  Finalize = 1,
}

/** Anything the {@link AnimationSystem} can advance once per frame. */
export interface AnimationTickable {
  readonly destroyed: boolean;
  /** Defaults to {@link AnimationPhase.Evaluate}. */
  readonly animationPhase?: AnimationPhase;
  update(delta: number): unknown;
}

/**
 * Owns and advances the {@link AnimatedSprite}s whose frame playback is
 * currently running, the attached {@link AnimationController}s, and other
 * {@link AnimationTickable}s, driving them once per frame from {@link Application.update}
 * - the {@link SystemMethods.preFrame} phase, at
 * {@link SystemOrder.CoreAnimation}.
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
  private _destroyed = false;

  /** Number of participants currently registered for per-frame advancement. */
  public get size(): number {
    return this._sprites.size + this._finalizers.size;
  }

  /**
   * Register `sprite` so it is advanced once per frame. Idempotent, and a
   * no-op for a destroyed sprite or a destroyed system. Called automatically
   * by {@link AnimatedSprite}; there is no need to call it by hand.
   */
  public add(sprite: AnimationTickable): this {
    if (this._destroyed || sprite.destroyed) {
      return this;
    }

    (sprite.animationPhase === AnimationPhase.Finalize ? this._finalizers : this._sprites).add(sprite);

    return this;
  }

  /** Remove `sprite` from the system. Called automatically on stop/pause/complete/detach/destroy. */
  public remove(sprite: AnimationTickable): this {
    this._sprites.delete(sprite);
    this._finalizers.delete(sprite);

    return this;
  }

  /** Whether `sprite` is currently registered for per-frame advancement. */
  public has(sprite: AnimationTickable): boolean {
    return this._sprites.has(sprite) || this._finalizers.has(sprite);
  }

  /**
   * Advance every registered sprite by the frame `delta`, which arrives in
   * seconds. Sprites destroyed since the last frame are
   * evicted rather than ticked, so a destroyed node can never be driven after
   * teardown. Iterates a snapshot so playback callbacks that register or
   * deregister sprites do not corrupt the loop.
   */
  public preFrame(delta: Seconds): void {
    if (this._destroyed) {
      return;
    }

    this._run(this._sprites, delta);
    this._run(this._finalizers, delta);
  }

  private _run(participants: Set<AnimationTickable>, delta: Seconds): void {
    if (participants.size === 0) {
      return;
    }

    for (const participant of [...participants]) {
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
    this._sprites = new Set();
    this._finalizers = new Set();

    return this;
  }

  /** Tear down the system. Deregisters every sprite and makes subsequent updates no-ops. */
  public destroy(): void {
    this.clear();
    this._destroyed = true;
  }
}
