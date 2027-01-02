import { Matrix4 } from '#math/Matrix4';
import { Quaternion, type QuaternionLike } from '#math/Quaternion';
import { Vector3 } from '#math/Vector3';
import type { Node3D } from '#rendering/3d/Node3D';

import { limbReach } from './limbReach';
import type { PoseModifier3D } from './PoseModifierStack3D';
import { type LimbContact3D, TwoBoneIk3D } from './TwoBoneIk3D';
import { validateIkScale } from './validateIkScale';

/** Three consecutive joints and their world-space target. Adjust the weight to ease a contact in or out. */
export interface LimbGoal3D extends Omit<LimbContact3D, 'endRotation' | 'weight'> {
  readonly root: Node3D;
  readonly middle: Node3D;
  readonly end: Node3D;
  /** Optional absolute orientation of the end joint, including its authored axis convention. */
  readonly worldRotation?: QuaternionLike;
  /** Relative pull on the pelvis and local pose influence in [0, 1]. Defaults to 1. */
  weight?: number;
}

/** Limit pelvis travel and set when the solver stops refining the shared offset for all active limbs. */
export interface MultiLimbIkOptions3D {
  /** Maximum solver displacement in world units before stack inertia. Zero fixes the pelvis. */
  readonly maxShift: number;
  /** Maximum simultaneous projections per sample, from 1 to 64. Defaults to 12. */
  readonly iterations?: number;
  /** Stop when the pelvis step is at most this many world units. Defaults to 0.00001. */
  readonly tolerance?: number;
}

const origin = new Vector3();

// Avoid the variadic hypot path for ordinary per-iteration distances.
const length = (v: Vector3): number => {
  const squared = v.lengthSquared;

  return Number.isFinite(squared) ? Math.sqrt(squared) : v.length;
};

class Limb {
  public readonly goal: LimbGoal3D;
  public readonly solver: TwoBoneIk3D;
  public readonly contact: LimbContact3D & { weight: number };
  public readonly offset = new Vector3();
  public readonly direction = new Vector3();
  public near = 0;
  public low = 0;
  public high = 0;

  public constructor(goal: LimbGoal3D) {
    const { root, middle, end, target, pole, worldRotation, minBend = 0, maxBend = Math.PI } = goal;

    if (!(minBend >= 0 && minBend <= maxBend && maxBend <= Math.PI)) {
      throw new RangeError('Invalid IK bend range.');
    }

    this.goal = {
      root,
      middle,
      end,
      target,
      ...(worldRotation && { worldRotation }),
      get weight() {
        return goal.weight ?? 1;
      },
    };
    this.solver = new TwoBoneIk3D(root, middle, end);
    this.contact = { target, ...(pole && { pole }), minBend, maxBend, weight: 1 };
  }
}

/**
 * Coordinate disjoint two-bone limbs by translating one visual pelvis. Install in the pose
 * stage of {@link PoseModifierStack3D} with all `joints`. Keep movement and extracted motion above it.
 *
 * @remarks
 * Solve before interruption blending so a previous pelvis offset cannot be added twice.
 * During a transition the stack eases the solved pose, so contacts may slide until it finishes.
 * Bind consecutive joints below the pelvis with positive uniform ancestor scales.
 * The same export roundoff allowance as {@link TwoBoneIk3D} applies. Nonuniform scale animation
 * on these ancestors is unsupported. Construction captures joint, target, pole and rotation references
 * and bend limits. Mutate the borrowed points and rotations in place or update goal weights before evaluation. The solver projects
 * the shared offset into each limb's reach interval, averages corrections and limits travel.
 * The strongest active goal scales the final pelvis displacement. The pass weight fades all corrections.
 * Conflicting goals can retain error. Bend bounds constrain the analytic solution before blending.
 * There is no spine rotation, balance simulation or history across samples.
 */
export class MultiLimbIk3D implements PoseModifier3D {
  public readonly joints: readonly Node3D[];
  private readonly limbs: Limb[];
  private readonly owned = new Set<Node3D>();
  private readonly shift = new Vector3();
  private readonly step = new Vector3();
  private readonly delta = new Vector3();
  private readonly inverse = new Matrix4();
  private readonly rotation = new Quaternion();
  private readonly targetRotation = new Quaternion();
  private readonly maxShift: number;
  private readonly iterations: number;
  private readonly tolerance: number;
  /** Projection steps used by the last sample. */
  public steps = 0;
  /** Largest active end position error in world units after solver influence, before stack inertia. */
  public residual = 0;

  public constructor(
    private readonly pelvis: Node3D,
    goals: readonly LimbGoal3D[],
    options: MultiLimbIkOptions3D,
  ) {
    const { maxShift, iterations = 12, tolerance = 1e-5 } = options;

    if (
      goals.length === 0 ||
      !Number.isFinite(maxShift) ||
      maxShift < 0 ||
      !Number.isInteger(iterations) ||
      iterations < 1 ||
      iterations > 64 ||
      !Number.isFinite(tolerance) ||
      tolerance < 0
    ) {
      throw new RangeError('Invalid multi-limb IK configuration.');
    }

    this.maxShift = maxShift;
    this.iterations = iterations;
    this.tolerance = tolerance;
    this.limbs = goals.map(goal => new Limb(goal));

    for (const {
      goal: { root, middle, end },
    } of this.limbs) {
      this.owned.add(root).add(middle).add(end);
    }

    if (this.owned.has(pelvis) || this.owned.size !== goals.length * 3) {
      throw new Error('IK requires disjoint limbs.');
    }

    this.joints = Object.freeze([pelvis, ...this.owned]);

    for (const { goal } of this.limbs) {
      this.checkBranch(goal);
    }
  }

  private checkBranch({ root, middle, end }: LimbGoal3D): void {
    if (end.parent !== middle || middle.parent !== root || end.destroyed || middle.destroyed || root.destroyed || this.pelvis.destroyed) {
      throw new Error('IK requires live consecutive joints.');
    }

    if (root.transform.pivot.lengthSquared || middle.transform.pivot.lengthSquared || end.transform.pivot.lengthSquared) {
      throw new RangeError('IK joint origins must be zero.');
    }

    validateIkScale(middle, false);

    for (let node = root.parent; node !== this.pelvis; node = node.parent) {
      if (!node || this.owned.has(node)) {
        throw new Error('Each limb must branch independently below the pelvis.');
      }
    }
  }

  private measure(limb: Limb): number {
    const { goal, contact, offset, direction } = limb;
    const { root, middle, end, weight = 1, worldRotation } = goal;
    this.checkBranch(goal);

    if (!(weight >= 0 && weight <= 1)) {
      throw new RangeError('Invalid limb weight.');
    }

    if (!weight) {
      return 0;
    }

    if (contact.pole && !Number.isFinite(this.delta.copy(contact.pole).length)) {
      throw new RangeError('Invalid IK pole.');
    }

    if (worldRotation) {
      this.rotation.copy(worldRotation).normalize();
    }

    root.transform.toWorld(origin, offset);
    middle.transform.toWorld(origin, direction);
    end.transform.toWorld(origin, this.delta);
    const first = offset.distanceTo(direction);
    const second = direction.distanceTo(this.delta);

    if (!(first > 1e-9 && second > 1e-9) || !Number.isFinite(first + second)) {
      throw new RangeError('IK requires finite nonzero bones.');
    }

    // A center target has no unique projection. Keep the sampled upper axis through roundoff.
    limb.near = (first + second) * 1e-6;
    limb.low = limbReach(first, second, contact.maxBend ?? Math.PI);
    limb.high = limbReach(first, second, contact.minBend ?? 0);
    direction.subtract(offset).normalize();
    offset.multiplyScalar(-1).add(contact.target);

    if (!Number.isFinite(offset.length)) {
      throw new RangeError('Invalid IK position.');
    }

    return weight;
  }

  private project(total: number): void {
    const { step, shift, delta } = this;

    while (this.steps < this.iterations) {
      this.steps++;
      step.set(0, 0, 0);

      for (const { offset, low, high, contact, direction, near } of this.limbs) {
        if (contact.weight === 0) {
          continue;
        }

        const distance = length(delta.copy(offset).subtract(shift));
        const error = distance - Math.max(low, Math.min(distance, high));

        if (error !== 0) {
          step.addScaledVector(distance > near ? delta.multiplyScalar(1 / distance) : direction, error * (contact.weight / total));
        }
      }

      step.add(shift);
      const travel = length(step);

      if (travel > this.maxShift) {
        step.multiplyScalar(this.maxShift / travel);
      }

      const change = length(delta.copy(step).subtract(shift));
      shift.copy(step);

      if (change <= this.tolerance) {
        break;
      }
    }
  }

  /** Apply once to fresh FK. The stack restores the sampled pose if any goal fails. */
  public apply(_time: number, weight = 1): void {
    if (!(weight >= 0 && weight <= 1)) {
      throw new RangeError('Invalid IK influence.');
    }

    this.steps = 0;
    this.residual = 0;

    if (!weight) {
      return;
    }

    const { pelvis, shift, inverse, rotation } = this;
    let total = 0;
    let influence = 0;

    for (const limb of this.limbs) {
      const pull = this.measure(limb);
      limb.contact.weight = pull;
      total += pull;
      influence = Math.max(influence, pull);
    }

    if (!total) {
      return;
    }

    shift.set(0, 0, 0);

    if (this.maxShift) {
      this.project(total);

      if (pelvis.parent) {
        pelvis.parent.transform.getInverseWorldMatrix(inverse).transformDirection(shift, shift);
      }

      pelvis.position.addScaledVector(shift, weight * influence);
    }

    for (const { solver, goal, contact } of this.limbs) {
      const { middle, end, worldRotation } = goal;
      contact.weight *= weight;

      if (!contact.weight) {
        continue;
      }

      this.residual = Math.max(this.residual, solver.solve(contact));

      if (worldRotation) {
        rotation.identity();

        for (let node: Node3D | null = middle; node; node = node.parent) {
          rotation.premultiply(this.targetRotation.copy(node.rotation).normalize());
        }

        end.rotation.slerp(this.targetRotation.copy(worldRotation).normalize().premultiply(rotation.invert()), contact.weight);
      }
    }
  }
}
