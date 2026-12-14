import type { Application } from '#core/Application';
import { ComponentRuntime } from '#core/ComponentRuntime';
import type { FrameBudget } from '#core/FrameBudget';
import { logger } from '#core/Logger';
import { Perf } from '#core/Perf';
import { hookOwnerName, requireSynchronousHook } from '#core/syncHooks';
import { SystemRegistry } from '#core/SystemRegistry';
import type { Seconds } from '#core/units';
import type { RenderingContext } from '#rendering/RenderingContext';

import type { Scene } from './Scene';
import { SceneAnimations } from './SceneAnimations';
import { SceneAudio } from './SceneAudio';
import { SceneCoroutines } from './SceneCoroutines';
import { SceneInputs } from './SceneInputs';
import { SceneInteraction } from './SceneInteraction';
import { SceneLoader } from './SceneLoader';
import { canDestroy, canRestore, canSuspend, SceneState } from './SceneState';
import { SceneTweens } from './SceneTweens';

// User Timing mark/measure names for the scene sub-phases dispatched here
// (dev-only). Constant strings so the Performance panel groups every frame's
// entries under a stable label instead of one row per frame.
const fixedUpdateStartMark = 'exojs:scene-fixed-update:start';
const fixedUpdateMeasure = 'exojs:scene-fixed-update';
const updateStartMark = 'exojs:scene-update:start';
const updateMeasure = 'exojs:scene-update';
const drawStartMark = 'exojs:scene-draw:start';
const drawMeasure = 'exojs:scene-draw';

const frameHookRemedy =
  'The frame path never awaits a hook result, so an async override loses its timing and swallows its errors. Move the asynchronous work into load(), which the engine awaits once per activation.';

/**
 * Internal owner of one {@link Scene} activation: constructs and attaches the
 * scene's facilities, runs `load()`/`init()` (ending in {@link
 * SceneState.Ready} - a cold checkpoint before any facility produces an
 * application-wide effect), commits `Ready`/`Suspended` → `Active` via
 * {@link SceneScope.activate}/{@link SceneScope.restore}, gates per-frame
 * dispatch by {@link SceneState}, supports retention ({@link
 * SceneScope.suspend}/{@link SceneScope.restore}), and runs permanent
 * teardown in the normative order. Not exported from the package root -
 * `Scene` and `SceneDirector` are the public surface; this class is their
 * shared internal implementation detail.
 * @internal
 */
export class SceneScope<Data = unknown> {
  public readonly scene: Scene<Data>;
  public readonly systems: SystemRegistry;
  public readonly loader: SceneLoader;
  public readonly inputs: SceneInputs;
  public readonly interaction: SceneInteraction;
  public readonly tweens: SceneTweens;
  public readonly coroutines: SceneCoroutines;
  public readonly audio: SceneAudio;
  public readonly animations: SceneAnimations;

  private readonly _app: Application;
  private readonly _onStateChange: (previous: SceneState, next: SceneState) => void;
  private _state: SceneState = SceneState.Preparing;
  private _paused = false;
  private _rootsAttached = false;
  private _unloadCalled = false;
  private _destroyCalled = false;
  private _components: ComponentRuntime | null = null;
  private _componentsDisposed = false;
  private _inFrame = false;

  public constructor(app: Application, scene: Scene<Data>, onStateChange: (previous: SceneState, next: SceneState) => void = () => {}) {
    this._app = app;
    this._onStateChange = onStateChange;
    this.scene = scene;
    this.systems = new SystemRegistry({ app, scene: scene as Scene, reportError: error => this._reportError(error) });
    this.loader = new SceneLoader(app);
    this.inputs = new SceneInputs(
      app,
      () => this._state,
      () => this._paused,
    );
    this.interaction = new SceneInteraction(
      app,
      () => this._state,
      () => this._paused,
    );
    this.tweens = new SceneTweens(
      app,
      () => this._state,
      () => this._paused,
    );
    this.coroutines = new SceneCoroutines(
      app,
      () => this._state,
      () => this._paused,
    );
    this.audio = new SceneAudio(
      app,
      () => this._state,
      () => this._paused,
    );
    this.animations = new SceneAnimations(
      () => this._state,
      () => this._paused,
    );

    scene._attach(app, this);

    // Components attached while the scene was being constructed join now;
    // later arrivals create the runtime themselves.
    if (scene.root._componentNodes > 0 || (scene._peekUI()?._componentNodes ?? 0) > 0 || scene._hasAttachedComponents()) {
      this.componentRuntime(true);
    }
  }

  /**
   * This activation's component runtime, created on demand when `create` is
   * set. A scene that never carries a component and never queries never
   * builds one. `null` once the scope has ended.
   */
  public componentRuntime(create: boolean): ComponentRuntime | null {
    if (this._components !== null || !create || this._componentsDisposed) {
      return this._components;
    }

    const runtime = new ComponentRuntime({
      scene: this.scene as Scene,
      isLive: () => this._state === SceneState.Active,
      reportError: error => this._reportError(error),
    });

    this._components = runtime;

    if (this._inFrame) {
      runtime.beginFrame();
    }

    runtime.attachSubtree(this.scene.root);

    const ui = this.scene._peekUI();

    if (ui !== null) {
      runtime.attachSubtree(ui);
    }

    this.scene._attachComponentRoots(runtime);

    return runtime;
  }

  public get state(): SceneState {
    return this._state;
  }

  /** `true` while the scene is paused - only meaningful while {@link SceneScope.state} is `Active`. See {@link SceneScope.pause}/{@link SceneScope.resume}. */
  public get paused(): boolean {
    return this._paused;
  }

  /**
   * Run `load()` then `init()`. Leaves the scope
   * in `Ready` on success - a cold checkpoint that produces no
   * application-wide effect yet. The caller commits
   * the switch and calls {@link SceneScope.activate} once the previous scene
   * has been disposed. Throws the original `load()`/`init()` error, or a
   * lifecycle error when `init()` returns a thenable - in every build, not
   * only in development (it must be synchronous).
   *
   * Resolves `false` without running `init()` when {@link Scene.lifecycleSignal}
   * has been aborted by the time `load()` completes: the preparation was
   * cancelled, the scope never reaches `Ready`, and the caller owns its
   * {@link SceneScope.destroyFailedActivation}. A `load()` that rejects keeps
   * its own error even then.
   */
  public async prepare(data: Data): Promise<boolean> {
    await this.scene.load(data);

    // Cancellation cannot interrupt a load() that ignores the signal, but it
    // has to stop here: init() is where a scene starts audio, binds input and
    // registers with application-wide facilities, none of which a scene that
    // will never activate may do.
    if (this.scene.lifecycleSignal.aborted) {
      return false;
    }

    const result = this.scene.init(data) as unknown;

    if (result !== undefined) {
      requireSynchronousHook(
        result,
        `${hookOwnerName(this.scene, 'Scene')}.init()`,
        'init() runs only after load() has completed — move the asynchronous setup into load() instead.',
      );
    }

    const previous = this._state;

    this._state = SceneState.Ready;
    this._onStateChange(previous, this._state);

    return true;
  }

  /**
   * Commit this scope as the active scene: `Ready` → `Active`, following the
   * fresh-activation ordering. Called by the director once the
   * switch boundary is crossed. Attaches the scene's automatic root/UI to
   * interaction dispatch and flushes every facility registration buffered
   * while dormant before dispatching
   * {@link Scene.onActivate}, then reports the state change last.
   */
  public activate(): void {
    const previous = this._state;

    this._state = SceneState.Active;

    const errors: unknown[] = [];

    this._guard(errors, () => {
      // Set first so a partial attach is still detached on teardown.
      this._rootsAttached = true;
      this._attachAutoRoots();
    });
    this._guard(errors, () => this.interaction.resume());
    this._guard(errors, () => this.tweens.activate());
    this._guard(errors, () => this.coroutines._sync());
    this._guard(errors, () => this.audio._flushPending());
    this._guard(errors, () => this.audio._sync());
    this._guard(errors, () => this.systems._setLive(true));
    this._guard(errors, () => this._components?.setLive(true));
    this._guard(errors, () => this.scene.onActivate.dispatchIsolated(error => this._reportError(error)));

    this._reportErrors(errors);

    this._onStateChange(previous, this._state);
  }

  /**
   * Pause this scope: freezes `fixedUpdate`/`update` while `Active`, brings
   * held audio in line with the `when` policies (tweens and animations read
   * the flag live), and dispatches {@link Scene.onPause}. Every
   * stage is individually guarded and a throwing listener is reported through
   * the application error pipeline rather than thrown, so the pause policy is
   * never left half-applied. Returns whether the flag actually changed.
   */
  public pause(): boolean {
    if (this._state !== SceneState.Active || this._paused) {
      return false;
    }

    this._paused = true;

    const errors: unknown[] = [];

    this._guard(errors, () => this.inputs._dropUnavailableTickInput());
    this._guard(errors, () => this.coroutines._sync());
    this._guard(errors, () => this.audio._sync());
    this._guard(errors, () => this.interaction.resume());
    this._guard(errors, () => this.scene.onPause.dispatchIsolated(error => this._reportError(error)));

    this._reportErrors(errors);

    return true;
  }

  /**
   * Resume this scope: undoes {@link SceneScope.pause} - including the
   * `when` policies - and dispatches
   * {@link Scene.onResume}. Same error-guarding contract as
   * {@link SceneScope.pause}. Returns whether the flag actually changed.
   */
  public resume(): boolean {
    if (this._state !== SceneState.Active || !this._paused) {
      return false;
    }

    this._paused = false;

    const errors: unknown[] = [];

    this._guard(errors, () => this.inputs._dropUnavailableTickInput());
    this._guard(errors, () => this.coroutines._sync());
    this._guard(errors, () => this.audio._sync());
    this._guard(errors, () => this.interaction.resume());
    this._guard(errors, () => this.scene.onResume.dispatchIsolated(error => this._reportError(error)));

    this._reportErrors(errors);

    return true;
  }

  /**
   * Suspend this scope for retention: `Active` → `Suspended`. The `paused`
   * flag is left untouched, so a paused scene restores paused and an
   * unpaused one restores unpaused. Suspends every facility except the
   * loader - claims are never suspended, so background
   * asset loading continues. Also detaches the scene's own automatic root
   * and (if materialized) UI from interaction dispatch, so a retained scene
   * stops receiving pointer events alongside whichever scope is now active -
   * the same detachment {@link SceneScope.destroy} performs, just reversible
   * via {@link SceneScope.restore}. Every facility call is individually
   * guarded; a single facility's failure never blocks the state transition
   * or the others, and is reported through the app error pipeline rather
   * than thrown. Returns whether the transition happened.
   */
  public suspend(): boolean {
    if (!canSuspend(this._state)) {
      return false;
    }

    this._state = SceneState.Suspended;

    const errors: unknown[] = [];

    this._guard(errors, () => this.inputs.suspend());
    this._guard(errors, () => this.interaction.suspend());
    this._guard(errors, () => this._components?.setLive(false));
    this._guard(errors, () => this.systems._setLive(false));
    this._guard(errors, () => this._closeComponentFrame());
    this._guard(errors, () => {
      if (this._rootsAttached) {
        this._detachAutoRoots();
      }
    });
    this._guard(errors, () => this.coroutines._sync());
    this._guard(errors, () => this.audio._sync());
    this._guard(errors, () => this.scene.onSuspend.dispatchIsolated(error => this._reportError(error)));

    this._reportErrors(errors);

    return true;
  }

  /**
   * Restore this scope from retention: `Suspended` → `Active`, preserving
   * whichever `paused` flag it had before {@link SceneScope.suspend}.
   * `load()`/`init()` do not run again. Also reattaches
   * the scene's own automatic root and (if materialized) UI to interaction
   * dispatch, undoing the detachment {@link SceneScope.suspend} performed.
   * Same error-guarding contract as {@link SceneScope.suspend}. Returns
   * whether the transition happened.
   */
  public restore(): boolean {
    if (!canRestore(this._state)) {
      return false;
    }

    this._state = SceneState.Active;

    const errors: unknown[] = [];

    this._guard(errors, () => this.inputs.resume());
    this._guard(errors, () => this.interaction.resume());
    this._guard(errors, () => {
      if (this._rootsAttached) {
        this._attachAutoRoots();
      }
    });
    this._guard(errors, () => this.coroutines._sync());
    this._guard(errors, () => this.audio._flushPending());
    this._guard(errors, () => this.audio._sync());
    this._guard(errors, () => this.systems._setLive(true));
    this._guard(errors, () => this._components?.setLive(true));
    this._guard(errors, () => this.scene.onActivate.dispatchIsolated(error => this._reportError(error)));

    this._reportErrors(errors);

    return true;
  }

  /**
   * Forward the frame-opening phase to this scope's systems, gated to
   * `Active` and unpaused. `Scene` has no hook of its own here - frame-edge
   * work belongs to systems.
   */
  public preFrame(delta: Seconds): void {
    if (this._state !== SceneState.Active || this._paused) {
      return;
    }

    this.systems._preFrame(delta);
  }

  /**
   * Run one fixed step on the scene hook, its behaviours, then its systems,
   * gated to `Active` and unpaused. The gate is taken once per step: a pause
   * requested inside the step lets the step finish on all three, so a
   * command issued in it is never left waiting for a world step that only
   * runs after resume. Ending the scope inside the step lets the callback
   * that ended it return and skips every callback still ahead - the rest of
   * the behaviour or system pass included.
   */
  public fixedUpdate(step: Seconds): void {
    if (this._state !== SceneState.Active || this._paused) {
      return;
    }

    if (__DEV__) {
      Perf.mark(fixedUpdateStartMark);
    }

    const result = this.scene.fixedUpdate(step) as unknown;

    if (__DEV__) {
      Perf.measure(fixedUpdateMeasure, fixedUpdateStartMark);
    }

    if (result !== undefined) {
      this._requireSynchronousFrameHook(result, 'fixedUpdate');
    }

    this._components?.fixedUpdate(step);

    if (this._state === SceneState.Active) {
      this.systems._fixedUpdate(step);
    }

    if (__DEV__) {
      Perf.clearMarks(fixedUpdateStartMark);
      Perf.clearMeasures(fixedUpdateMeasure);
    }
  }

  /**
   * Forward one frame's update to the scene, its behaviours and its systems,
   * gated to `Active` and unpaused with the same once-per-phase gate as
   * {@link SceneScope.fixedUpdate}. Throws in every build if `Scene.update`
   * returns a thenable - the hook must be synchronous.
   */
  public update(delta: Seconds): void {
    if (this._state !== SceneState.Active || this._paused) {
      return;
    }

    if (__DEV__) {
      Perf.mark(updateStartMark);
    }

    const result = this.scene.update(delta) as unknown;

    if (__DEV__) {
      Perf.measure(updateMeasure, updateStartMark);
    }

    if (result !== undefined) {
      this._requireSynchronousFrameHook(result, 'update');
    }

    this._components?.update(delta);

    if (this._state === SceneState.Active) {
      this.systems._update(delta);
    }

    if (__DEV__) {
      Perf.clearMarks(updateStartMark);
      Perf.clearMeasures(updateMeasure);
    }
  }

  /**
   * Forward one frame's draw to the scene, its systems, then the UI layer -
   * gated to `Active` regardless of `paused` (a paused scene keeps rendering
   * while simulation is frozen). Throws in every build if `Scene.draw`
   * returns a thenable - the hook must be synchronous.
   */
  public draw(context: RenderingContext, includeUI = true): void {
    if (this._state !== SceneState.Active) {
      return;
    }

    if (__DEV__) {
      Perf.mark(drawStartMark);
    }

    const result = this.scene.draw(context) as unknown;

    if (__DEV__) {
      Perf.measure(drawMeasure, drawStartMark);
    }

    if (result !== undefined) {
      this._requireSynchronousFrameHook(result, 'draw');
    }

    if (this._state === SceneState.Active) {
      this.systems._draw(context);

      if (includeUI) {
        this.scene._peekUI()?._render(context);
      }
    }

    if (__DEV__) {
      Perf.clearMarks(drawStartMark);
      Perf.clearMeasures(drawMeasure);
    }
  }

  /**
   * Forward the frame-closing phase to this scope's systems, gated to
   * `Active` and unpaused, after the backend flush. `Scene` has no hook of
   * its own here, for the same reason {@link SceneScope.preFrame} has none.
   */
  public postFrame(delta: Seconds, budget: FrameBudget): void {
    if (this._state !== SceneState.Active || this._paused) {
      return;
    }

    this.systems._postFrame(delta, budget);
  }

  /** @internal Opens this frame's mutation-buffering window for systems and components. */
  public _beginFrame(): void {
    this._inFrame = true;
    this.systems._beginFrame();
    this._components?.beginFrame();
  }

  /** @internal Closes the window {@link SceneScope._beginFrame} opened and applies what it buffered. */
  public _endFrame(): void {
    try {
      this.systems._endFrame();
    } finally {
      this._closeComponentFrame();
    }
  }

  /**
   * Failed-activation cleanup: aborts {@link Scene.lifecycleSignal}, destroys
   * every engine-managed registration this scope created, invokes
   * `scene.destroy()` - but never `scene.unload()`, since the scene never
   * completed activation - and releases loader claims last, the same order
   * {@link SceneScope.destroy} uses, so a `destroy()` override that takes a
   * claim sees the same scope state on either path. Never throws; cleanup
   * failures are reported through the application error pipeline. Idempotent.
   */
  public destroyFailedActivation(): void {
    if (!canDestroy(this._state)) {
      return;
    }

    this.scene._abortLifecycle();

    const previous = this._state;

    this._state = SceneState.Destroying;
    this._onStateChange(previous, this._state);

    const errors: unknown[] = [];

    this._guard(errors, () => this.systems._destroy(error => errors.push(error)));
    this._guard(errors, () => this.tweens.destroy());
    this._guard(errors, () => this.coroutines.destroy());
    this._guard(errors, () => this.audio._destroy(error => errors.push(error)));
    this._guard(errors, () => this.animations.destroy());
    this._guard(errors, () => this.inputs.destroy());
    this._guard(errors, () => this.interaction.destroy());
    this._callSceneDestroy(errors);
    this._guard(errors, () => this.scene._teardownInternals());
    this._guard(errors, () => this._disposeComponents());
    this._guard(errors, () => this.loader.destroy());

    this._state = SceneState.Destroyed;
    this._onStateChange(SceneState.Destroying, this._state);

    this._reportErrors(errors);
  }

  /**
   * Permanent teardown, in normative order: abort
   * {@link Scene.lifecycleSignal}, disable input + interaction, `unload()`
   * (guarded), destroy systems, tweens + audio + animations, inputs +
   * interaction, detach the automatic root/UI observations, `scene.destroy()`
   * + engine-owned internals teardown, then release loader claims last. Every
   * stage is individually guarded so one failure never skips a later stage.
   * Idempotent; `unload()`/`destroy()` run at most once.
   */
  public async destroy(): Promise<void> {
    if (!canDestroy(this._state)) {
      return;
    }

    // Before anything that can await - `unload()` is the first such stage, and
    // a scene watching the signal has to see it aborted by the time its own
    // teardown hook runs, not afterwards.
    this.scene._abortLifecycle();

    const previous = this._state;

    this._state = SceneState.Destroying;
    // A stop from inside a system pass ends this scope's part in the frame
    // at once: the systems after the one that stopped it do not run.
    this.systems._halt();
    this._onStateChange(previous, this._state);

    const errors: unknown[] = [];

    this._guard(errors, () => this.inputs.suspend());
    this._guard(errors, () => this.interaction.suspend());
    this._guard(errors, () => this._components?.setLive(false));
    this._guard(errors, () => this.systems._setLive(false));

    if (!this._unloadCalled) {
      this._unloadCalled = true;
      await this._guardAsync(errors, () => this.scene.unload());
    }

    this._guard(errors, () => this.systems._destroy(error => errors.push(error)));
    this._guard(errors, () => this.tweens.destroy());
    this._guard(errors, () => this.coroutines.destroy());
    this._guard(errors, () => this.audio._destroy(error => errors.push(error)));
    this._guard(errors, () => this.animations.destroy());
    this._guard(errors, () => this.inputs.destroy());
    this._guard(errors, () => this.interaction.destroy());
    this._guard(errors, () => this._detachRoots());
    this._callSceneDestroy(errors);
    this._guard(errors, () => this.scene._teardownInternals());
    this._guard(errors, () => this._disposeComponents());
    this._guard(errors, () => this.loader.destroy());

    this._state = SceneState.Destroyed;
    this._onStateChange(SceneState.Destroying, this._state);

    this._reportErrors(errors);
  }

  /**
   * Close the component half of the frame window at most once: from
   * {@link SceneScope._endFrame}, or earlier from {@link SceneScope.suspend}
   * when the scope is retained while its window is still open.
   */
  private _closeComponentFrame(): void {
    if (this._inFrame) {
      this._inFrame = false;
      this._components?.endFrame();
    }
  }

  /**
   * Drop the component runtime once the structural teardown has destroyed
   * every node - and with them every component - so nothing re-creates it
   * for a scene that is gone.
   */
  private _disposeComponents(): void {
    this._componentsDisposed = true;
    this._components?.dispose();
    this._components = null;
  }

  private _callSceneDestroy(errors: unknown[]): void {
    if (this._destroyCalled) {
      return;
    }

    this._destroyCalled = true;
    this._guard(errors, () => this.scene.destroy());
  }

  private _detachRoots(): void {
    if (!this._rootsAttached) {
      return;
    }

    this._rootsAttached = false;
    this._detachAutoRoots();
  }

  private _attachAutoRoots(): void {
    this._app.interaction.attachRoot(this.scene.root);

    const ui = this.scene._peekUI();

    if (ui !== null) {
      this._app.interaction.attachUIRoot(ui);
    }
  }

  private _detachAutoRoots(): void {
    const ui = this.scene._peekUI();

    if (ui !== null) {
      this._app.interaction.detachUIRoot(ui);
    }

    this._app.interaction.detachRoot(this.scene.root);
  }

  /**
   * Cold half of the frame-hook synchrony contract. The dispatchers keep the
   * hot path to a single `result !== undefined` comparison and only call this
   * once a hook has actually returned something, so building the message here
   * costs nothing per frame.
   */
  private _requireSynchronousFrameHook(result: unknown, hook: string): void {
    requireSynchronousHook(result, `${hookOwnerName(this.scene, 'Scene')}.${hook}()`, frameHookRemedy);
  }

  private _guard(errors: unknown[], fn: () => void): void {
    try {
      fn();
    } catch (error) {
      errors.push(error);
    }
  }

  private async _guardAsync(errors: unknown[], fn: () => Promise<void> | void): Promise<void> {
    try {
      await fn();
    } catch (error) {
      errors.push(error);
    }
  }

  private _reportError(error: unknown): void {
    const normalized = error instanceof Error ? error : new Error(String(error));

    logger.error('A SceneScope lifecycle stage failed.', { source: 'SceneScope', error: normalized });
    this._app._teardownFailures?.push(normalized);
    // Isolated: a throwing listener must not escape a teardown documented
    // never to throw, hide the remaining failures from the other listeners, or
    // replace the activation error a failed prepare() rethrows.
    this._app.onError.dispatchIsolated(listenerError => {
      logger.error('An Application.onError listener threw while a scene lifecycle failure was reported.', {
        source: 'SceneScope',
        ...(listenerError instanceof Error && { error: listenerError }),
      });
    }, normalized);
  }

  private _reportErrors(errors: unknown[]): void {
    for (const error of errors) {
      this._reportError(error);
    }
  }
}
