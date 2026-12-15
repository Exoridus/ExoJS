import { Ease } from '#animation/Ease';
import type { EasingFunction } from '#animation/types';
import { type Seconds, seconds } from '#core/units';
import type { RenderingContext } from '#rendering/RenderingContext';
import { Sprite } from '#rendering/sprite/Sprite';

import {
  SceneTransition,
  type SceneTransitionContext,
  type SceneTransitionEnvironment,
  type SceneTransitionFrame,
  type SceneTransitionRequirements,
  type SceneTransitionSession,
} from './SceneTransition';

/**
 * Per-phase render-resource requirements for one phase (`enter` or `exit`)
 * of a {@link PhasedSceneTransition}. Same shape as {@link SceneTransitionRequirements}
 * - kept as a distinct type because a phase declares its *own* requirements,
 * which the Director then merges with the other phase's via
 * {@link mergeSceneTransitionRequirements} to produce the session-wide
 * {@link SceneTransitionRequirements}.
 */
export interface SceneTransitionPhaseRequirements {
  readonly outgoingFrame: 'none' | 'snapshot';
  readonly currentFrame: 'none' | 'direct' | 'texture';
}

const outgoingFrameRank = { none: 0, snapshot: 1 } as const;
const currentFrameRank = { none: 0, direct: 1, texture: 2 } as const;

/**
 * Join two phases' {@link SceneTransitionPhaseRequirements} into one
 * session-wide {@link SceneTransitionRequirements} - the stronger
 * requirement wins on each axis independently. This is the
 * entire "direct → texture identity-composite promotion" rule: once this
 * merge picks `texture`, the existing per-frame live-surface-to-texture
 * render already populates `frame.current` for *any*
 * `texture`-requesting session - a promoted phase that itself only
 * declared `direct` never needs to know it was promoted.
 */
export const mergeSceneTransitionRequirements = (
  a: SceneTransitionPhaseRequirements,
  b: SceneTransitionPhaseRequirements,
): SceneTransitionRequirements => ({
  outgoingFrame: outgoingFrameRank[a.outgoingFrame] >= outgoingFrameRank[b.outgoingFrame] ? a.outgoingFrame : b.outgoingFrame,
  currentFrame: currentFrameRank[a.currentFrame] >= currentFrameRank[b.currentFrame] ? a.currentFrame : b.currentFrame,
});

/** Construction options for {@link PhasedSceneTransition} and its subclasses. */
export interface PhasedSceneTransitionOptions {
  /** Duration of *each* phase (enter and exit run this long independently). Default `0.22` seconds. */
  readonly duration?: Seconds;
  /** Applied to both phases' `progress` to produce `easedProgress`. Default {@link Ease.linear}. */
  readonly easing?: EasingFunction;
  /** Which render layer this transition's output composites against. Default `'screen'`. */
  readonly placement?: 'scene' | 'screen';
}

/**
 * Per-frame context handed to {@link PhasedSceneTransition.enter}/
 * {@link PhasedSceneTransition.exit}.
 */
export interface SceneTransitionPhaseContext {
  readonly phase: 'enter' | 'exit';
  /** Chronological progress of this phase. Always 0 → 1, regardless of phase. */
  readonly progress: number;
  /** `progress` after this transition's `easing` function. Always 0 → 1. */
  readonly easedProgress: number;
  /**
   * Visual presence of the affected scene - `enter`: 0 → 1 (offscreen →
   * onscreen); `exit`: 1 → 0 (onscreen → offscreen). Lets both phases share
   * one formula (e.g. `lerp(offscreenX, 0, presence)`) without either
   * inverting anything itself.
   */
  readonly presence: number;
  readonly frame: SceneTransitionFrame;
  readonly rendering: RenderingContext;
}

/**
 * Single-class `enter()`/`exit()` authoring layer over the full
 * {@link SceneTransition} contract - covers the common case
 * (fade, slide, wipe, a custom flash) with no need to hand-manage timing,
 * easing, or session lifecycle. Subclasses implement
 * {@link PhasedSceneTransition.getPhaseRequirements} and override
 * {@link PhasedSceneTransition.enter}/{@link PhasedSceneTransition.exit} -
 * `createSession()` is implemented once, here, and never needs overriding
 * for this common case.
 * @stable
 */
export abstract class PhasedSceneTransition<PhaseState = void> extends SceneTransition {
  public readonly duration: Seconds;
  public readonly easing: EasingFunction;
  public readonly placement: 'scene' | 'screen';

  /**
   * Public - an abstract class with a `protected` constructor is still not
   * directly instantiable (that's what `abstract` already does), but a
   * *protected* constructor is inherited: a concrete subclass that declares
   * no constructor of its own (the common case - e.g. a `FlashTransition`
   * with only `enter()`/`exit()`) would inherit it and become
   * uninstantiable from outside the module. Public keeps every minimal
   * subclass usable with zero boilerplate.
   */
  public constructor(options: PhasedSceneTransitionOptions = {}) {
    super();
    this.duration = seconds(options.duration ?? 0.22);
    this.easing = options.easing ?? Ease.linear;
    this.placement = options.placement ?? 'screen';
  }

  /**
   * Director entry point - mirrors {@link SceneTransition.beginSession}/
   * `createSession()`: the Director (and, for `{ enter, exit }`
   * composition, a sibling `PhasedSceneTransition` instance's own session
   * driver) calls this directly on a phase instance it doesn't own the
   * hierarchy of, which the `protected` {@link PhasedSceneTransition.getPhaseRequirements}
   * authoring hook cannot support on its own. Authors implement
   * `getPhaseRequirements()`; nothing else calls it directly.
   */
  public getRequirementsForPhase(phase: 'enter' | 'exit', context: SceneTransitionContext): SceneTransitionPhaseRequirements {
    return this.getPhaseRequirements(phase, context);
  }

  /** Declare this phase's render-resource requirements. See {@link SceneTransitionPhaseRequirements}. */
  protected abstract getPhaseRequirements(phase: 'enter' | 'exit', context: SceneTransitionContext): SceneTransitionPhaseRequirements;

  /**
   * Allocate this navigation's session-scoped mutable scratch state (reused
   * `Sprite`/`Matrix`/`Color`/etc - anything `enter()`/`exit()` mutates per
   * draw). Called once per session, never shared across navigations or with
   * the definition instance itself, which must stay fully immutable so it
   * can be reused (even concurrently) across arbitrarily many navigations.
   * Default: no scratch state needed (`void`).
   */
  protected createPhaseState(): PhaseState {
    return undefined as PhaseState;
  }

  /**
   * Release whatever {@link PhasedSceneTransition.createPhaseState} allocated
   * for one navigation. Called exactly once per session, on every exit path -
   * normal completion, an abort before the commit, or the application being
   * destroyed mid-transition. Override it whenever the phase state owns
   * GPU-backed resources (a `Geometry`, a `Material`, a `Graphics`, a
   * `RenderTexture` you created yourself); plain scratch objects need no
   * override. Textures handed in through {@link SceneTransitionFrame} are
   * borrowed and must not be released here.
   */
  protected destroyPhaseState(_state: PhaseState): void {}

  /**
   * @internal Public forwarder for {@link PhasedSceneTransition.createPhaseState} -
   * mirrors {@link PhasedSceneTransition.getRequirementsForPhase}'s existing
   * pattern: `PhasedSceneTransitionSession` (and a composed sibling
   * instance) is not a subclass of this class and cannot call the
   * `protected` hook directly.
   */
  public _createPhaseStateForSession(): PhaseState {
    return this.createPhaseState();
  }

  /** @internal Public forwarder for {@link PhasedSceneTransition.destroyPhaseState}, for the same reason {@link PhasedSceneTransition._createPhaseStateForSession} exists. */
  public _destroyPhaseStateForSession(state: PhaseState): void {
    this.destroyPhaseState(state);
  }

  /** Draw one frame of the `enter` phase. No-op by default - override for a visible enter effect. */
  protected enter(_context: SceneTransitionPhaseContext, _state: PhaseState): void {}

  /** Draw one frame of the `exit` phase. No-op by default - override for a visible exit effect. */
  protected exit(_context: SceneTransitionPhaseContext, _state: PhaseState): void {}

  public override getRequirements(context: SceneTransitionContext): SceneTransitionRequirements {
    return mergeSceneTransitionRequirements(this.getRequirementsForPhase('exit', context), this.getRequirementsForPhase('enter', context));
  }

  /**
   * Session-driver entry point for rendering one frame of `phase` -
   * mirrors {@link PhasedSceneTransition.getRequirementsForPhase} exactly:
   * {@link PhasedSceneTransitionSession} (and, for `{ enter, exit }`
   * composition, a *different* `PhasedSceneTransition` instance's session)
   * is not a subclass of this class and cannot call the `protected`
   * {@link PhasedSceneTransition.enter}/{@link PhasedSceneTransition.exit}
   * hooks directly. Authors override `enter()`/`exit()`; nothing else calls
   * them directly.
   */
  public runPhase(phase: 'enter' | 'exit', context: SceneTransitionPhaseContext, state: PhaseState): void {
    if (phase === 'enter') {
      this.enter(context, state);
    } else {
      this.exit(context, state);
    }
  }

  protected override createSession(environment: SceneTransitionEnvironment): SceneTransitionSession {
    return new PhasedSceneTransitionSession(this, this, environment);
  }
}

type PhasedTransitionPhaseState = 'exit' | 'holding' | 'enter' | 'done';

/**
 * Drives one {@link SceneTransitionSession} for a `{ enter, exit }` pair -
 * `exitPhase` and `enterPhase` may be the *same* instance (the common,
 * single-`PhasedSceneTransition` case) or two independently
 * authored instances (composition - {@link composePhasedSceneTransition}).
 * Exit runs 0→1, then `environment.commit()` is requested exactly once and
 * the session holds at the exit end-state until `environment.committed`
 * is observed true on a later `update()` call (never reentrantly within
 * the same call that requested it), then enter runs 0→1 to
 * `done`.
 * @internal
 */
export class PhasedSceneTransitionSession implements SceneTransitionSession {
  private _phaseState: PhasedTransitionPhaseState = 'exit';
  private _elapsed: Seconds = seconds(0);
  /** Reusable sprite for the direct→texture identity-composite fallback - session-owned, never shared with the phase definitions. */
  private readonly _identitySprite = new Sprite(null);
  private readonly _exitPhaseState: unknown;
  private readonly _enterPhaseState: unknown;
  private _phaseStateDestroyed = false;

  public constructor(
    private readonly _exitPhase: PhasedSceneTransition<unknown>,
    private readonly _enterPhase: PhasedSceneTransition<unknown>,
    private readonly _environment: SceneTransitionEnvironment,
  ) {
    this._exitPhaseState = this._exitPhase._createPhaseStateForSession();

    try {
      this._enterPhaseState = this._enterPhase._createPhaseStateForSession();
    } catch (error) {
      this._exitPhase._destroyPhaseStateForSession(this._exitPhaseState);

      throw error;
    }
  }

  public get done(): boolean {
    return this._phaseState === 'done';
  }

  public get placement(): 'scene' | 'screen' {
    return this._phaseState === 'enter' || this._phaseState === 'done' ? this._enterPhase.placement : this._exitPhase.placement;
  }

  public update(delta: Seconds): void {
    if (this._phaseState === 'done') {
      return;
    }

    if (this._phaseState === 'holding') {
      if (!this._environment.committed) {
        return;
      }

      // Falls through to process the freshly-entered `enter` phase's advance
      // with this same delta, rather than returning and wasting an entire
      // extra frame at 0 progress - the "holding" wait consumes zero of the
      // enter phase's own duration, but the frame that finally observes
      // `committed` should not be a second no-op frame on top of that.
      this._phaseState = 'enter';
      this._elapsed = seconds(0);
    }

    const activePhase = this._phaseState === 'exit' ? this._exitPhase : this._enterPhase;

    this._elapsed = seconds(Math.min(activePhase.duration, this._elapsed + Math.max(0, delta)));

    if (this._elapsed >= activePhase.duration) {
      if (this._phaseState === 'exit') {
        if (!this._environment.commitRequested) {
          this._environment.commit();
        }

        this._phaseState = 'holding';
      } else {
        this._phaseState = 'done';
      }
    }
  }

  public render(context: RenderingContext, frame: SceneTransitionFrame): void {
    // `'done'` still renders - it maps to `enter`'s own resting frame
    // (progress 1 / presence 1), same as `'holding'` maps to `exit`'s
    // resting frame. Defensive: the current Director tears the session down
    // synchronously inside `_updateTransition()`, before `_renderTransition()`
    // runs later in the same frame, so a real `'done'`-state render never
    // actually happens - this branch exists so the session stays internally
    // consistent (matching the `placement` getter below) if that teardown
    // timing ever changes.
    const phase: 'enter' | 'exit' = this._phaseState === 'enter' || this._phaseState === 'done' ? 'enter' : 'exit';
    const activePhase = phase === 'enter' ? this._enterPhase : this._exitPhase;
    const activePhaseState = phase === 'enter' ? this._enterPhaseState : this._exitPhaseState;

    // Direct -> texture identity-composite promotion: when the
    // SESSION-WIDE requirements were promoted to `currentFrame: 'texture'` by
    // the OTHER phase, but this phase itself only declared `direct` (or
    // `none`), the live surface was redirected into `frame.current` for the
    // whole session - never drawn straight to the screen at any point - so
    // this phase must draw an unmodified 1:1 copy of it before its own
    // effect runs, or the screen shows nothing for this phase's entire
    // duration. Detected by comparing THIS phase's own declared requirement
    // (not the merged session-wide one) against whether `frame.current` is
    // actually populated: if this phase didn't ask for `texture` but a
    // texture showed up anyway, it was promoted by its sibling.
    const ownRequirements = activePhase.getRequirementsForPhase(phase, this._environment.context);

    if (frame.current !== null && ownRequirements.currentFrame !== 'texture') {
      const bounds = context.screenView.getBounds();
      this._identitySprite.texture = frame.current;
      this._identitySprite.width = bounds.right - bounds.left;
      this._identitySprite.height = bounds.bottom - bounds.top;
      this._identitySprite.x = 0;
      this._identitySprite.y = 0;
      this._identitySprite.tint.a = 1;
      context.render(this._identitySprite, { view: context.screenView });
    }

    const progress = activePhase.duration === 0 ? 1 : Math.min(1, this._elapsed / activePhase.duration);
    const easedProgress = activePhase.easing(progress);
    const presence = phase === 'enter' ? easedProgress : 1 - easedProgress;

    activePhase.runPhase(phase, { phase, progress, easedProgress, presence, frame, rendering: context }, activePhaseState);
  }

  public destroy(): void {
    // Owns `_identitySprite`, but it only references pooled textures
    // (Director-owned) and is never attached to a scene graph - dropping the
    // session's own reference is enough for GC to reclaim it, no explicit
    // Sprite.destroy() needed here.
    //
    // The two phase states are separate objects even when both phases are the
    // same instance (each side got its own `_createPhaseStateForSession()`
    // call), so both are released. The flag keeps a redundant `destroy()` from
    // handing an author's `destroyPhaseState()` an already-released state.
    if (this._phaseStateDestroyed) {
      return;
    }

    this._phaseStateDestroyed = true;

    // The enter state is released even when the exit disposer throws.
    try {
      this._exitPhase._destroyPhaseStateForSession(this._exitPhaseState);
    } finally {
      this._enterPhase._destroyPhaseStateForSession(this._enterPhaseState);
    }
  }
}

/**
 * Compose two independently-authored {@link PhasedSceneTransition}
 * instances into one {@link SceneTransition}: `exit`'s `exit()` phase runs
 * first, then `enter`'s `enter()` phase, sharing one session and one
 * atomic commit (this contrasts with Excalibur's independently-
 * animated `in`/`out` entities - this is *not* that). Session-wide
 * requirements are resolved by the Director-facing `getRequirementsForPhase()`
 * wrapper on each instance, then merged - never via the
 * `protected` `getPhaseRequirements()` hook directly.
 */
export const composePhasedSceneTransition = (
  exit: PhasedSceneTransition<unknown>,
  enter: PhasedSceneTransition<unknown>,
): SceneTransition => new ComposedPhasedSceneTransition(exit, enter);

class ComposedPhasedSceneTransition extends SceneTransition {
  public constructor(
    private readonly _exitPhase: PhasedSceneTransition<unknown>,
    private readonly _enterPhase: PhasedSceneTransition<unknown>,
  ) {
    super();
  }

  public getRequirements(context: SceneTransitionContext): SceneTransitionRequirements {
    return mergeSceneTransitionRequirements(
      this._exitPhase.getRequirementsForPhase('exit', context),
      this._enterPhase.getRequirementsForPhase('enter', context),
    );
  }

  protected override createSession(environment: SceneTransitionEnvironment): SceneTransitionSession {
    return new PhasedSceneTransitionSession(this._exitPhase, this._enterPhase, environment);
  }
}

/**
 * Concrete, fully-inert {@link PhasedSceneTransition} - requirements
 * `{ outgoingFrame: 'none', currentFrame: 'none' }` (the weakest possible
 * on both axes, so it never wins {@link mergeSceneTransitionRequirements}),
 * `enter()`/`exit()` left as the inherited no-ops. Fills whichever side of
 * a `{ enter, exit }` selection is omitted - the union type
 * requires at least one of `{ enter, exit }`, never both, so the other
 * side needs a real (if inert) instance to compose against.
 */
class NoOpPhasedSceneTransition extends PhasedSceneTransition {
  protected getPhaseRequirements(): SceneTransitionPhaseRequirements {
    return { outgoingFrame: 'none', currentFrame: 'none' };
  }
}

const noOpPhasedSceneTransition = new NoOpPhasedSceneTransition({ duration: seconds(0) });

/**
 * Resolve an optional `{ enter, exit }` pair (either side may be omitted -
 * see {@link NoOpPhasedSceneTransition}) into one composed
 * {@link SceneTransition}, ready to hand to {@link SceneTransition.beginSession}.
 */
export const resolvePhasedSelection = (
  exit: PhasedSceneTransition<unknown> | undefined,
  enter: PhasedSceneTransition<unknown> | undefined,
): SceneTransition => composePhasedSceneTransition(exit ?? noOpPhasedSceneTransition, enter ?? noOpPhasedSceneTransition);
