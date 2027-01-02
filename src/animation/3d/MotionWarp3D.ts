import type { Matrix4 } from '#math/Matrix4';
import { Vector3, type Vector3Like } from '#math/Vector3';

import type { AnimationClip3D } from './AnimationClip3D';

/** Limits motion and yaw corrections during a specific interval of an animation. */
export interface WarpWindow3D {
  /** Clip seconds. Outside the window, preserve authored relative displacement. */
  readonly begin: number;
  readonly end: number;
  /** World distance, peak additional speed and maximum total travel speed. */
  readonly maxCorrection: number;
  readonly maxCorrectionSpeed: number;
  readonly maxSpeed: number;
  /** Optional visual heading correction in radians and radians per second. Both default to zero. */
  readonly maxYaw?: number;
  readonly maxYawSpeed?: number;
}

/** Reports the duration, maximum speed and applied correction for a motion warp. */
export interface WarpedMotion3D {
  readonly duration: number;
  readonly maxSpeed: number;
  readonly correction: number;
  /** Borrowed absolute world position. Never apply directly to a collider. */
  position(time: number): Vector3Like;
  /** Absolute visual yaw offset from starting heading. */
  yaw(time: number): number;
}

/** Reusable single-track trajectory. No mutation of playback, scene nodes or physics. */
export class MotionWarp3D {
  public readonly duration: number;
  private readonly window: WarpWindow3D;
  private readonly read: (time: number, out: Vector3) => void;
  private readonly basis: Matrix4 | undefined;
  private readonly origin = new Vector3();

  /** Snapshot the motion joint's parent matrix when local units or heading differ from world space. */
  public constructor(clip: AnimationClip3D, nodeIndex: number, window: WarpWindow3D, parent?: Matrix4) {
    const { begin, end, maxCorrection, maxCorrectionSpeed, maxSpeed, maxYaw = 0, maxYawSpeed = 0 } = window;

    if (
      !(begin >= 0 && begin < end && end <= clip.duration && maxSpeed > 0 && maxYaw <= Math.PI) ||
      ![maxCorrection, maxCorrectionSpeed, maxSpeed, maxYaw, maxYawSpeed].every(n => Number.isFinite(n) && n >= 0)
    ) {
      throw new RangeError('Invalid motion warp limits.');
    }

    this.duration = clip.duration;
    this.window = { ...window };
    this.basis = parent?.clone();
    this.read = clip.bindTranslation(nodeIndex);
    this.read(0, this.origin);
  }

  /** Match the final sample to a world destination. Reject excessive corrections instead of snapping at the end. */
  public match(start: Vector3Like, destination: Vector3Like, yaw = 0): WarpedMotion3D | null {
    const {
      duration,
      window: { begin, end, maxSpeed, maxCorrection, maxCorrectionSpeed, maxYaw = 0, maxYawSpeed = 0 },
    } = this;
    const base = new Vector3().copy(start);
    const out = new Vector3();

    const raw = (time: number): Vector3 => {
      this.read(time, out);
      out.subtract(this.origin);
      this.basis?.transformDirection(out, out);

      return out.add(base);
    };

    const error = new Vector3().copy(destination).subtract(raw(duration));
    const correction = error.length;
    const rate = 1.5 / (end - begin);

    if (
      !(
        correction <= maxCorrection &&
        correction * rate <= maxCorrectionSpeed &&
        Math.abs(yaw) <= maxYaw &&
        Math.abs(yaw) * rate <= maxYawSpeed
      )
    ) {
      return null;
    }

    const weight = (time: number): number => {
      if (!(time >= 0 && time <= duration)) {
        throw new RangeError('Time outside motion clip.');
      }

      const t = Math.min(1, Math.max(0, (time - begin) / (end - begin)));

      return t * t * (3 - 2 * t);
    };

    return Object.freeze({
      duration,
      maxSpeed,
      correction,
      position: (time: number) => raw(time).addScaledVector(error, weight(time)),
      yaw: (time: number) => yaw * weight(time),
    });
  }
}
