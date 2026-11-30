import { SceneNode } from '#core/SceneNode';
import { requireSynchronousHook } from '#core/syncHooks';
import { type Seconds, seconds } from '#core/units';
import type { PointLike } from '#math/PointLike';

import type { CameraBehavior, CameraBehaviorApply, CameraBehaviorContext, CameraBehaviorPhase } from './CameraBehavior';
import type { CameraState } from './CameraState';
import type { CameraTarget, CameraTargetEntry, CameraTargetSource } from './CameraTargets';

/** Options for a reusable camera rig. */
export interface CameraRigOptions {
  /** Target that supplies the desired center whenever it is available. */
  readonly target?: CameraTarget;
  /** Fixed components of the desired pose. Unspecified components start from the incoming pose. */
  readonly state?: Readonly<Partial<CameraState>>;
  /** Behaviors run in phase order, preserving declaration order within each phase. */
  readonly behaviors?: readonly CameraBehavior[];
}

interface TargetEntry {
  readonly target: CameraTargetSource;
  readonly weight: number;
}

interface TargetSample extends TargetEntry {
  readonly point: PointLike;
}

type MutableContext = { -readonly [Key in keyof CameraBehaviorContext]: CameraBehaviorContext[Key] };

/** Immutable recipe for target tracking, framing, motion, constraints and effects. */
export class CameraRig {
  private readonly _targets: readonly TargetEntry[];
  private readonly _state: Readonly<Partial<CameraState>>;
  private readonly _behaviors: readonly CameraBehavior[];

  public constructor(options: CameraRigOptions = {}) {
    const { target } = options;
    let entries: readonly CameraTargetEntry[] = [];

    if (target !== undefined) {
      entries = typeof target === 'object' && !('x' in target) ? target.targets : [{ target }];
    }

    this._targets = entries.flatMap(({ target: source, weight = 1 }) => {
      if (!Number.isFinite(weight) || weight < 0) {
        throw new RangeError('Camera target weight must be a non-negative finite number.');
      }

      return weight === 0 ? [] : [{ target: source, weight }];
    });
    this._state = { ...options.state };
    this._behaviors = options.behaviors?.map(({ phase, create }) => ({ phase, create })) ?? [];
    validatePose({ x: this._state.x ?? 0, y: this._state.y ?? 0, rotation: this._state.rotation ?? 0, zoom: this._state.zoom ?? 1 });
  }

  /** @internal */
  public _createEvaluator(current?: () => boolean): CameraRigEvaluator {
    return new CameraRigEvaluator(this._targets, this._state, this._behaviors, current);
  }
}

const makePose = (): CameraState => ({ x: 0, y: 0, rotation: 0, zoom: 1 });

const cameraHookRemedy = 'Prepare asynchronous data before the camera update.';

const applyBehavior = (apply: CameraBehaviorApply, pose: CameraState, context: CameraBehaviorContext): void => {
  const result = apply(pose, context);

  if (result !== undefined) {
    requireSynchronousHook(result, 'Camera behavior', cameraHookRemedy);
  }
};

const copyPose = (source: Readonly<CameraState>, out: CameraState): void => {
  out.x = source.x;
  out.y = source.y;
  out.rotation = source.rotation;
  out.zoom = source.zoom;
};

const validatePose = (pose: Readonly<CameraState>): void => {
  if (
    !Number.isFinite(pose.x) ||
    !Number.isFinite(pose.y) ||
    !Number.isFinite(pose.rotation) ||
    !Number.isFinite(pose.zoom) ||
    pose.zoom <= 0
  ) {
    throw new RangeError('Camera pose must be finite with positive zoom.');
  }
};

const sampleTarget = (target: CameraTargetSource, out: PointLike): boolean => {
  if (typeof target === 'function') {
    out.x = Number.NaN;
    out.y = Number.NaN;

    const available = target(out);
    requireSynchronousHook(available, 'Camera target provider', cameraHookRemedy);

    if (!available) {
      return false;
    }
  } else if (target instanceof SceneNode) {
    if (target.destroyed) {
      return false;
    }

    const world = target.getWorldTransform();
    out.x = world.x;
    out.y = world.y;
  } else {
    out.x = target.x;
    out.y = target.y;
  }

  return Number.isFinite(out.x) && Number.isFinite(out.y);
};

/** Per-controller camera behavior and target state. @internal */
export class CameraRigEvaluator {
  private readonly _desired = makePose();
  private readonly _effectOffset = makePose();
  private readonly _center: PointLike = { x: 0, y: 0 };
  private readonly _samples: readonly TargetSample[];
  private readonly _activeSamples: PointLike[] = [];
  private readonly _context: MutableContext;
  private readonly _constraints: CameraBehaviorApply[];
  private readonly _effects: CameraBehaviorApply[];
  private _framing: CameraBehaviorApply[];
  private _motion: CameraBehaviorApply[];

  public constructor(
    targets: readonly TargetEntry[],
    private readonly _state: Readonly<Partial<CameraState>>,
    private readonly _behaviors: readonly CameraBehavior[],
    private _current?: () => boolean,
  ) {
    this._samples = targets.map(entry => ({ ...entry, point: { x: 0, y: 0 } }));
    this._context = {
      base: this._desired,
      target: null,
      targets: this._activeSamples,
      width: 0,
      height: 0,
      delta: seconds(0),
      elapsed: seconds(0),
    };
    this._framing = this._createBehaviors('framing');
    this._motion = this._createBehaviors('motion');
    this._constraints = this._createBehaviors('constraint');
    this._effects = this._createBehaviors('effect');
  }

  public resolve(base: Readonly<CameraState>, width: number, height: number, delta: Seconds, current?: () => boolean): CameraState {
    // A completed rig can resume after another transition is interrupted, so each pose pass gets its own current guard.
    this._current = current;
    this._context.base = base;
    this._context.width = width;
    this._context.height = height;
    this._context.delta = delta;
    this._sampleTargets();

    const desired = this._desired;

    if (this._current?.() === false) {
      return desired;
    }

    desired.x = this._context.target?.x ?? this._state.x ?? base.x;
    desired.y = this._context.target?.y ?? this._state.y ?? base.y;
    desired.rotation = this._state.rotation ?? base.rotation;
    desired.zoom = Math.max(0.0001, this._state.zoom ?? base.zoom);

    for (const frame of this._framing) {
      if (this._current?.() === false) {
        return desired;
      }

      applyBehavior(frame, desired, this._context);
    }

    validatePose(desired);

    return desired;
  }

  public move(desired: Readonly<CameraState>, base: Readonly<CameraState>, out: CameraState): void {
    this._context.base = base;
    copyPose(desired, out);

    for (const move of this._motion) {
      if (this._current?.() === false) {
        return;
      }

      applyBehavior(move, out, this._context);
    }
  }

  public constrain(pose: CameraState, base: Readonly<CameraState>, width: number, height: number): void {
    this._context.base = base;
    this._context.width = width;
    this._context.height = height;

    for (const constrain of this._constraints) {
      if (this._current?.() === false) {
        return;
      }

      applyBehavior(constrain, pose, this._context);
    }

    validatePose(pose);
  }

  public effect(base: Readonly<CameraState>, out: CameraState, delta: Seconds): void {
    this._context.base = base;
    this._context.delta = delta;
    this._context.elapsed = seconds(this._context.elapsed + delta);
    copyPose(base, out);

    const offset = this._effectOffset;

    for (const effect of this._effects) {
      if (this._current?.() === false) {
        return;
      }

      offset.x = 0;
      offset.y = 0;
      offset.rotation = 0;
      offset.zoom = 0;
      applyBehavior(effect, offset, this._context);

      out.x += offset.x;
      out.y += offset.y;
      out.rotation += offset.rotation;
      out.zoom += offset.zoom;
    }

    out.zoom = Math.max(0.0001, out.zoom);
    validatePose(out);
  }

  public reset(): void {
    this._framing = this._createBehaviors('framing');
    this._motion = this._createBehaviors('motion');
  }

  private _createBehaviors(phase: CameraBehaviorPhase): CameraBehaviorApply[] {
    const callbacks: CameraBehaviorApply[] = [];

    for (const behavior of this._behaviors) {
      if (this._current?.() === false) {
        break;
      }

      if (behavior.phase !== phase) {
        continue;
      }

      const { create } = behavior;
      const apply = create();
      requireSynchronousHook(apply, 'Camera behavior factory', cameraHookRemedy);

      if (typeof apply !== 'function') {
        throw new TypeError('A camera behavior factory must return a callback.');
      }

      callbacks.push(apply);
    }

    return callbacks;
  }

  private _sampleTargets(): void {
    const activeSamples = this._activeSamples;
    let count = 0;
    let maxWeight = 0;
    let total = 0;
    let x = 0;
    let y = 0;

    for (const { target, point, weight } of this._samples) {
      if (this._current?.() === false) {
        break;
      }

      if (!sampleTarget(target, point)) {
        continue;
      }

      activeSamples[count++] = point;

      // Normalized weights and an incremental mean avoid overflowing finite coordinates or weights.
      if (weight > maxWeight) {
        total *= maxWeight / weight;
        maxWeight = weight;
      }

      const normalizedWeight = weight / maxWeight;
      total += normalizedWeight;
      const fraction = normalizedWeight / total;
      x = x * (1 - fraction) + point.x * fraction;
      y = y * (1 - fraction) + point.y * fraction;
    }

    activeSamples.length = count;
    this._context.target = count === 0 ? null : this._center;
    this._center.x = x;
    this._center.y = y;
  }
}
