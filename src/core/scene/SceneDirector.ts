import type { Application } from '#core/Application';
import type { FrameBudget } from '#core/FrameBudget';
import { logger } from '#core/Logger';
import { Signal } from '#core/Signal';
import type { Seconds } from '#core/units';
import type { RenderingContext } from '#rendering/RenderingContext';
import type { RenderTexture } from '#rendering/texture/RenderTexture';
import type { ColorTextureFormat } from '#rendering/types';

import { DirectorTransitionEnvironment } from './DirectorTransitionEnvironment';
import { prepareSceneScope } from './prepareSceneScope';
import { Scene } from './Scene';
import { SceneTransitionLifecycleError } from './sceneErrors';
import {
  AmbiguousSceneInstanceError,
  ConcurrentSceneNavigationError,
  RetainedSceneConflictError,
  RetainedSceneNotFoundError,
  SceneInstanceNotFoundError,
  SceneNavigationAbortedError,
  UnregisteredSceneError,
} from './sceneErrors';
import { SceneNavigationTransaction } from './SceneNavigationTransaction';
import { SceneScope } from './SceneScope';
import { SceneState } from './SceneState';
import type {
  SceneTransition,
  SceneTransitionContext,
  SceneTransitionFrame,
  SceneTransitionRequirements,
  SceneTransitionSession,
} from './SceneTransition';
import { resolveSceneTransitionSelection } from './sceneTransitionResolution';
import {
  type AnySceneConstructor,
  type ChangeSceneArgs,
  type ChangeSceneOptions,
  type InferSceneData,
  type NavigableSceneConstructor,
  type PreloadArgs,
  type RegistryKeyOf,
  resolvePreloadArgs,
  type RestoreSceneOptions,
  type SceneInstanceKind,
  type SceneRegistryIndex,
  type SceneRegistryShape,
  type UnloadOptions,
  validateSceneRegistry,
} from './sceneTypes';

export { SceneTransitionLifecycleError } from './sceneErrors';
export {
  AmbiguousSceneInstanceError,
  ConcurrentSceneNavigationError,
  RetainedSceneConflictError,
  RetainedSceneNotFoundError,
  SceneInstanceNotFoundError,
} from './sceneErrors';
export type {
  SceneTransitionContext,
  SceneTransitionEnvironment,
  SceneTransitionFrame,
  SceneTransitionOperation,
  SceneTransitionRequirements,
  SceneTransitionSession,
} from './SceneTransition';
export { SceneTransition } from './SceneTransition';
export type { ChangeSceneOptions, RestoreSceneOptions, SceneInstanceKind, UnloadOptions } from './sceneTypes';

type PreloadStatus = 'loading' | 'ready' | 'claimed' | 'cancelling';

/** Internal `_preloaded` entry - a small internal-only interface colocated with the class that uses it. */
interface PreloadEntry {
  readonly scope: SceneScope;
  readonly data: unknown;
  readonly ready: Promise<void>;
  status: PreloadStatus;
}

/** @internal Result of driving one transition session to its exit point. */
type SceneTransitionOutcome = { readonly ok: true; readonly error?: undefined } | { readonly ok: false; readonly error: unknown };

/** @internal Render resources provisioned for one transition session, released on every exit path. */
interface TransitionResources {
  readonly outgoingSnapshot: RenderTexture | null;
  readonly currentTexture: RenderTexture | null;
  readonly release: () => void;
}

/**
 * Single-active-scene controller owned by {@link Application}. Holds at most one
 * active {@link Scene} (the current "screen"); {@link SceneDirector.change}
 * switches to a new scene - ending the previous one permanently - with an
 * optional {@link SceneTransition}.
 *
 * The `Registry` generic (inferred from `ApplicationOptions.scenes`)
 * types the scene registry passed at construction. This class stores
 * it bidirectionally (`byConstructor`/`byKey`) - `byConstructor` backs
 * constructor-target registration/diagnostics checks, `byKey` backs
 * key-based navigation (`change`/`restore` given a registered string key
 * instead of a constructor).
 *
 * There is no scene stack: overlays, HUDs and pause menus belong on
 * {@link Scene.ui} (the screen-fixed UI layer). Each activation is owned
 * internally by a `SceneScope`, which attaches the scene's facilities, gates
 * per-frame dispatch by {@link SceneState}, and runs teardown in the
 * normative order; `SceneDirector` itself only tracks which scope is active
 * and drives the transition machinery.
 *
 * Per-frame dispatch is split into entry points called by
 * {@link Application.update} in normative order: {@link SceneDirector.fixedUpdate}
 * (zero or more times), {@link SceneDirector.update}, then
 * {@link SceneDirector.draw}. An active {@link SceneTransitionSession} is
 * driven separately each frame via {@link SceneDirector._updateTransition}
 * and {@link SceneDirector._renderTransition}, composited above or below the
 * app draw systems depending on the session's `placement`.
 */
export class SceneDirector<Registry extends SceneRegistryShape<Registry> = {}> {
  private readonly _app: Application;
  private readonly _registry: SceneRegistryIndex;
  private _activeScope: SceneScope | null = null;
  private _activeScopeTarget: AnySceneConstructor | null = null;
  private readonly _retained = new Map<AnySceneConstructor, SceneScope>();
  private readonly _preloaded = new Map<AnySceneConstructor, PreloadEntry>();
  private _activeSession: SceneTransitionSession | null = null;
  private _activeEnvironment: DirectorTransitionEnvironment | null = null;
  private _sessionAction: (() => Promise<void>) | null = null;
  private _sessionSettle: ((outcome: SceneTransitionOutcome) => void) | null = null;
  private _sessionCommitStarted = false;
  /**
   * The teardown the CURRENT navigation must await before its own promise
   * resolves - one navigation's view, deliberately overwritten by the next
   * one. Never the answer to "is any scene still tearing down?"; that is
   * `_pendingTeardowns` below.
   */
  private _pendingOutgoingTeardown: Promise<void> | null = null;
  /**
   * EVERY scene teardown this Director has started that has not settled yet -
   * `change()`/`restore()`'s outgoing scope, `_clearScene()`'s discard, and
   * `_stopAndClearActiveScene()`'s, and explicit `unload()` calls for parked
   * scenes. Entries remove themselves as they settle.
   *
   * Separate from `_pendingOutgoingTeardown` because the two answer different
   * questions, and conflating them is a bug: a navigation that commits while
   * an earlier teardown is still running overwrites the single handle (with
   * `Promise.resolve()` when it has no outgoing scope of its own), which
   * would leave {@link SceneDirector._dispose} - and therefore
   * `Application.destroy()` - no longer waiting for a `Scene.unload()` that
   * is still running against the very systems it is about to destroy.
   * Folding into the single handle instead would fix that at the cost of
   * making an ordinary `change()` wait on an unrelated, possibly
   * never-settling teardown, so the two are tracked apart.
   */
  private readonly _pendingTeardowns = new Set<Promise<unknown>>();
  private _sessionResources: TransitionResources | null = null;
  private _inputGateDepth = 0;
  private _navigationInFlight = false;
  /**
   * The navigation currently in flight, or `null` while none is. Published so
   * {@link SceneDirector._dispose} can wait for it the way it already waits
   * for a preload's `ready`: aborting a navigation invalidates its generation
   * but does not stop the incoming scene's `load()`/`init()` from running, nor
   * the race-guard disposal that follows them.
   */
  private _pendingNavigation: Promise<void> | null = null;
  /**
   * The incoming scene of the navigation currently inside its asynchronous
   * preparation window, or `null` outside it. Held so
   * {@link SceneDirector._abortInFlightNavigation} can abort its
   * {@link Scene.lifecycleSignal}: invalidating the generation only makes the
   * navigation's RESULT unusable, while a cooperative `load()` needs the
   * signal to stop awaiting at all - and until it settles,
   * {@link SceneDirector._dispose} is still waiting for it.
   */
  private _preparingScene: Scene | null = null;
  private _navigationGeneration = 0;
  private _destroyed = false;
  private _frameOpen = false;
  /** The scope whose frame window is open - not necessarily the active one by the time the frame closes. */
  private _frameScope: SceneScope | null = null;
  private _frameBoundary: { readonly reached: Promise<void>; readonly release: () => void } | null = null;

  /** Fires whenever the active scene changes (set or clear). Payload is the new scene, or `null` when cleared. */
  public readonly onChangeScene = new Signal<[Scene | null]>();
  /** Fires after a scene's `init` resolves and it becomes active. */
  public readonly onStartScene = new Signal<[Scene]>();
  /** Fires once per frame for the active scene after its `update` ran. */
  public readonly onUpdateScene = new Signal<[Scene]>();
  /** Fires just before a scene is unloaded (`unload` then `destroy`). */
  public readonly onStopScene = new Signal<[Scene]>();
  /**
   * Fires after `pause()` actually sets the active scene's `paused` flag.
   * Pure observation: a throwing listener is reported through
   * {@link Application.onError} and never propagates back out of `pause()`,
   * which has already applied the pause policy by then.
   */
  public readonly onPause = new Signal<[Scene]>();
  /**
   * Fires after `resume()` actually clears the active scene's `paused` flag.
   * Same error contract as {@link SceneDirector.onPause}.
   */
  public readonly onResume = new Signal<[Scene]>();
  /**
   * Fires whenever a scene's {@link SceneState} changes, as
   * `(previous, next, scene)` - every edge in the state graph, including
   * `Preparing` → `Ready`, `Ready` → `Active`, and the terminal
   * `Destroying` → `Destroyed` teardown, not just pause/resume/retention.
   * Pure observation: a throwing listener is reported through
   * {@link Application.onError} and never aborts the transition or blocks
   * the remaining listeners.
   */
  public readonly onStateChange = new Signal<[SceneState, SceneState, Scene]>();

  // Relies on class field initializers running top-to-bottom in declaration
  // order - `_retained`/`onStopScene`/`onStateChange` above are already
  // assigned by the time this initializer runs.
  private readonly _navigation = new SceneNavigationTransaction(this._retained, this.onStopScene, this.onStateChange, error =>
    this._reportLifecycleError(error),
  );

  public constructor(app: Application, scenes?: Registry) {
    this._app = app;
    this._registry = validateSceneRegistry(scenes, Scene);
  }

  /** The active scene, or `null` when none is set. Read-only - see {@link SceneDirector.change} to change it. */
  public get currentScene(): Scene | null {
    return (this._activeScope?.scene as Scene | undefined) ?? null;
  }

  /**
   * Return the current scene when it is an instance of `constructor`, otherwise
   * `null`. Subclasses match through `instanceof`; preloaded and retained scenes
   * are not searched. The returned instance is borrowed, with the same lifetime
   * and availability as {@link currentScene}.
   */
  public current<C extends AnySceneConstructor & NavigableSceneConstructor<Registry>>(constructor: C): InstanceType<C> | null {
    const scene = this.currentScene;

    return scene instanceof constructor ? (scene as InstanceType<C>) : null;
  }

  /** The active scene's current {@link SceneState}, or `null` when no scene is active. */
  public get state(): SceneState | null {
    return this._activeScope?.state ?? null;
  }

  /** `true` while the active scene is paused, or `false` when no scene is active. See {@link SceneDirector.pause}/{@link SceneDirector.resume}. */
  public get paused(): boolean {
    return this._activeScope?.paused ?? false;
  }

  /**
   * @internal `true` while a {@link SceneTransitionSession} is in flight -
   * used by {@link SceneInputs} (`when` policy) and {@link InteractionSystem}
   * to suppress scene input/interaction dispatch for the transition's
   * duration, regardless of `when: 'always'`. A
   * `change()` call with no `transition` option never opens this gate.
   */
  public get _transitionGateOpen(): boolean {
    return this._inputGateDepth > 0;
  }

  /**
   * @internal `true` once the scene the current frame was opened for has
   * stopped being the active one - which, with navigation committing at the
   * frame boundary, only an {@link Application.stop} from inside the frame
   * does. Its nodes stay registered until its asynchronous teardown reaches
   * them, so {@link InteractionSystem} must not route the rest of the frame
   * to them.
   */
  public get _frameSceneEnded(): boolean {
    return this._frameScope !== null && this._frameScope !== this._activeScope;
  }

  /**
   * Switch to a fresh instance of `target` (a registered key or a
   * constructor), ending the previously active scene permanently - unless
   * `options.suspendCurrent` is set, in which case the outgoing scene is
   * suspended and retained (keyed by its constructor) for a later
   * {@link SceneDirector.restore} call instead. Ordinary switching always
   * creates a fresh instance. The new scene completes
   * `load()`+`init()` while the outgoing scene is still fully live and
   * driving frames; the switch itself is then atomic:
   * once the incoming scope has been prepared, nothing past that point can
   * fail or roll back - the outgoing scope is suspended or torn down and
   * the incoming scope activated as one uninterruptible step, and the
   * returned promise additionally waits for the outgoing scope's permanent
   * teardown to fully settle (skipped when `suspendCurrent` is set, since
   * there is nothing to tear down).
   *
   * The switch never lands inside a running frame. Requested while a frame is
   * being dispatched - from a scene hook, a behaviour, a system, an input
   * signal or a transition session - it commits once that frame has
   * finished: the outgoing scene completes the frame it started, and the
   * incoming scene first takes part in the next one.
   *
   * An optional `transition` (see {@link ChangeSceneOptions.transition}) drives
   * the switch through a {@link SceneTransitionSession}: the atomic commit
   * boundary is deferred until the session requests it via
   * `environment.commit()`, and the returned promise resolves only once the
   * session finishes. With no `transition` - and no registry-level default
   * for the target - the switch runs the direct fast path.
   *
   * Rejects with {@link ConcurrentSceneNavigationError} when another
   * navigation is already in flight (dev and production builds - no
   * queueing); with {@link UnregisteredSceneError} (dev
   * builds for a constructor target, every build for an unresolvable
   * registry key) when `target` is not present in
   * `ApplicationOptions.scenes`; with {@link RetainedSceneConflictError}
   * when `target` already has a retained instance (restore or unload it
   * first); with {@link SceneNavigationAbortedError} when the application
   * stops or is destroyed before the switch commits, or was already being
   * destroyed when this was called.
   */
  public async change<K extends RegistryKeyOf<Registry>>(target: K, ...args: ChangeSceneArgs<InferSceneData<Registry[K]>>): Promise<this>;
  public async change<C extends NavigableSceneConstructor<Registry>>(target: C, ...args: ChangeSceneArgs<InferSceneData<C>>): Promise<this>;
  public async change(target: AnySceneConstructor | string, ...args: readonly unknown[]): Promise<this> {
    const options = ((args[0] as ChangeSceneOptions<unknown> | undefined) ?? {}) as ChangeSceneOptions<unknown>;
    const data = (options as { data?: unknown }).data;

    await this._runWithNavigation(async () => {
      // Resolved inside the navigation lock, deliberately - this preserves
      // the existing check order (concurrent-navigation guard first, then
      // target validation) for both a bad key and an unregistered
      // constructor alike, rather than only for the latter.
      const resolvedTarget = this._resolveNavigationTarget(target);

      if (__DEV__ && !this._registry.byConstructor.has(resolvedTarget)) {
        throw new UnregisteredSceneError(resolvedTarget.name, [...this._registry.byConstructor.values()]);
      }

      if (this._retained.has(resolvedTarget)) {
        throw new RetainedSceneConflictError(resolvedTarget.name);
      }

      // Synchronous, before-first-await claim of a matching `_preloaded`
      // entry (Object.is() on the activation data) - mirrors restore()'s
      // eager claim-before-await pattern for `_retained`. A claimed-but-
      // uncommitted entry that never reaches the commit boundary below goes
      // back into `_preloaded` as `ready` rather than being destroyed
      // - see the `catch` on the transitioned action below, which is
      // reachable via the frame-loop abort (`_abortInFlightNavigation`).
      const preloadEntry = this._preloaded.get(resolvedTarget);
      const claimedEntry =
        preloadEntry !== undefined && preloadEntry.status !== 'cancelling' && Object.is(preloadEntry.data, data) ? preloadEntry : null;

      if (claimedEntry !== null) {
        this._preloaded.delete(resolvedTarget);
        claimedEntry.status = 'claimed';
      }

      const context: SceneTransitionContext = {
        operation: 'change',
        hasOutgoingScene: this._activeScope !== null,
        hasIncomingScene: true,
      };

      // Flipped `true` the instant the atomic switch begins consuming the
      // claim (before its `await`). Distinguishes "the claim was never
      // reached - a pre-commit session abort settled the navigation before
      // `commitSwitch` ran" (restore the claim) from "`commitSwitch`
      // already started - it now owns the claimed scope's fate itself,
      // whether it goes on to commit, fail preparation, or bail on the
      // race guard below". The catch must never touch a claim `commitSwitch`
      // has taken over.
      let commitStarted = false;

      // The atomic switch. Invoked directly on
      // the direct fast path, or by the transition session once it calls
      // `environment.commit()`. `_prepareScene`/`_awaitClaimedPreload` runs
      // inside here, so a transitioned navigation only prepares the incoming
      // scope at commit time; nothing past prepare can fail or roll back.
      const commitSwitch = async (): Promise<void> => {
        commitStarted = true;

        // Captured before the prepare `await`: the session driving this
        // commit, or `null` on the direct fast path (no session at all).
        const sessionAtStart = this._activeSession;
        const generationAtStart = this._navigationGeneration;
        const scene = claimedEntry !== null ? (claimedEntry.scope.scene as Scene) : new resolvedTarget();

        // Published only for the duration of the prepare `await`, and only
        // from inside `commitSwitch`: from here on this scope is committed,
        // cancelled before init(), or discarded by the race guard below, never
        // handed back to
        // `_preloaded`, so aborting its lifecycle can never strand a scope
        // that goes on to live.
        this._preparingScene = scene;

        let newScope: SceneScope | null;

        try {
          if (claimedEntry !== null) {
            this._activeEnvironment?._watchLoadingProgress(claimedEntry.scope.loader);
          }

          newScope = claimedEntry !== null ? await this._awaitClaimedPreload(claimedEntry) : await this._prepareScene(scene, data);
        } finally {
          if (this._preparingScene === scene) {
            this._preparingScene = null;
          }
        }

        // Cancelled before init() and already torn down. The abort that
        // cancelled it has already rejected a transitioned navigation through
        // its session, as for the race guard below; a direct navigation, or a
        // session somehow still waiting on this commit, rejects here.
        if (newScope === null) {
          if (sessionAtStart === null || this._activeSession === sessionAtStart) {
            throw new SceneNavigationAbortedError();
          }

          return;
        }

        // Concurrency guard, combining TWO checks - neither subsumes the
        // other:
        //   - The generation term catches an abort routed through
        //     `_abortInFlightNavigation` (the only caller that bumps
        //     `_navigationGeneration`), including a direct (non-transitioned)
        //     commit that previously had no abort checkpoint at all.
        //   - The session-identity term catches a session that self-terminated
        //     DURING this async prepare window WITHOUT going through
        //     `_abortInFlightNavigation` - i.e. `session.update()`/`render()`
        //     threw, or the session reported `done` before commit. Those paths
        //     call `_finishActiveSession` directly (clearing `_activeSession`
        //     and rejecting the navigation) but do NOT bump the generation, so
        //     the generation term alone would miss them and let this closure
        //     mutate `_activeScope`/dispatch signals for an already-rejected
        //     navigation.
        if (this._navigationGeneration !== generationAtStart || (sessionAtStart !== null && this._activeSession !== sessionAtStart)) {
          // Guarded (unlike the commit path below, which lets a genuine
          // failure propagate to _performSessionCommit's catch): this
          // disposal runs for a navigation that has already settled - its
          // session (if any) was aborted moments ago, so _finishActiveSession's
          // `session === null` guard makes any catch further up a no-op,
          // silently dropping the error instead of surfacing it. Report it
          // through the same error pipeline every other guarded disposal in
          // this file uses instead.
          try {
            await this._disposeScene(newScope, { dispatchStopScene: false });
          } catch (error) {
            this._reportFailure('SceneDirector.change() failed to dispose a Ready scope discarded by the navigation race guard.', error);
          }

          if (sessionAtStart === null) {
            // Direct (non-transitioned) navigation - nothing else will
            // reject change()'s own promise on abort (a session-driven
            // commit's rejection instead comes from the session's own
            // outer promise via `_finishActiveSession`), so this bail must
            // throw itself.
            throw new SceneNavigationAbortedError();
          }

          return;
        }

        const previousScope = this._activeScope;
        const previousTarget = this._activeScopeTarget;
        const outgoing = previousScope === null ? null : { scope: previousScope, target: previousTarget! };
        const { pendingStopScene } = this._navigation.prepareOutgoingDisposition(outgoing, options.suspendCurrent ?? false);

        this._activeScope = newScope;
        this._activeScopeTarget = resolvedTarget;
        newScope.activate();

        this.onChangeScene.dispatchIsolated(error => this._reportLifecycleError(error), scene as Scene);
        this.onStartScene.dispatchIsolated(error => this._reportLifecycleError(error), scene as Scene);

        // Not rollback-able. `onStopScene` fires
        // here - after the incoming scope is fully live - and ONLY THEN does
        // outgoing teardown actually start; it settles in the background
        // while the session keeps playing, and the navigation awaits it last
        // via `_awaitPendingOutgoingTeardown`.
        this._navigation.dispatchStopScene(pendingStopScene);
        this._pendingOutgoingTeardown = this._trackTeardown(this._navigation.beginOutgoingTeardown(pendingStopScene));
      };

      const resolvedTransition = resolveSceneTransitionSelection(
        'change',
        options.transition,
        this._registry.defaultTransitions.get(resolvedTarget),
      );

      try {
        await (resolvedTransition === null ? commitSwitch() : this._runTransitionedAction(commitSwitch, context, resolvedTransition));
        await this._awaitPendingOutgoingTeardown();
      } catch (error) {
        // Pre-commit abort restoration, mirroring restore()'s
        // `_retained` restoration. Only when `commitSwitch` never started:
        // once it has, it owns the claimed scope (commit, prepare-failure
        // cleanup, or the generation-mismatch bail above all handle it), and
        // re-adding a consumed/destroyed scope here would corrupt `_preloaded`.
        //
        // Even when `commitSwitch` never started, only restore the claim if
        // nothing newer has since claimed this slot (a fresh `preload()` call
        // for the same target, registered while this one was in flight) and
        // the Director itself is not mid-`_dispose()` (which will tear
        // `_preloaded` down itself - resurrecting a claim here would leak it
        // past that teardown).
        if (!commitStarted && claimedEntry !== null) {
          if (!this._destroyed && !this._preloaded.has(resolvedTarget)) {
            claimedEntry.status = 'ready';
            this._preloaded.set(resolvedTarget, claimedEntry);
          } else {
            // The claimed preload may still be inside load(): cancel it like
            // any other discarded preload and tear it down once its
            // preparation settles, never concurrently with it. Tracked, so
            // a `_dispose()` already under way waits for it.
            const entry = claimedEntry;

            this._beginPreloadCancellation(entry);
            void this._trackTeardown(
              entry.ready
                .then(
                  () => this._disposeScene(entry.scope, { dispatchStopScene: false }),
                  () => {
                    // prepare() failed - _runPreloadPrepare() already ran the
                    // failed-preparation cleanup.
                  },
                )
                .catch((disposeError: unknown) => {
                  this._reportFailure(
                    'SceneDirector.change() failed to dispose an aborted claimed preload that could not be restored.',
                    disposeError,
                  );
                }),
            );
          }
        }

        throw error;
      }
    });

    return this;
  }

  /**
   * @internal Clear the active scene (if any) without activating a new one,
   * as an ordinary navigation - it takes the navigation lock and therefore
   * rejects with {@link ConcurrentSceneNavigationError} while another
   * navigation is in flight. Used by {@link SceneDirector.unload}'s
   * active-scope match, where an explicit `transition` drives a full
   * {@link SceneTransitionSession} (operation `'unload'`,
   * `hasIncomingScene: false` - the discard has no scene to enter). Never
   * part of the public navigation surface itself (navigation always targets a
   * registered constructor).
   *
   * Not the path a shutdown takes: {@link Application.stop} goes through
   * {@link SceneDirector._stopAndClearActiveScene}, which is allowed to
   * interrupt an in-flight navigation instead of losing to it.
   */
  public async _clearScene(transition?: SceneTransition | null): Promise<this> {
    await this._runWithNavigation(async () => {
      const context: SceneTransitionContext = {
        operation: 'unload',
        hasOutgoingScene: this._activeScope !== null,
        hasIncomingScene: false,
      };

      const commitDiscard = (): Promise<void> => {
        const previousScope = this._activeScope;

        this._activeScope = null;
        this._activeScopeTarget = null;

        // onChangeScene fires before outgoing teardown starts (and therefore
        // before onStopScene, dispatched inside _disposeScene) - matches
        // change()/restore()'s order (new-scene signals before the outgoing
        // scope's), and _stopAndClearActiveScene()'s equivalent.
        this.onChangeScene.dispatchIsolated(error => this._reportLifecycleError(error), null);

        // Outgoing teardown backgrounds (same contract as change()/restore());
        // awaited last via `_awaitPendingOutgoingTeardown`.
        this._pendingOutgoingTeardown = previousScope !== null ? this._trackTeardown(this._disposeScene(previousScope)) : null;

        return Promise.resolve();
      };

      await (transition === undefined || transition === null
        ? this._commitAtFrameBoundary(commitDiscard)
        : this._runTransitionedAction(commitDiscard, context, transition));
      await this._awaitPendingOutgoingTeardown();
    });

    return this;
  }

  /**
   * @internal The one stop-and-clear operation behind {@link Application.stop}:
   * end whatever navigation is in flight and unload the active scene as a
   * single step, rather than as two steps racing each other across the
   * navigation lock.
   *
   * In order:
   *
   * 1. **Invalidate the navigation generation and abort any in-flight
   *    session** - {@link SceneDirector._abortInFlightNavigation} bumps
   *    `_navigationGeneration` unconditionally and, when a
   *    {@link SceneTransitionSession} is in flight, settles that navigation's
   *    outer promise synchronously. The generation bump is what makes this
   *    safe for a navigation that has NO session to abort (a plain
   *    `change()`/`restore()`, or a transitioned one still awaiting its
   *    incoming scene's `load()`/`init()`): when its `commitSwitch` resumes
   *    it sees the generation moved and bails at its own race guard instead
   *    of committing on top of the scene this call is about to clear.
   * 2. **Clear and destroy the active scope, unconditionally** - deliberately
   *    NOT through {@link SceneDirector._clearScene}: that routes through
   *    {@link SceneDirector._runWithNavigation}, and an interrupted
   *    navigation still holds `_navigationInFlight` (its own
   *    `_runWithNavigation` wrapper only releases it once its rejection has
   *    propagated back up through `await`/`catch`, several microtask turns
   *    later - and for a navigation stuck in a pending `load()`, not at all).
   *    Taking the lock here would reject with
   *    {@link ConcurrentSceneNavigationError} and leave the scene standing,
   *    which is exactly what a stop must not do. A stop is allowed to
   *    interrupt a navigation; that is the point of it.
   *
   * Bypassing the lock is safe precisely because of step 1: the interrupted
   * navigation can no longer mutate `_activeScope` unnoticed - either its
   * `commitSwitch` never started (nothing left to run for it), or it started
   * and is still asynchronously preparing, in which case its race guard sees
   * the bumped generation (and, for a session-driven commit, the cleared
   * session) when it resumes and bails without touching `_activeScope`.
   *
   * The disposal is registered in `_pendingTeardowns`, so
   * {@link SceneDirector._dispose} waits for it before letting any other
   * system be torn down. Callers of this operation are typically
   * fire-and-forget ({@link Application.stop} does not await it), so without
   * that registration a `destroy()` following close behind a `stop()` would
   * start destroying the loader, rendering context, audio system and backend
   * while the scene's own async `unload()` was still running against them.
   *
   * No-op on the scene side when no scene is active. Failure semantics stay
   * honest: the "someone else is navigating" rejection is gone, but a scene's
   * own throwing `unload()`/`destroy()` still rejects this promise.
   */
  public async _stopAndClearActiveScene(reason: Error): Promise<void> {
    this._abortInFlightNavigation(reason);

    const previousScope = this._activeScope;

    if (previousScope === null) {
      return;
    }

    this._activeScope = null;
    this._activeScopeTarget = null;

    this.onChangeScene.dispatchIsolated(error => this._reportLifecycleError(error), null);

    // `_pendingOutgoingTeardown` is deliberately NOT touched: it belongs to
    // whatever navigation this stop just interrupted, and that navigation's
    // own teardown is already tracked in its own right.
    await this._trackTeardown(this._disposeScene(previousScope));
  }

  /**
   * Reactivate a scene previously retained via
   * `change(..., { suspendCurrent: true })` or
   * `restore(..., { suspendCurrent: true })` - the same instance, returned
   * to whichever of `Active`/`Paused` it had before suspension. `load()`/
   * `init()` do not run again. Shares the same atomic
   * commit boundary and optional {@link SceneTransition} behavior as
   * {@link SceneDirector.change} - see its doc comment for the exact
   * guarantee. Called outside a frame without a transition, the switch has
   * happened by the time this returns; called while a frame is being
   * dispatched, it waits for that frame to finish, like every other
   * navigation.
   *
   * Rejects with {@link ConcurrentSceneNavigationError} when another
   * navigation is already in flight; with {@link RetainedSceneNotFoundError}
   * when `target` has no retained instance; with
   * {@link SceneNavigationAbortedError} under the same conditions as
   * {@link SceneDirector.change}.
   */
  public async restore<K extends RegistryKeyOf<Registry>>(target: K, options?: RestoreSceneOptions): Promise<this>;
  public async restore<C extends NavigableSceneConstructor<Registry>>(target: C, options?: RestoreSceneOptions): Promise<this>;
  public async restore(target: AnySceneConstructor | string, options: RestoreSceneOptions = {}): Promise<this> {
    const resolvedTarget = this._resolveNavigationTarget(target);
    const retainedScope = this._retained.get(resolvedTarget);

    if (retainedScope === undefined) {
      throw new RetainedSceneNotFoundError(resolvedTarget.name);
    }

    // Left in `_retained` for the teardown in flight to end; claimed now, it
    // could only be handed back after that teardown has already read it.
    if (this._destroyed) {
      throw new SceneNavigationAbortedError();
    }

    // Eager, synchronous claim: removed from `_retained` before any `await`
    // so a concurrent restore(target)/unload(target) call targeting
    // the same constructor can never also see it.
    this._retained.delete(resolvedTarget);

    // Flipped `true` at the exact point `commitSwitch` mutates `_activeScope`
    // to `retainedScope` - mirrors `change()`'s local `commitStarted` flag
    // (see its doc comment). `_activeScope` identity alone can no longer
    // answer "did the switch commit?": `_stopAndClearActiveScene()`
    // (the single stop-and-clear step `Application.stop()` runs)
    // nulls `_activeScope` - and disposes the scope it held - from OUTSIDE
    // this method's own control flow, on a navigation that had already
    // committed. A local flag set only by this method's own commit path is
    // immune to that external mutation.
    let committed = false;

    try {
      await this._runWithNavigation(async () => {
        const context: SceneTransitionContext = {
          operation: 'restore',
          hasOutgoingScene: this._activeScope !== null,
          hasIncomingScene: true,
        };

        // Atomic commit boundary - restore() has no async prepare step, so
        // this reaches the commit point immediately (or as soon as a
        // transition session requests commit).
        const commitSwitch = (): Promise<void> => {
          const previousScope = this._activeScope;
          const previousTarget = this._activeScopeTarget;
          const outgoing = previousScope === null ? null : { scope: previousScope, target: previousTarget! };
          const { pendingStopScene } = this._navigation.prepareOutgoingDisposition(outgoing, options.suspendCurrent ?? false);
          const previousState = retainedScope.state;

          committed = true;
          this._activeScope = retainedScope;
          this._activeScopeTarget = resolvedTarget;
          retainedScope.restore();

          // Order per spec: Scene.onActivate (fired synchronously inside
          // retainedScope.restore() above) -> Director.onStateChange ->
          // Director.onChangeScene.
          this.onStateChange.dispatchIsolated(
            error => this._reportLifecycleError(error),
            previousState,
            retainedScope.state,
            retainedScope.scene as Scene,
          );
          this.onChangeScene.dispatchIsolated(error => this._reportLifecycleError(error), retainedScope.scene as Scene);

          this._navigation.dispatchStopScene(pendingStopScene);
          this._pendingOutgoingTeardown = this._trackTeardown(this._navigation.beginOutgoingTeardown(pendingStopScene));

          return Promise.resolve();
        };

        const resolvedTransition = resolveSceneTransitionSelection(
          'restore',
          options.transition,
          this._registry.defaultTransitions.get(resolvedTarget),
        );

        await (resolvedTransition === null
          ? this._commitAtFrameBoundary(commitSwitch)
          : this._runTransitionedAction(commitSwitch, context, resolvedTransition));
        await this._awaitPendingOutgoingTeardown();
      });
    } catch (error) {
      // Put the eager claim back into `_retained` - but only if the switch
      // never actually committed. A post-commit session failure (the
      // new scene stays live) means `retainedScope` is now legitimately
      // `_activeScope`; re-adding it here would make the same scope both
      // live and "retained". The common pre-commit path (a rejected
      // concurrent-navigation guard, or a pre-commit session abort) restores
      // it so a future restore()/unload() can still reach it. Checked via the
      // local `committed` flag, not `_activeScope` identity: an already-
      // committed switch can have its `_activeScope` externally nulled (and
      // the scope disposed) by `_stopAndClearActiveScene()` before
      // this catch runs - re-adding it here would put a disposed scope back
      // into `_retained` as if it were still reactivatable.
      // A director already tearing down has read `_retained` or is about to;
      // a scope handed back now could be missed, so it is ended here instead.
      if (!committed && this._destroyed) {
        void this._trackTeardown(this._disposeScene(retainedScope)).catch((disposeError: unknown) => {
          this._reportFailure(
            'SceneDirector.restore() failed to dispose a retained scene it could not hand back during teardown.',
            disposeError,
          );
        });
      } else if (!committed) {
        this._retained.set(resolvedTarget, retainedScope);
      }

      throw error;
    }

    return this;
  }

  /**
   * Transparently pre-warm a fresh instance of `target` into {@link SceneState.Ready}
   * - fully prepared (`load()` + `init()` complete), but never activated. A
   * later {@link SceneDirector.change} call for the same constructor with
   * `Object.is()`-matching data consumes it automatically, skipping `load()`/
   * `init()` entirely. Not exclusive of an active or retained instance of the
   * same constructor - preloading "the next `GameScene`" while a different
   * `GameScene` instance is currently playing, or already retained, is fully
   * supported.
   *
   * A racing second `preload()` call for the same constructor shares this
   * same in-flight preparation when its data matches (`Object.is()`); a call
   * with different data discards the stale entry (once its own preparation
   * settles) and starts a fresh one with the new data - the newest call's
   * data always wins, never silently ignored.
   *
   * A preparation discarded while its `load()` is still pending - by
   * {@link SceneDirector.unload}, a superseding call, or application teardown -
   * never runs `init()`, and the returned Promise still fulfils.
   *
   * Rejects with {@link UnregisteredSceneError} (dev builds) when `target` is
   * not present in `ApplicationOptions.scenes`; with
   * {@link SceneNavigationAbortedError} once the application is being
   * destroyed.
   */
  public async preload<C extends AnySceneConstructor>(target: C, ...args: PreloadArgs<InferSceneData<C>>): Promise<void> {
    // A scene prepared now would land in `_preloaded` after teardown has
    // already ended every entry there.
    if (this._destroyed) {
      throw new SceneNavigationAbortedError();
    }

    const { data } = resolvePreloadArgs(args);
    const existing = this._preloaded.get(target);

    if (existing !== undefined && existing.status !== 'cancelling') {
      if (Object.is(existing.data, data)) {
        return existing.ready;
      }

      this._preloaded.delete(target);
      this._discardStalePreload(existing);
    }

    if (__DEV__ && !this._registry.byConstructor.has(target)) {
      throw new UnregisteredSceneError(target.name, [...this._registry.byConstructor.values()]);
    }

    const scene = new target();
    const scope = new SceneScope(this._app, scene, (previous, next) =>
      this.onStateChange.dispatchIsolated(error => this._reportLifecycleError(error), previous, next, scene as Scene),
    );
    const entry = {
      scope,
      data,
      status: 'loading',
      ready: undefined,
    } as unknown as { scope: SceneScope; data: unknown; ready: Promise<void>; status: PreloadStatus };

    entry.ready = this._runPreloadPrepare(target, entry, scene as Scene, data);

    this._preloaded.set(target, entry);

    return entry.ready;
  }

  /**
   * Discard whatever is parked or active for `target`'s constructor - the
   * single, unified replacement for the removed `releaseScene()`. Checks
   * every candidate (active, retained, preloaded); when more than one
   * exists, `options.instance` must disambiguate which one - there is no
   * priority order. `options.transition` only materializes for an
   * active-scope match (a retained or preloaded match has nothing visible on
   * screen to transition, and always runs the direct, non-transitioned
   * teardown path). Discarding the active scene is a navigation: requested
   * while a frame is being dispatched, it takes effect once that frame has
   * finished, as described for {@link SceneDirector.change}.
   *
   * Returns `false` if nothing matched `target` at all. Rejects with
   * {@link AmbiguousSceneInstanceError} when `options.instance` is omitted
   * and more than one candidate exists; with {@link SceneInstanceNotFoundError}
   * when `options.instance` names a specific kind that doesn't exist for
   * `target`; with {@link SceneNavigationAbortedError} once application
   * destruction has begun.
   */
  public async unload<C extends AnySceneConstructor>(target: C, options: UnloadOptions = {}): Promise<boolean> {
    if (this._destroyed) {
      throw new SceneNavigationAbortedError();
    }

    const preloadEntry = this._preloaded.get(target);
    const candidates: SceneInstanceKind[] = [
      ...(this._activeScopeTarget === target ? (['active'] as const) : []),
      ...(this._retained.has(target) ? (['retained'] as const) : []),
      ...(preloadEntry !== undefined && preloadEntry.status !== 'cancelling' ? (['preloaded'] as const) : []),
    ];

    if (candidates.length === 0) {
      return false;
    }

    if (options.instance === undefined) {
      if (candidates.length > 1) {
        throw new AmbiguousSceneInstanceError(target.name, candidates);
      }

      return this._unloadInstance(target, candidates[0]!, options);
    }

    if (options.instance === 'all') {
      let unloadedAny = false;

      for (const kind of ['retained', 'preloaded', 'active'] as const) {
        if (!candidates.includes(kind)) {
          continue;
        }

        const unloaded = await this._unloadInstance(target, kind, options);

        unloadedAny = unloaded || unloadedAny;
      }

      return unloadedAny;
    }

    if (!candidates.includes(options.instance)) {
      throw new SceneInstanceNotFoundError(target.name, options.instance);
    }

    return this._unloadInstance(target, options.instance, options);
  }

  private async _unloadInstance(target: AnySceneConstructor, kind: SceneInstanceKind, options: UnloadOptions): Promise<boolean> {
    // An 'all' request can resume here after destruction began while its
    // previous instance was still unloading.
    if (this._destroyed) {
      throw new SceneNavigationAbortedError();
    }

    if (kind === 'retained') {
      const scope = this._retained.get(target);

      if (scope === undefined) {
        return false;
      }

      this._retained.delete(target);
      await this._trackTeardown(() => this._disposeScene(scope));

      return true;
    }

    if (kind === 'preloaded') {
      return this._trackTeardown(() => this._unloadPreloaded(target));
    }

    if (this._activeScopeTarget !== target) {
      return false;
    }

    // 'unload' never consults the registry default - resolveSceneTransitionSelection
    // enforces that internally regardless of what defaultTransitions holds for `target`.
    const resolvedTransition = resolveSceneTransitionSelection('unload', options.transition, this._registry.defaultTransitions.get(target));

    await this._clearScene(resolvedTransition);

    return true;
  }

  /**
   * Discard a `_preloaded` entry, racing an in-flight `preload()` safely:
   * marks the entry `cancelling` synchronously (so `preload()`'s own claim
   * check and `change()`'s claim check both skip it - see `preload()` and
   * `change()`'s claim step above), then waits for its `ready` to settle
   * before tearing anything down - `scope.destroy()` never runs
   * concurrently with an in-progress `prepare()`.
   */
  private async _unloadPreloaded(target: AnySceneConstructor): Promise<boolean> {
    const entry = this._preloaded.get(target);

    if (entry === undefined || entry.status === 'cancelling') {
      return false;
    }

    this._beginPreloadCancellation(entry);

    try {
      await entry.ready;
    } catch {
      // prepare() failed - _runPreloadPrepare() already ran the
      // failed-preparation cleanup and removed the entry. Nothing further to do.
      return true;
    }

    // prepare() settled. A scope that reached Ready gets the normal permanent
    // teardown, WITH unload() ("Ready-scope cleanup"), but WITHOUT
    // dispatching onStopScene (never activated). A preparation the
    // cancellation above caught before init() is already torn down, and
    // disposing it again is a no-op.
    if (this._preloaded.get(target) === entry) {
      this._preloaded.delete(target);
    }

    await this._disposeScene(entry.scope, { dispatchStopScene: false });

    return true;
  }

  /**
   * Pause the active scene. Its `fixedUpdate`/`update` stop running, but
   * `draw` keeps rendering - the canonical "pause menu drawn over a frozen
   * world" shape. A pause requested while the scene is inside a fixed step
   * or frame phase - from the scene, a behaviour, a scene system or a world
   * callback - lets that step or phase finish on the scene, its behaviours
   * and its systems, and stops everything after it; a pause requested before
   * the scene's first step of a frame prevents every step of that frame.
   * Tweens, sprite animations and audio voices tracked by the scene follow
   * their {@link SceneAvailability} `when` policy from the moment they are
   * created, without their own play/pause state being changed. Input and
   * interaction differ in their defaults: a {@link SceneInputs} binding stops
   * dispatching while paused unless given another `when`, while
   * {@link SceneInteraction.observe}/{@link SceneInteraction.scope} default to
   * `'always'`, and the scene's own root stays hit-testable - a pause menu
   * that must shield the world pushes its panel as a scope with
   * `when: 'paused'`.
   * This does not change {@link SceneDirector.state} - see
   * {@link SceneDirector.paused} instead. No-op (returns `false`) when no
   * scene is active, it is not currently `Active`, or it is already paused.
   */
  public pause(): boolean {
    const scope = this._activeScope;

    if (scope === null) {
      return false;
    }

    const changed = scope.pause();

    if (changed) {
      this.onPause.dispatchIsolated(error => this._reportLifecycleError(error), scope.scene as Scene);
    }

    return changed;
  }

  /**
   * Resume a paused scene, undoing {@link SceneDirector.pause}. No-op
   * (returns `false`) when no scene is active or it is not currently paused.
   */
  public resume(): boolean {
    const scope = this._activeScope;

    if (scope === null) {
      return false;
    }

    const changed = scope.resume();

    if (changed) {
      this.onResume.dispatchIsolated(error => this._reportLifecycleError(error), scope.scene as Scene);
    }

    return changed;
  }

  /**
   * Drive one fixed-timestep step on the active scene, gated by its
   * `SceneScope` state (only `Active` dispatches): the scene's
   * `fixedUpdate()` hook, then its systems' fixed-update phase. Called zero
   * or more times per frame by the {@link Application} loop, ahead of
   * {@link SceneDirector.update}. No drawing or transition advance happens
   * here - those are per-frame, not per fixed step.
   */
  public fixedUpdate(step: Seconds): this {
    this._activeScope?.fixedUpdate(step);

    return this;
  }

  /**
   * Frame-opening entry point called by {@link Application.update} ahead of
   * every other phase: runs the active scene's systems' `preFrame` phase,
   * gated by its `SceneScope` state.
   */
  public preFrame(delta: Seconds): this {
    this._activeScope?.preFrame(delta);

    return this;
  }

  /**
   * Frame-closing entry point called by {@link Application.update} once the
   * backend has flushed: runs the active scene's systems' `postFrame` phase,
   * gated by its `SceneScope` state. `budget` reports the frame's remaining
   * time - see {@link FrameBudget}.
   */
  public postFrame(delta: Seconds, budget: FrameBudget): this {
    this._activeScope?.postFrame(delta, budget);

    return this;
  }

  /**
   * Per-frame logic entry point called by {@link Application.update}, after
   * this frame's fixed steps: for the active scene, gated by its
   * `SceneScope` state, runs `update()` then its systems' update phase.
   * Dispatches {@link SceneDirector.onUpdateScene} whenever a scene is
   * active, regardless of state. Drawing is a separate call - see
   * {@link SceneDirector.draw}.
   */
  public update(delta: Seconds): this {
    const scope = this._activeScope;

    if (scope !== null) {
      scope.update(delta);
      this.onUpdateScene.dispatch(scope.scene as Scene);
    }

    return this;
  }

  /**
   * Draw entry point called by {@link Application.update}, after this
   * frame's {@link SceneDirector.update}: draws the active scene - gated by
   * its `SceneScope` state - then its systems' draw phase, then its
   * screen-fixed UI layer on top. No-op when no scene is active or the
   * active scope's state does not permit drawing. An active transition
   * session's own visual output is drawn separately - see
   * {@link SceneDirector._renderTransition}.
   *
   * When a session requested `currentFrame: 'texture'`, the active
   * scope's full render surface is redirected into the pooled offscreen
   * texture instead of straight to the canvas, so the session can composite
   * it itself.
   */
  public draw(context: RenderingContext): this {
    return this._drawSurface(context, true);
  }

  /** @internal Draws the frame's scene surface; Application composes screen UI after frame effects. */
  public _drawFrame(context: RenderingContext): this {
    return this._drawSurface(context, false);
  }

  private _drawSurface(context: RenderingContext, includeUI: boolean): this {
    const currentTexture = this._sessionResources?.currentTexture ?? null;

    if (currentTexture !== null) {
      if (this._activeScope !== null) {
        context._renderSurfaceInto(currentTexture, this._app.clearColor, () => this._activeScope?.draw(context, includeUI));
      }

      return this;
    }

    this._activeScope?.draw(context, includeUI);

    return this;
  }

  /**
   * @internal Advance the active {@link SceneTransitionSession}'s `update()`
   * by `delta`, then check whether it just requested commit or reported
   * `done`. Called once per frame by {@link Application.update}. No-op when
   * no session is active.
   */
  public _updateTransition(delta: Seconds): void {
    const session = this._activeSession;

    if (session === null) {
      return;
    }

    try {
      session.update(delta);
    } catch (error) {
      this._finishActiveSession({ ok: false, error });

      return;
    }

    this._checkCommitRequested();
    this._checkSessionDone();
  }

  /**
   * @internal Which render layer the active session's output composites
   * against, or `null` when no session is active. Read live every
   * frame by {@link Application.update} to decide draw order.
   */
  public _transitionPlacement(): 'scene' | 'screen' | null {
    const session = this._activeSession;

    if (session === null) {
      return null;
    }

    try {
      return session.placement;
    } catch (error) {
      this._finishActiveSession({ ok: false, error });

      return null;
    }
  }

  /**
   * @internal Render the active {@link SceneTransitionSession}'s own visual
   * output (not the scene itself - it does not share the render-surface the
   * scene draws to), then check whether it just requested commit or reported
   * `done`. No-op when no session is active. The {@link SceneTransitionFrame}
   * carries the provisioned resources: the one-time outgoing snapshot, and
   * the pooled "current" texture (only while there is a live scope to show).
   */
  public _renderTransition(context: RenderingContext): void {
    const session = this._activeSession;
    const environment = this._activeEnvironment;

    if (session === null || environment === null) {
      return;
    }

    const resources = this._sessionResources;
    const frame: SceneTransitionFrame = {
      outgoing: resources?.outgoingSnapshot ?? null,
      current: this._activeScope !== null ? (resources?.currentTexture ?? null) : null,
      committed: environment.committed,
    };

    try {
      session.render(context, frame);
    } catch (error) {
      this._finishActiveSession({ ok: false, error });

      return;
    }

    this._checkCommitRequested();
    this._checkSessionDone();
  }

  /**
   * @internal Opens the active scope's systems registry mutation-buffering
   * window for this frame - forwards to {@link SystemRegistry._beginFrame}.
   * No-op when no scene is active.
   */
  public _beginFrame(): void {
    this._frameOpen = true;
    this._frameScope = this._activeScope;
    this._frameScope?._beginFrame();
  }

  /**
   * @internal Closes the window {@link SceneDirector._beginFrame} opened, on
   * the scope it was opened on - even when that scope stopped being the
   * active one during the frame - then releases the navigation commits that
   * were requested while the frame was being dispatched.
   */
  public _endFrame(): void {
    // The frame stays open while the scope applies what it buffered: a
    // registry listener that navigates from there is still inside the frame.
    try {
      this._frameScope?._endFrame();
    } finally {
      const boundary = this._frameBoundary;

      this._frameOpen = false;
      this._frameScope = null;
      this._frameBoundary = null;
      boundary?.release();
    }
  }

  /**
   * The frame boundary a commit requested now has to wait for, or `null`
   * when no frame is being dispatched and the commit may run at once.
   */
  private _pendingFrameBoundary(): Promise<void> | null {
    if (!this._frameOpen) {
      return null;
    }

    if (this._frameBoundary === null) {
      let release!: () => void;
      const reached = new Promise<void>(resolve => {
        release = resolve;
      });

      this._frameBoundary = { reached, release };
    }

    return this._frameBoundary.reached;
  }

  /**
   * Run a direct (session-less) navigation's `commit` once no frame is being
   * dispatched. Requested mid-frame, the commit waits for that frame's
   * boundary, so the outgoing scene finishes the frame it started and the
   * incoming one first takes part in the next. A stop or teardown in the
   * same frame - before or after the request - ends the wait in
   * {@link SceneNavigationAbortedError} instead of a commit.
   */
  private async _commitAtFrameBoundary(commit: () => Promise<void>): Promise<void> {
    if (this._destroyed) {
      throw new SceneNavigationAbortedError();
    }

    const boundary = this._pendingFrameBoundary();

    if (boundary !== null) {
      const generation = this._navigationGeneration;

      await boundary;

      if (this._destroyed || this._navigationGeneration !== generation) {
        throw new SceneNavigationAbortedError();
      }
    }

    await commit();
  }

  /**
   * Tear down every owned resource: abort an in-flight transition session,
   * await any scene teardown already in flight, destroy the active scene,
   * destroy every retained scene, destroy every preloaded-but-never-consumed
   * scene, then destroy all Signals. Fires `_dispose()` (async teardown) and
   * returns immediately - errors are reported through the app error pipeline
   * rather than propagated, matching every other synchronous `destroy()` in
   * the engine. An async shutdown path that needs to know teardown has fully
   * finished may `await` {@link SceneDirector._dispose} directly instead of
   * calling this method.
   */
  public destroy(): void {
    void this._dispose();
  }

  /**
   * @internal Awaited teardown, in order: abort any in-flight transition
   * session (destroy it, reject its navigation) → await the navigation in
   * flight, if any, so an incoming scene still inside `load()` finishes its
   * own disposal before anything it depends on is released → await every scene teardown
   * already in flight (drained via {@link SceneDirector._awaitPendingTeardowns}
   * from the `_pendingTeardowns` set - a committed switch's outgoing scope,
   * or the scene a fire-and-forget {@link Application.stop} just cleared,
   * including its own async `unload()`) → destroy the active scope
   * (guarded, errors reported) → destroy every retained scope in reverse
   * insertion order (guarded, errors reported) → destroy every preloaded-
   * but-never-consumed scope in reverse insertion order (each entry marked
   * `cancelling` and awaited before disposal, guarded, errors reported,
   * `onStopScene` never dispatched since it was never activated) → destroy
   * every Signal. Signals are destroyed last so scene teardown (`unload()`,
   * `onStopScene` listeners) can still use them while it runs. Does not
   * participate in the `_navigationInFlight` guard - teardown must always
   * proceed regardless of any in-flight navigation.
   */
  public async _dispose(): Promise<void> {
    this._destroyed = true;

    // Every scene this director owns ends here, but their teardowns run one
    // after another and the application may abandon the queue at its grace
    // deadline. Aborting each signal only once its own teardown is reached
    // would leave the scenes behind a hanging `unload()` with live signals
    // forever, so all of them are told now.
    this._activeScope?.scene._abortLifecycle();

    for (const scope of this._retained.values()) {
      scope.scene._abortLifecycle();
    }

    for (const entry of this._preloaded.values()) {
      entry.scope.scene._abortLifecycle();
    }

    // Abort any in-flight transition session first, through the same public
    // entry point every frame-loop stop uses. A no-op when nothing is
    // in flight; otherwise `_finishActiveSession` owns the full synchronous
    // teardown (destroy the session, release `_sessionResources`, decrement
    // the input gate - each exactly once) and rejects the pending navigation.
    // A `commitSwitch()` still awaiting its incoming scene's prepare() when
    // this fires is now caught by that method's own race guard: it sees
    // the session gone and bails instead of mutating `_activeScope` behind us.
    this._abortInFlightNavigation(new SceneTransitionLifecycleError('aborted'));

    // Aborting a navigation invalidates its generation and aborts the
    // incoming scene's `lifecycleSignal`; its `load()` may still be inside an
    // await that ignores the signal, and once it settles the cancelled
    // preparation still runs that scope's failed-activation cleanup and
    // `destroy()`. Waiting for the whole run to settle is what keeps that
    // teardown from executing against a Loader, rendering context, audio
    // system and backend this disposal has already released. The rejection is
    // not this disposal's to observe - it belongs to whoever started the
    // navigation.
    const navigation = this._pendingNavigation;

    this._pendingNavigation = null;

    if (navigation !== null) {
      await navigation.catch(() => {});
    }

    // A prior committed switch's outgoing scope may still be tearing down in
    // the background, and so may the scene a fire-and-forget
    // `Application.stop()` just cleared. EVERY one of them is waited for here
    // - via `_pendingTeardowns`, not the single-navigation
    // `_pendingOutgoingTeardown` handle, which the next navigation to commit
    // overwrites. Without that, `destroy()`'s documented guarantee ("scenes
    // fully disposed first, including any scene's own async unload()") is
    // false whenever destroy() follows a switch or a `stop()`.
    await this._awaitPendingTeardowns();

    const activeScope = this._activeScope;

    this._activeScope = null;
    this._activeScopeTarget = null;

    if (activeScope !== null) {
      try {
        await this._disposeScene(activeScope);
      } catch (error) {
        this._reportFailure('SceneDirector.destroy() failed to unload the active scene.', error);
      }
    }

    const retainedInReverseInsertionOrder = [...this._retained.values()].reverse();

    this._retained.clear();

    for (const scope of retainedInReverseInsertionOrder) {
      try {
        await this._disposeScene(scope);
      } catch (error) {
        this._reportFailure('SceneDirector.destroy() failed to destroy a retained scene.', error);
      }
    }

    // Preloaded-but-never-consumed scopes are Director-owned activations
    // (spec: preloaded scopes are Director-owned, must not be restored or
    // left behind at Director teardown) - never touched by the loops above.
    // In reverse insertion order for symmetry with `_retained`. Marked
    // `cancelling` first, mirroring `_discardStalePreload`/`_unloadPreloaded`,
    // so a `preload()`/`change()` claim racing this teardown sees it and
    // skips the entry instead of claiming a scope mid-destroy.
    const preloadedInReverseInsertionOrder = [...this._preloaded.entries()].reverse();

    this._preloaded.clear();

    for (const [, entry] of preloadedInReverseInsertionOrder) {
      this._beginPreloadCancellation(entry);

      try {
        await entry.ready;
      } catch {
        // prepare() failed - _prepareScene() already ran
        // the failed-preparation cleanup. Nothing further to do.
        continue;
      }

      try {
        await this._disposeScene(entry.scope, { dispatchStopScene: false });
      } catch (error) {
        this._reportFailure('SceneDirector.destroy() failed to destroy a preloaded scene.', error);
      }
    }

    this.onChangeScene.destroy();
    this.onStartScene.destroy();
    this.onUpdateScene.destroy();
    this.onStopScene.destroy();
    this.onPause.destroy();
    this.onResume.destroy();
    this.onStateChange.destroy();
  }

  /**
   * @internal Abort whatever transition session is currently in flight, if
   * any, rejecting its pending navigation promise with `reason`. This
   * generalizes the single hard-coded abort {@link SceneDirector._dispose}
   * already performs (its `'aborted'` lifecycle-error case) to any point the
   * {@link Application} frame loop stops while a frame-driven session is
   * mid-flight: a session cannot progress without per-frame
   * `update()`/`render()` callbacks, so rather than hang forever the
   * navigation is aborted. {@link SceneDirector._finishActiveSession} runs the
   * full generalized teardown (destroy the session exactly once, release its
   * render resources, close the input gate, settle the outer promise), and
   * the resulting rejection propagates up through each navigation method's own
   * pre-commit `catch`, restoring any claimed preload/retained entry.
   *
   * Returns `true` when a session was actually in flight and got aborted;
   * `false` when there was nothing to interrupt - no session at all, or a
   * navigation already past its atomic commit boundary (a committed switch is
   * never undone). Idempotent: a second call once the session has
   * settled is a no-op `false`, since `_finishActiveSession` already cleared
   * `_activeSession`. Called by {@link Application} whenever it stops the
   * frame loop, and again - deliberately, since it is idempotent - as the
   * first step of {@link SceneDirector._stopAndClearActiveScene}, so that
   * operation is self-sufficient rather than relying on a caller having
   * aborted first.
   *
   * The `_navigationGeneration` bump happens on EVERY call, including the
   * `false` ones: it is the invalidation token a still-preparing
   * `commitSwitch` checks, and a navigation with no session to abort is
   * exactly the case that needs it.
   *
   * NOTE: a `commitSwitch()` whose `_prepareScene()`/`_awaitClaimedPreload()`
   * is still asynchronously awaiting when this fires is handled by that
   * closure's own race guard - it re-checks liveness after the `await`
   * and bails instead of mutating `_activeScope` for an already-rejected
   * navigation. That guard lives in {@link SceneDirector.change}'s commit
   * closure (the only navigation whose commit has an async prepare step).
   * The incoming scene's {@link Scene.lifecycleSignal} is aborted here as
   * well, so a cooperative `load()` stops at its own await points instead of
   * running to completion against subsystems a concurrent
   * `Application.destroy()` is releasing.
   */
  public _abortInFlightNavigation(reason: Error): boolean {
    this._navigationGeneration++;
    this._preparingScene?._abortLifecycle();

    if (this._activeSession === null) {
      return false;
    }

    this._finishActiveSession({ ok: false, error: reason });

    return true;
  }

  /**
   * Report an exception thrown by a lifecycle Signal listener - used as the
   * `onError` callback for every `dispatchIsolated` call in this class.
   */
  private _reportLifecycleError(error: unknown): void {
    this._reportFailure('A SceneDirector lifecycle signal listener threw.', error);
  }

  /**
   * Log a failure, record it for `Application.destroyOutcome` while the
   * application is being destroyed, and forward it to
   * {@link Application.onError}. Never throws: isolated with a no-op callback,
   * so a throwing `onError` listener cannot escape the teardown or session
   * cleanup that reported the failure, nor skip what follows it.
   */
  private _reportFailure(message: string, error: unknown): void {
    const normalized = error instanceof Error ? error : new Error(String(error));

    logger.error(message, { source: 'SceneDirector', error: normalized });
    this._app._teardownFailures?.push(normalized);
    this._app.onError.dispatchIsolated(() => {}, normalized);
  }

  /**
   * Resolve a `change()`/`restore()` navigation target: a constructor
   * passes through unchanged; a registered key resolves to its constructor
   * via the bidirectional registry. An unresolvable key is always an
   * error, in every build - unlike an unregistered *constructor* (checked
   * separately, dev-only), there is no constructor to fall back to for an
   * unresolvable key.
   *
   * Callers resolve at different points relative to the navigation lock:
   * `change()` resolves inside `_runWithNavigation`, deliberately, to
   * preserve its existing check order (concurrent-navigation guard first,
   * then target validation); `restore()` resolves eagerly, before the lock,
   * so a `restore('missing-key')` call rejects with
   * {@link UnregisteredSceneError} even while another navigation is already
   * in flight, rather than {@link ConcurrentSceneNavigationError}.
   */
  private _resolveNavigationTarget(target: AnySceneConstructor | string): AnySceneConstructor {
    if (typeof target !== 'string') {
      return target;
    }

    const resolved = this._registry.byKey.get(target);

    if (resolved === undefined) {
      throw new UnregisteredSceneError(target, [...this._registry.byConstructor.values()]);
    }

    return resolved;
  }

  /**
   * Construct (unless `scope` is already supplied - used by
   * {@link SceneDirector.preload}, which needs the `SceneScope` reference to
   * exist before `prepare()` resolves) and run its activation sequence
   * (attach → `Preparing` → `load()` → `init()`). On failure, runs the
   * failed-activation cleanup - engine-managed registrations
   * destroyed, loader claims released, `scene.destroy()` invoked, but
   * `unload()` is never called - and rethrows the original error unchanged.
   * A preparation cancelled before `load()` fulfilled gets the same cleanup
   * and resolves `null`: it is not an error of its own, and each caller
   * settles it the way its own cancellation contract says.
   */
  private async _prepareScene<Data>(
    scene: Scene<Data>,
    data: Data,
    scope = new SceneScope<Data>(this._app, scene, (previous, next) =>
      this.onStateChange.dispatchIsolated(error => this._reportLifecycleError(error), previous, next, scene as Scene),
    ),
  ): Promise<SceneScope<Data> | null> {
    if (this._preparingScene === scene) {
      this._activeEnvironment?._watchLoadingProgress(scope.loader);
    }

    return prepareSceneScope(scope, data);
  }

  /**
   * Await a claimed `_preloaded` entry's own `ready` - already resolved if
   * the preload had reached `Ready`, still pending if it was mid-`load()`/
   * `init()` when claimed (an already-preloaded target
   * reaches the commit boundary almost immediately since there's nothing
   * left to await). If `ready` rejects, the preload's own preparation
   * failure already ran the ordinary failed-preparation cleanup
   * (`_prepareScene`'s failure path) - nothing further to restore
   * here, this call simply propagates the same rejection `change()` would
   * have produced for a fresh `prepare()` failure.
   */
  /**
   * Mark a preload entry as cancelling and abort its scene's
   * {@link Scene.lifecycleSignal} in the same step. Every caller then waits
   * for `entry.ready` before tearing the scope down, and that wait is on a
   * `prepare()` whose `load()` may be arbitrarily long - the abort is what
   * gives a cooperative `load()` the chance to stop early instead of holding
   * the cancellation open. `cancelling` is only ever set on an entry that is
   * about to be disposed, so aborting here can never strand a scope that goes
   * on to live.
   */
  private _beginPreloadCancellation(entry: PreloadEntry): void {
    entry.status = 'cancelling';
    entry.scope.scene._abortLifecycle();
  }

  private async _awaitClaimedPreload(entry: PreloadEntry): Promise<SceneScope | null> {
    await entry.ready;

    // A claimed preload whose preparation was cancelled has already been torn
    // down; `ready` fulfils for it all the same.
    return entry.scope.state === SceneState.Ready ? entry.scope : null;
  }

  /**
   * Runs the actual `prepare()` for a `preload()` entry. Marks the entry
   * `ready` on success (unless a racing `unload()` already marked it
   * `cancelling` - in that case `unload()` itself owns the final teardown;
   * this method leaves it alone), or removes it from `_preloaded` and
   * rethrows on failure (ordinary failed-preparation cleanup - no `unload()`).
   * A preparation cancelled before `load()` fulfilled is removed the same way
   * but fulfils: `preload()` callers are not told about a discard they did not
   * ask for, and every canceller only waits for `ready` to settle.
   */
  private async _runPreloadPrepare(target: AnySceneConstructor, entry: PreloadEntry, scene: Scene, data: unknown): Promise<void> {
    let prepared = false;

    try {
      prepared = (await this._prepareScene(scene, data, entry.scope)) !== null;
    } finally {
      if (!prepared && this._preloaded.get(target) === entry) {
        this._preloaded.delete(target);
      }
    }

    if (prepared && entry.status !== 'cancelling') {
      entry.status = 'ready';
    }
  }

  /**
   * Discard a `_preloaded` entry that a newer `preload()`/`change()` call
   * superseded (mismatched data). Never destroys the scope while its own
   * `prepare()` is still in flight - waits for `ready` to settle first, then
   * tears a scope that reached Ready down through the normal "Ready-scope
   * cleanup" path (`unload()` runs, `onStopScene` does not). One still inside
   * `load()` when discarded is cancelled before `init()` and already torn
   * down by its own preparation. A failed `prepare()`
   * already cleaned itself up via `_prepareScene`'s failure path -
   * nothing further to do in that case.
   */
  private _discardStalePreload(entry: PreloadEntry): void {
    void this._trackTeardown(() => {
      this._beginPreloadCancellation(entry);

      return entry.ready
        .then(() => this._disposeScene(entry.scope, { dispatchStopScene: false }))
        .catch(() => {
          /* prepare() itself failed - already cleaned up */
        });
    });
  }

  /**
   * Permanently end `scope`'s scene: dispatch {@link SceneDirector.onStopScene}
   * (unless `dispatchStopScene: false` - used by {@link SceneDirector.unload}
   * for a preloaded scope that never reached `Active`; `onStopScene` fires
   * only for a scope activated at least once), then run
   * the scope's teardown sequence.
   */
  private async _disposeScene(scope: SceneScope, options: { dispatchStopScene?: boolean } = {}): Promise<void> {
    if (options.dispatchStopScene ?? true) {
      this.onStopScene.dispatchIsolated(error => this._reportLifecycleError(error), scope.scene as Scene);
    }

    await scope.destroy();
  }

  /**
   * Run `action` as one atomic navigation step, guarded so at most one
   * navigation (`change`/`restore`/`_clearScene`, transitioned or not) is
   * ever in flight at a time - a second request rejects
   * rather than queueing. Transition handling lives in each navigation
   * method's own body, not here. Does not guard
   * {@link SceneDirector._dispose}, which must always be able to proceed.
   */
  private async _runWithNavigation(action: () => Promise<void>): Promise<void> {
    if (this._destroyed) {
      throw new SceneNavigationAbortedError();
    }

    if (this._navigationInFlight) {
      throw new ConcurrentSceneNavigationError();
    }

    this._navigationInFlight = true;

    const navigation = (async (): Promise<void> => {
      try {
        await action();
      } finally {
        this._navigationInFlight = false;
      }
    })();

    // Marked handled on a DERIVED promise only: `_dispose` may end up the sole
    // awaiter of an aborted navigation, and `navigation` itself still has to
    // reject for the caller that asked for it.
    this._pendingNavigation = navigation;
    void navigation
      .catch(() => {})
      .finally(() => {
        if (this._pendingNavigation === navigation) {
          this._pendingNavigation = null;
        }
      });

    await navigation;
  }

  /** Await and clear `_pendingOutgoingTeardown`, if a commitSwitch/commitDiscard set it this navigation. */
  private async _awaitPendingOutgoingTeardown(): Promise<void> {
    const pending = this._pendingOutgoingTeardown;

    this._pendingOutgoingTeardown = null;

    if (pending !== null) {
      await pending;
    }
  }

  /**
   * Register a scene teardown as in flight for as long as it takes to settle,
   * so {@link SceneDirector._dispose} can wait for ALL of them regardless of
   * which navigation (or stop) started them, and returns it unchanged for the
   * caller to await or publish as it sees fit.
   *
   * The `catch` is attached to a DERIVED promise, not to `teardown` itself:
   * it marks the rejection handled - a teardown whose owner never gets to
   * await it (a navigation aborted before `_awaitPendingOutgoingTeardown`)
   * must not surface as an unhandled rejection - while leaving `teardown`
   * itself free to reject for whoever does await it.
   */
  private _trackTeardown<T>(work: Promise<T> | (() => Promise<T>)): Promise<T> {
    let begin: (() => void) | undefined;
    const teardown =
      typeof work === 'function'
        ? new Promise<T>((resolve, reject) => {
            begin = (): void => {
              try {
                resolve(work());
              } catch (error) {
                reject(error instanceof Error ? error : new Error(String(error)));
              }
            };
          })
        : work;

    // Teardown callbacks can synchronously destroy the application, so its
    // ownership must be visible before any callback runs.
    this._pendingTeardowns.add(teardown);

    void teardown
      .catch(() => {})
      .finally(() => {
        this._pendingTeardowns.delete(teardown);
      });

    begin?.();

    return teardown;
  }

  /**
   * Wait for every scene teardown still in flight, including any started
   * while waiting. Never rejects: each failure is logged individually, so one
   * failing teardown can neither cut the wait short for the others nor hide
   * their errors behind the first rejection.
   */
  private async _awaitPendingTeardowns(): Promise<void> {
    // The per-navigation view onto one of these; cleared so a later
    // `_awaitPendingOutgoingTeardown()` does not wait on it a second time.
    this._pendingOutgoingTeardown = null;

    while (this._pendingTeardowns.size > 0) {
      const inFlight = [...this._pendingTeardowns];

      this._pendingTeardowns.clear();

      for (const result of await Promise.allSettled(inFlight)) {
        if (result.status === 'rejected') {
          logger.error('SceneDirector teardown: a pending scene teardown failed.', {
            source: 'SceneDirector',
            ...(result.reason instanceof Error && { error: result.reason }),
          });
        }
      }
    }
  }

  /**
   * Run `commit` (the atomic switch/discard closure) through a full
   * transitioned navigation: provision the session's declared render
   * resources, start `transition`'s session, then drive it once per
   * frame via {@link SceneDirector._updateTransition}/
   * {@link SceneDirector._renderTransition} until it calls
   * `environment.commit()` (which runs `commit`) and reports `done`. This
   * method only sets up the session and awaits its outer promise; the actual
   * per-frame ticking is done by `Application.update()` (or manually in
   * tests). The input gate is held open for the session's whole lifetime.
   *
   * Safe to exercise as the very first navigation inside `Application.start()`:
   * the frame loop goes live before the initial navigation runs, so a
   * frame-driven session always has something to drive it.
   */
  private async _runTransitionedAction(
    commit: () => Promise<void>,
    context: SceneTransitionContext,
    transition: SceneTransition,
  ): Promise<void> {
    const requirements = transition.getRequirements(context);
    const resources = this._provisionTransitionResources(context, requirements);
    const environment = new DirectorTransitionEnvironment(context);

    let session: SceneTransitionSession;

    try {
      session = transition.beginSession(environment);
    } catch (error) {
      this._releaseTransitionResources(resources);

      throw error;
    }

    this._inputGateDepth++;

    const outcome = await new Promise<SceneTransitionOutcome>(resolve => {
      this._activeSession = session;
      this._activeEnvironment = environment;
      this._sessionAction = commit;
      this._sessionSettle = resolve;
      this._sessionCommitStarted = false;
      this._sessionResources = resources;

      // A session may call environment.commit() and/or report done()
      // synchronously from inside its own createSession() - check right away
      // rather than waiting for the first per-frame tick.
      this._checkCommitRequested();
      this._checkSessionDone();
    });

    // No cleanup here: the promise only ever settles via _finishActiveSession
    // (the sole caller of `settle`), which already cleared `_activeSession`/
    // `_activeEnvironment`/`_sessionAction`/`_sessionResources` and decremented
    // the input gate synchronously, before this continuation's microtask ran.
    if (!outcome.ok) {
      throw outcome.error;
    }
  }

  /**
   * If the active session has requested commit and it has not started yet,
   * kick off the atomic switch. The switch itself runs asynchronously (its
   * `_prepareScene` may await) - never reentrantly from inside the session
   * callback that requested it.
   */
  private _checkCommitRequested(): void {
    const environment = this._activeEnvironment;

    if (environment === null || this._sessionCommitStarted || !environment.commitRequested) {
      return;
    }

    this._sessionCommitStarted = true;
    void this._performSessionCommit();
  }

  private async _performSessionCommit(): Promise<void> {
    const environment = this._activeEnvironment;
    const commit = this._sessionAction;

    if (environment === null || commit === null) {
      return;
    }

    // A session asks for its commit from inside the frame it is driven by
    // (`update()`/`render()`, or `createSession()` of a navigation requested
    // mid-frame); the switch itself still waits for that frame's boundary. A
    // session that ends meanwhile has already settled its navigation without
    // a commit.
    const boundary = this._pendingFrameBoundary();

    if (boundary !== null) {
      await boundary;

      if (this._activeEnvironment !== environment || this._destroyed) {
        return;
      }
    }

    try {
      await commit();
    } catch (error) {
      this._finishActiveSession({ ok: false, error });

      return;
    }

    environment._markCommitted();
    this._checkSessionDone();
  }

  /**
   * Finish the active session if it has reported `done`: a session done
   * before commit is a `'done-before-commit'` lifecycle error (the switch
   * never happened - the old scene stays live), otherwise a clean success.
   * No-op while the session is not yet done.
   */
  private _checkSessionDone(): void {
    const session = this._activeSession;
    const environment = this._activeEnvironment;

    if (session === null || environment === null) {
      return;
    }

    let done: boolean;

    try {
      done = session.done;
    } catch (error) {
      this._finishActiveSession({ ok: false, error });

      return;
    }

    if (!done) {
      return;
    }

    if (!environment.committed) {
      this._finishActiveSession({ ok: false, error: new SceneTransitionLifecycleError('done-before-commit') });

      return;
    }

    this._finishActiveSession({ ok: true });
  }

  /**
   * Finish the active session, performing ALL session-completion cleanup
   * synchronously and exactly once at the moment completion is detected -
   * before settling the outer navigation promise (whose `await` continuation
   * in {@link SceneDirector._runTransitionedAction} only resumes on a later
   * microtask). Clearing `_activeSession`/`_activeEnvironment` and releasing
   * `_sessionResources` here (rather than in that continuation) is what makes
   * the rest of the SAME frame safe: once this returns, any later per-frame
   * call this tick - {@link SceneDirector.draw},
   * {@link SceneDirector._updateTransition},
   * {@link SceneDirector._transitionPlacement},
   * {@link SceneDirector._renderTransition} - sees a cleared session and
   * no-ops, so `session.update()`/`session.render()` are never called on, and
   * `draw()` never redirects into a texture owned by, the session this method
   * just destroyed (see {@link SceneTransitionSession.destroy}'s "no
   * further update()/render() calls follow" contract). This matters because
   * a session commonly reports `done` from inside `_updateTransition()`,
   * which runs BEFORE this frame's `draw()`/`_renderTransition()`.
   *
   * Steps, in order: on a failed outcome, abort the lifecycle of the scene
   * the session's commit is still preparing (so it never runs `init()`),
   * null the session/environment/action/settle handles and
   * release the render resources, decrement the input gate (exactly once per
   * session lifecycle - the increment lives in `_runTransitionedAction`),
   * destroy the session exactly once, report any failure (both the
   * session's own error and any error `session.destroy()` itself throws)
   * through the app error pipeline, then settle the outer navigation promise
   * last.
   *
   * Idempotent - a second call once the session has already settled is a
   * no-op, which matters because `_updateTransition` and `_renderTransition`
   * can each independently decide the session is done on the same frame, and
   * because `_dispose()` may abort a session that a per-frame method is
   * mid-completing.
   */
  private _finishActiveSession(outcome: SceneTransitionOutcome): void {
    const session = this._activeSession;
    const settle = this._sessionSettle;

    if (session === null || settle === null) {
      return;
    }

    // A session that ends without a commit - aborted, failed, or done too
    // early - takes its navigation with it, so a scene still inside load()
    // for that commit will never activate and must not run init() either.
    if (!outcome.ok) {
      this._preparingScene?._abortLifecycle();
    }

    // Clear all session state synchronously, up front - before destroy() and
    // before settle(). The guard above (captured into `session`/`settle`)
    // makes this the single, atomic ownership handoff: any re-entrant or
    // later same-tick call now short-circuits.
    this._activeSession = null;
    this._activeEnvironment?._stopWatchingLoadingProgress();
    this._activeEnvironment = null;
    this._sessionAction = null;
    this._sessionSettle = null;

    const resources = this._sessionResources;

    this._sessionResources = null;
    this._inputGateDepth--;

    try {
      // Guarded like session.destroy() below - release() can throw (a
      // backend releaseRenderTexture call against a lost/destroyed backend)
      // and must never skip settle() any more than a throwing session or a
      // throwing onError listener may.
      try {
        this._releaseTransitionResources(resources);
      } catch (error) {
        this._reportFailure('SceneDirector: a transition failed to release its render resources.', error);
      }

      try {
        session.destroy();
      } catch (error) {
        // Reported through the never-throwing path: a throwing onError
        // listener must not propagate out of this method and skip `settle()`.
        this._reportFailure('SceneDirector: a transition session threw while being destroyed.', error);
      }

      if (!outcome.ok) {
        this._app.onError.dispatchIsolated(() => {}, outcome.error instanceof Error ? outcome.error : new Error(String(outcome.error)));
      }
    } finally {
      settle(outcome);
    }
  }

  /**
   * Provision render resources for a session about to start, per its
   * declared {@link SceneTransitionRequirements}. Textures are sized
   * to the current canvas backing-store dimensions (device-pixel-ratio
   * aware, since `Application` already bakes `pixelRatio` into
   * `canvas.width`/`canvas.height`) and, for the pooled "current" texture
   * only, resized live if the canvas resizes mid-session - a frozen
   * `outgoingFrame: 'snapshot'` is deliberately never resized: the
   * same snapshot texture is used for the entire session and never reallocated.
   *
   * Both textures hold the frame on its way to the output transform, so they
   * take the application's working color format: an eight-bit linear capture
   * would clamp an HDR frame at display white and requantize an SDR one's dark
   * tones for exactly as long as the transition runs.
   */
  private _provisionTransitionResources(_context: SceneTransitionContext, requirements: SceneTransitionRequirements): TransitionResources {
    const { width, height } = this._app.canvas;
    const format = this._app._workingColorFormat();

    const outgoingSnapshot =
      requirements.outgoingFrame === 'snapshot' && this._activeScope !== null
        ? this._captureOutgoingSnapshot(this._activeScope, width, height, format)
        : null;

    let currentTexture: RenderTexture | null = null;

    try {
      currentTexture = requirements.currentFrame === 'texture' ? this._app.backend.acquireRenderTexture(width, height, format) : null;
    } catch (error) {
      if (outgoingSnapshot !== null) {
        this._app.backend.releaseRenderTexture(outgoingSnapshot);
      }

      throw error;
    }

    const onResize = (): void => {
      currentTexture?.setSize(this._app.canvas.width, this._app.canvas.height);
    };

    this._app.onResize.add(onResize);

    // _context reserved for future requirement-dependent provisioning (none needed yet)

    return {
      outgoingSnapshot,
      currentTexture,
      release: () => {
        this._app.onResize.remove(onResize);

        // Each release is independently guarded - one texture's release
        // throwing (e.g. against a lost/destroyed backend) must not skip
        // the other's, or the un-released texture leaks. The caller
        // (_finishActiveSession) already isolates a throw from this whole
        // method; re-thrown here so that isolation still observes a failure
        // happened, after both releases were attempted.
        let firstError: unknown;

        if (outgoingSnapshot !== null) {
          try {
            this._app.backend.releaseRenderTexture(outgoingSnapshot);
          } catch (error) {
            firstError = error;
          }
        }

        if (currentTexture !== null) {
          try {
            this._app.backend.releaseRenderTexture(currentTexture);
          } catch (error) {
            firstError ??= error;
          }
        }

        if (firstError !== undefined) {
          throw firstError instanceof Error
            ? firstError
            : new Error('SceneDirector: releasing transition resources failed', { cause: firstError });
        }
      },
    };
  }

  /** Captures the outgoing world and systems; screen UI stays above transition and frame effects. */
  private _captureOutgoingSnapshot(scope: SceneScope, width: number, height: number, format: ColorTextureFormat): RenderTexture {
    const snapshot = this._app.backend.acquireRenderTexture(width, height, format);

    try {
      this._app.rendering._renderSurfaceInto(snapshot, this._app.clearColor, () => scope.draw(this._app.rendering, false));
    } catch (error) {
      this._app.backend.releaseRenderTexture(snapshot);

      throw error;
    }

    return snapshot;
  }

  private _releaseTransitionResources(resources: TransitionResources | null): void {
    resources?.release();
  }
}
