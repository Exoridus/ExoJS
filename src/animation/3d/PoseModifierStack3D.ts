import { Quaternion } from '#math/Quaternion';
import { Vector3 } from '#math/Vector3';
import type { Node3D } from '#rendering/3d/Node3D';

/** Modifies local pose positions and rotations for one sample. Apply the supplied weight once and leave the pose untouched at zero. */
export interface PoseModifier3D {
  /** Apply the supplied influence once to local position/rotation only. Zero must leave the pose unchanged. */
  apply(time: number, weight: number): void;
}

/** Places a weighted modifier in the pose, contact or finishing stage of the animation stack. */
export interface PosePass3D {
  readonly stage: 'pose' | 'contact' | 'finish';
  readonly modifier: PoseModifier3D;
  /** Live per-character influence in [0, 1]. */
  weight?: number;
}

class LocalPose {
  public readonly position = new Vector3();
  public readonly rotation = new Quaternion();

  public copy(source: Pick<Node3D, 'position' | 'rotation'>): void {
    this.position.copy(source.position);
    this.rotation.copy(source.rotation);
  }
}

class History {
  public readonly base = new LocalPose();
  public readonly previous = new LocalPose();
  public readonly current = new LocalPose();
  public readonly from = new LocalPose();
  public readonly before = new LocalPose();

  public constructor(public readonly joint: Node3D) {
    this.base.copy(joint);
  }

  public restore(): void {
    this.joint.position.copy(this.base.position);
    this.joint.rotation.copy(this.base.rotation);
  }

  public blend(travel: number, weight: number): void {
    const { joint, before, from } = this;
    joint.position
      .lerp(from.position, weight)
      .addScaledVector(from.position, travel * weight)
      .addScaledVector(before.position, -travel * weight);
    joint.rotation.slerp(scratch.copy(before.rotation).slerp(from.rotation, 1 + travel), weight);
  }
}

const scratch = new Quaternion();

/** Exclusive writer of a model's corrected local positions and rotations. Never include the movement owner or extracted motion joint. */
export class PoseModifierStack3D {
  private readonly history: History[];
  private readonly passes = { pose: [] as PosePass3D[], contact: [] as PosePass3D[], finish: [] as PosePass3D[] };
  private duration = 0;
  private elapsed = 0;
  private interval = 0;
  private outgoing = 0;
  private initialized = false;
  private busy = false;

  /** Include every joint a modifier can write. Pass order is stable within a stage. */
  public constructor(joints: readonly Node3D[], passes: readonly PosePass3D[]) {
    if (new Set(joints).size !== joints.length || joints.some(joint => joint.destroyed)) {
      throw new Error('Expected distinct live joints.');
    }

    this.history = joints.map(joint => new History(joint));

    for (const pass of passes) {
      this.passes[pass.stage].push(pass);
    }
  }

  /** Interrupt from the last published pose, carrying its velocity for up to two sample intervals. */
  public transition(seconds: number): void {
    if (this.busy || !Number.isFinite(seconds) || seconds < 0) {
      throw new RangeError('Invalid pose transition.');
    }

    this.duration = this.initialized ? seconds : 0;
    this.elapsed = 0;
    this.outgoing = this.interval;

    for (const h of this.history) {
      h.from.copy(h.current);
      h.before.copy(h.previous);
    }
  }

  /** Remove corrections and forget velocity before a discontinuous seek, replay or handoff. */
  public reset(): void {
    this.transition(0);
    this.initialized = false;
    this.interval = 0;

    for (const h of this.history) {
      h.restore();
    }
  }

  /**
   * Restore uncorrected FK, run native sampling and movement, then pose, inertia, contact and finish.
   * Supply clip-local seconds and elapsed simulation seconds. Use zero delta for a paused resample.
   */
  public evaluate(time: number, delta: number, sample: () => void): void {
    if (this.busy || !Number.isFinite(time) || time < 0 || !Number.isFinite(delta) || delta < 0) {
      throw new RangeError('Invalid pose evaluation.');
    }

    this.busy = true;

    try {
      for (const h of this.history) {
        h.restore();
      }

      sample();

      for (const h of this.history) {
        h.base.copy(h.joint);
      }

      this.run(this.passes.pose, time);
      const elapsed = this.elapsed + delta;

      if (elapsed < this.duration) {
        const t = elapsed / this.duration;
        const weight = (1 - t) * (1 - t) * (1 + 2 * t);
        const travel = this.outgoing ? 2 * Math.tanh(elapsed / (2 * this.outgoing)) : 0;

        for (const h of this.history) {
          h.blend(travel, weight);
        }
      }

      this.run(this.passes.contact, time);
      this.run(this.passes.finish, time);

      for (const h of this.history) {
        if (delta > 0 || !this.initialized) {
          h.previous.copy(this.initialized ? h.current : h.joint);
        }

        h.current.copy(h.joint);
      }

      this.elapsed = Math.min(elapsed, this.duration);

      if (delta > 0) {
        this.interval = this.initialized ? delta : 0;
      }

      this.initialized = true;
    } catch (error) {
      for (const h of this.history) {
        h.restore();
      }

      throw error;
    } finally {
      this.busy = false;
    }
  }

  private run(passes: readonly PosePass3D[], time: number): void {
    for (const { modifier, weight = 1 } of passes) {
      if (!(weight >= 0 && weight <= 1)) {
        throw new RangeError('Invalid pose influence.');
      }

      modifier.apply(time, weight);
    }
  }
}
