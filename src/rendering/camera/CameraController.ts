import { Ease, type EasingFunction } from '#animation/Ease';
import type { CompletionOutcome } from '#core/Completion';
import { Observable } from '#core/Observable';
import { requireSynchronousHook } from '#core/syncHooks';
import type { SystemContext } from '#core/System';
import { SystemOrder } from '#core/SystemOrder';
import { type Seconds, seconds } from '#core/units';
import type { Spline2D } from '#math/Spline2D';
import { clamp, lerp, TAU } from '#math/utils';
import { Vector } from '#math/Vector';
import type { Camera2D } from '#rendering/Camera2D';
import type { View } from '#rendering/View';

import type { CameraRig } from './CameraRig';
import type { CameraState } from './CameraState';
import { CameraTransition } from './CameraTransition';

/** Sets the duration, easing and path used to move between camera states. */
export interface CameraTransitionOptions {
  /** Transition time in seconds. Omit for an immediate cut. */
  readonly duration?: Seconds | number;
  /** Maps normalized transition time to progress. Values are clamped to 0..1. */
  readonly easing?: EasingFunction;
  /**
   * Fixed world-space position path sampled by distance. It must start at the
   * current base position. The path owns position through its endpoint, after
   * which normal rig motion takes over. Rotation and zoom use the live rig.
   */
  readonly path?: Spline2D;
}

type Evaluator = ReturnType<CameraRig['_createEvaluator']>;

interface TransitionRequest {
  readonly rig: CameraRig;
  readonly evaluator: Evaluator;
  readonly handle: CameraTransition;
  readonly duration: number;
  readonly ease: EasingFunction;
  readonly path: Spline2D | undefined;
  start: CameraState | undefined;
  elapsed: number;
}

const cancelled: CompletionOutcome = Object.freeze({ status: 'cancelled' });
const completed: CompletionOutcome = Object.freeze({ status: 'completed', value: undefined });
const pose = (): CameraState => ({ x: 0, y: 0, rotation: 0, zoom: 1 });

const copyPose = (out: CameraState, source: Readonly<CameraState>): void => {
  out.x = source.x;
  out.y = source.y;
  out.rotation = source.rotation;
  out.zoom = source.zoom;
};

const validatePose = (state: CameraState): void => {
  if (
    !Number.isFinite(state.x) ||
    !Number.isFinite(state.y) ||
    !Number.isFinite(state.rotation) ||
    !Number.isFinite(state.zoom) ||
    state.zoom <= 0
  ) {
    throw new RangeError('Camera evaluation must produce a finite pose and positive zoom.');
  }

  state.zoom = Math.max(0.0001, state.zoom);
};

/**
 * Evaluates a camera rig once per scene update and applies its pose to a Camera2D or a View camera.
 * Register it with the scene's systems to run after gameplay and physics
 * presentation. For a standalone View call {@link update} with seconds.
 * Each camera can have one active controller, including across Views sharing it.
 */
export class CameraController {
  public readonly order = SystemOrder.Physics + 1;

  private readonly _base = pose();
  private readonly _rendered = pose();
  private readonly _next = pose();
  private readonly _effects = pose();
  private readonly _sample = new Vector();
  private _rig: CameraRig | null = null;
  private _evaluator: Evaluator | null = null;
  private _pending: TransitionRequest | null = null;
  private _scene: SystemContext['scene'] = null;
  private _registered = false;
  private _enabled = false;
  private _claimed = false;
  private _initialized = false;
  private _updating = false;
  private _destroyed = false;
  private _revision = 0;
  private _evaluationRevision = 0;
  private _shakeDuration = 0;
  private _shakeElapsed = 0;
  private _shakeIntensity = 0;
  private _shakeFrequency = 0;

  private readonly _viewDestroyed = (): void => {
    this.destroy();
  };

  private readonly _evaluationCurrent = (): boolean => this._evaluationRevision === this._revision;

  private readonly _cancelRequest = (transition: CameraTransition): void => {
    if (this._pending?.handle === transition) {
      this._finish(cancelled);
      ++this._revision;
    }
  };

  private readonly _writeRendered = (): void => {
    const { x, y, rotation, zoom } = this._rendered;

    this.view.setCenter(x, y);
    this.view.setRotation(rotation);

    if (this.view.zoomLevel !== zoom) {
      this.view.setZoom(zoom);
    }
  };

  public constructor(public readonly view: View | Camera2D) {
    if (view.destroyed) {
      throw new Error('A camera controller cannot use a destroyed View.');
    }

    this._readView();
  }

  /** The most recent rig whose cut or transition completed. */
  public get rig(): CameraRig | null {
    return this._rig;
  }

  /** The last resolved pose before effects. This view of the state updates in place. */
  public get baseState(): Readonly<CameraState> {
    return this._base;
  }

  /** The last rendered pose, including effects. This view of the state updates in place. */
  public get renderedState(): Readonly<CameraState> {
    return this._rendered;
  }

  /**
   * Select a rig. A new request cancels the previous one and starts from the
   * resolved base pose. Cancelling a request resumes the last completed rig.
   * Requests made while the owning scene is inactive or paused wait for its next update.
   * A cut requested during camera evaluation also takes effect on the next update.
   */
  public setRig(rig: CameraRig, options: CameraTransitionOptions = {}): CameraTransition {
    if (this._destroyed || this.view.destroyed) {
      throw new Error('A destroyed camera or View cannot select a rig.');
    }

    const duration = options.duration ?? 0;

    if (!Number.isFinite(duration) || duration < 0 || (duration === 0 && options.path !== undefined)) {
      throw new RangeError('Camera transition duration must be finite and non-negative. A path requires a positive duration.');
    }

    const handle = new CameraTransition(this._cancelRequest);

    this._finish(cancelled);
    const revision = ++this._revision;
    const current = (): boolean => revision === this._revision && !this.view.destroyed;
    let evaluator: Evaluator;

    try {
      evaluator = rig._createEvaluator(current);
    } catch (error) {
      handle._settle(current() ? { status: 'failed', error } : cancelled);

      return handle;
    }

    if (!current()) {
      handle._settle(cancelled);

      return handle;
    }

    this.view._watchCamera(this._viewDestroyed);
    this._pending = {
      rig,
      evaluator,
      handle,
      duration,
      ease: options.easing ?? Ease.linear,
      path: options.path,
      start: this._initialized ? { ...this._base } : undefined,
      elapsed: 0,
    };

    if (duration === 0) {
      this.update(0);
    }

    return handle;
  }

  /** Replace the temporary shake. Intensity is in world units, frequency in Hz. */
  public shake(intensity: number, duration: Seconds | number, frequency = 16): this {
    if (
      !Number.isFinite(intensity) ||
      !Number.isFinite(duration) ||
      !Number.isFinite(frequency) ||
      intensity < 0 ||
      duration < 0 ||
      frequency < 0
    ) {
      throw new RangeError('Camera shake requires finite non-negative intensity, duration and frequency.');
    }

    this._shakeIntensity = intensity;
    this._shakeDuration = duration;
    this._shakeFrequency = frequency;
    this._shakeElapsed = 0;

    return this;
  }

  /** Remove the temporary shake on the next update. */
  public clearShake(): this {
    this._shakeDuration = 0;

    return this;
  }

  /** Advance transitions and effects using the elapsed scene seconds. */
  public update(delta: Seconds | number): void {
    if (this._destroyed || this._updating || (this._registered && !this._enabled) || this._scene?.paused === true) {
      return;
    }

    if (this.view.destroyed) {
      this.destroy();

      return;
    }

    if (!Number.isFinite(delta) || delta < 0) {
      throw new RangeError('Camera update requires a finite non-negative delta in seconds.');
    }

    const request = this._pending;
    const revision = this._revision;

    this._updating = true;

    try {
      this._claim();
      this._evaluate(request, seconds(delta));
    } catch (error) {
      if (revision !== this._revision) {
        return;
      }

      if (request === null) {
        throw error;
      }

      this._finish({ status: 'failed', error });
    } finally {
      this._updating = false;
    }
  }

  /** @internal */
  public onAttach(context: SystemContext): void {
    if (this._destroyed || this.view.destroyed) {
      throw new Error('A destroyed camera or View cannot attach to a system registry.');
    }

    this._registered = true;
    this._scene = context.scene;
    this.view._watchCamera(this._viewDestroyed);
    this._release();
  }

  /** @internal */
  public onEnable(): void {
    if (!this._destroyed) {
      try {
        this._claim();
        this._enabled = true;
      } catch (error) {
        this._finish({ status: 'failed', error });

        throw error;
      }
    }
  }

  /** @internal */
  public onDisable(): void {
    this._enabled = false;
    this._release();
  }

  /** @internal */
  public onDetach(): void {
    this._finish(cancelled);
    this.onDisable();
    this._registered = false;
    this._scene = null;
    this.view._unwatchCamera(this._viewDestroyed);
  }

  /** Cancel pending work and leave the View at its last base pose. */
  public destroy(): void {
    if (this._destroyed) {
      return;
    }

    this._destroyed = true;
    ++this._revision;
    this._finish(cancelled);
    this._rig = null;
    this._evaluator = null;
    this._scene = null;
    this.view._unwatchCamera(this._viewDestroyed);
    this._release();
  }

  private _claim(): void {
    if (this._claimed) {
      return;
    }

    const { view } = this;

    view._claimCamera(this._viewDestroyed);
    this._claimed = true;

    if (!this._initialized) {
      this._readView();
      this._initialized = true;
    }
  }

  private _readView(): void {
    const { view } = this;
    this._base.x = view.center.x;
    this._base.y = view.center.y;
    this._base.rotation = view.rotation;
    this._base.zoom = view.zoomLevel;
    copyPose(this._rendered, this._base);
  }

  private _release(): void {
    if (!this._claimed) {
      return;
    }

    ++this._revision;
    this._claimed = false;

    try {
      if (!this.view.destroyed) {
        copyPose(this._rendered, this._base);
        Observable.batch(this._writeRendered);
      }
    } finally {
      this.view._releaseCamera(this._viewDestroyed);
    }
  }

  private _evaluate(request: TransitionRequest | null, delta: Seconds): void {
    const { view } = this;
    const base = this._base;
    const next = this._next;
    const rendered = this._effects;
    const evaluator = request?.evaluator ?? this._evaluator;
    const revision = this._revision;
    this._evaluationRevision = revision;
    const width = view.width * view.zoomLevel;
    const height = view.height * view.zoomLevel;

    if (evaluator === null) {
      copyPose(next, base);
    } else {
      const desired = evaluator.resolve(base, width, height, delta, this._evaluationCurrent);

      if (revision !== this._revision) {
        return;
      }

      if (request === null) {
        evaluator.move(desired, base, next);
      } else {
        this._interpolate(request, desired, next, delta);
      }

      if (revision !== this._revision) {
        return;
      }

      validatePose(next);
      evaluator.constrain(next, base, width, height);
    }

    if (revision !== this._revision) {
      return;
    }

    validatePose(next);

    if (evaluator === null) {
      copyPose(rendered, next);
    } else {
      evaluator.effect(next, rendered, delta);
    }

    if (revision !== this._revision) {
      return;
    }

    this._applyShake(rendered, delta);
    validatePose(rendered);

    const completedRequest = request !== null && request.elapsed >= request.duration ? request : null;

    if (completedRequest !== null) {
      completedRequest.evaluator.reset();

      if (revision !== this._revision) {
        return;
      }
    }

    copyPose(base, next);
    copyPose(this._rendered, rendered);
    Observable.batch(this._writeRendered);

    if (completedRequest !== null && revision === this._revision) {
      this._rig = completedRequest.rig;
      this._evaluator = completedRequest.evaluator;
      this._finish(completed);
    }
  }

  private _interpolate(request: TransitionRequest, desired: CameraState, out: CameraState, delta: number): void {
    const { duration, path } = request;
    const start = (request.start ??= { ...this._base });

    if (path !== undefined && request.elapsed === 0) {
      path.positionAt(0, this._sample);

      if (Math.hypot(start.x - this._sample.x, start.y - this._sample.y) > 1e-6) {
        throw new RangeError('A camera transition path must start at the current base position.');
      }
    }

    request.elapsed = Math.min(duration, request.elapsed + delta);
    const t = duration === 0 ? 1 : request.elapsed / duration;
    const eased = t === 1 || t === 0 ? t : request.ease(t);

    if (!Number.isFinite(eased)) {
      requireSynchronousHook(eased, 'Camera transition easing', 'Prepare asynchronous data before the camera update.');

      throw new RangeError('Camera transition easing must return finite progress.');
    }

    const progress = clamp(eased, 0, 1);
    const turn = ((((desired.rotation - start.rotation) % 360) + 540) % 360) - 180;

    if (path === undefined) {
      out.x = lerp(start.x, desired.x, progress);
      out.y = lerp(start.y, desired.y, progress);
    } else {
      path.positionAtDistance(path.length * progress, this._sample);
      out.x = this._sample.x;
      out.y = this._sample.y;
    }

    out.rotation = t === 1 ? desired.rotation : start.rotation + turn * progress;
    out.zoom = lerp(start.zoom, desired.zoom, progress);
  }

  private _applyShake(out: CameraState, delta: number): void {
    if (this._shakeElapsed >= this._shakeDuration) {
      return;
    }

    this._shakeElapsed = Math.min(this._shakeDuration, this._shakeElapsed + delta);
    const amplitude = this._shakeIntensity * (1 - this._shakeElapsed / this._shakeDuration);
    const phase = this._shakeElapsed * this._shakeFrequency * TAU;

    out.x += Math.sin(phase * 1.7) * amplitude;
    out.y += Math.cos(phase * 1.3) * amplitude;
  }

  private _finish(outcome: CompletionOutcome): void {
    const request = this._pending;

    this._pending = null;
    request?.handle._settle(outcome);
  }
}
