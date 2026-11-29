import type { Synchronous } from '#core/types';
import type { Seconds } from '#core/units';
import type { PointLike } from '#math/PointLike';

import type { CameraState } from './CameraState';

/** Evaluation stage of a {@link CameraBehavior}. */
export type CameraBehaviorPhase = 'framing' | 'motion' | 'constraint' | 'effect';

/** Read-only inputs for a camera behavior. Values are valid for the duration of the callback. */
export interface CameraBehaviorContext {
  /** Incoming base pose, or the constrained base pose in the effect phase. */
  readonly base: Readonly<CameraState>;
  /** Weighted world-space target center, if any targets resolved. */
  readonly target: Readonly<PointLike> | null;
  /** Resolved world-space positions of targets with positive weights, in declaration order. */
  readonly targets: ReadonlyArray<Readonly<PointLike>>;
  /** Unzoomed view width. */
  readonly width: number;
  /** Unzoomed view height. */
  readonly height: number;
  /** Time step in seconds. */
  readonly delta: Seconds;
  /** Time advanced by this rig's effect phase. */
  readonly elapsed: Seconds;
}

/** Synchronously mutates the working pose, or a zeroed offset in the effect phase. */
export type CameraBehaviorApply = (pose: CameraState, context: CameraBehaviorContext) => Synchronous;

/** Reusable camera operation. Each controller gets its own callback and runtime state. */
export interface CameraBehavior {
  readonly phase: CameraBehaviorPhase;
  /** Keep mutable behavior state inside this factory so each controller gets a fresh instance. */
  readonly create: () => CameraBehaviorApply;
}
