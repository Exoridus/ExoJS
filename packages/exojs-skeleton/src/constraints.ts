import { apply as applyPoint, applyInverse, applyInverseLinear, degrees, shortestArc } from './math';
import type { ConstraintData } from './SkeletonData';
import type { BoneInherit } from './SkeletonDefinition';

/**
 * Pose access a constraint works with. Bones are addressed by index; world
 * values are skeleton-space and valid for every bone before the constraint
 * runs.
 */
export interface ConstraintPose {
  /** Local `x, y, rotation, scaleX, scaleY` per bone. */
  readonly local: Float64Array;
  /**
   * Skeleton-space transforms, six numbers per bone. Read only: change a bone
   * through `local` and {@link updateBone} or {@link updateFrom}; a direct
   * write is not tracked and can outlive the constraint.
   */
  readonly world: Float64Array;
  parentOf(bone: number): number;
  /**
   * Write the basis `[a, b, c, d]` through which `bone` receives its parent's
   * transform to `out[0..3]`: a direction in the bone's parent frame maps to
   * a skeleton-space direction through it. Identity for a root bone.
   */
  inheritedBasis(bone: number, out: Float64Array): void;
  inheritOf(bone: number): BoneInherit;
  /** Recompute the world transform of `bone` alone from its parent. */
  updateBone(bone: number): void;
  /** Recompute world transforms from `bone` on, in hierarchy order. */
  updateFrom(bone: number): void;
}

/**
 * A pose adjustment applied after animation and `onPose` handlers, in the
 * order constraints appear in {@link Skeleton.constraints}. Implementations
 * must leave the world transforms of every bone they change up to date.
 */
export interface SkeletonConstraint {
  readonly name: string;
  /** 0 disables the constraint, 1 applies it fully. */
  mix: number;
  apply(pose: ConstraintPose): void;
}

const scratch = new Float64Array(4);
/** Aim arguments, passed through memory rather than as call arguments: a non-inlined call boxes double arguments. */
const aim = new Float64Array(5);
const identity = new Float64Array([1, 0, 0, 1, 0, 0]);
const basis = new Float64Array(4);

/**
 * Rotate `bone` so the local direction `(localX, localY)` points at the
 * skeleton-space point `(x, y)`, blended by `mix`.
 */
export const aimBone = (pose: ConstraintPose, bone: number, x: number, y: number, localX: number, localY: number, mix: number): void => {
  aim[0] = x;
  aim[1] = y;
  aim[2] = localX;
  aim[3] = localY;
  aim[4] = mix;
  aimFromScratch(pose, bone);
};

/** {@link aimBone} with its arguments in {@link aim}. */
const aimFromScratch = (pose: ConstraintPose, bone: number): void => {
  const x = aim[0]!;
  const y = aim[1]!;
  const localX = aim[2]!;
  const localY = aim[3]!;
  const mix = aim[4]!;
  const o = bone * 6;
  const inherit = pose.inheritOf(bone);
  let dx = x - pose.world[o + 4]!;
  let dy = y - pose.world[o + 5]!;
  // The parent's reflection is gone, but the bone's own signed scale
  // still acts on the aimed vector before its local rotation.
  const r = bone * 5 + 2;
  let angle =
    inherit === 'noRotationOrReflection'
      ? Math.atan2(localY * pose.local[r + 2]!, localX * pose.local[r + 1]!)
      : Math.atan2(localY, localX);

  pose.inheritedBasis(bone, basis);

  if (inherit === 'noScale' || inherit === 'noScaleOrReflection') {
    // The bone's axes are orthonormal around the direction its +x axis maps
    // to, so turn the target direction back by the local angle (mirrored
    // under a reflecting parent) to get that +x direction, then aim +x at it.
    const turn = inherit === 'noScale' && basis[0]! * basis[3]! - basis[1]! * basis[2]! < 0 ? -angle : angle;
    const cos = Math.cos(turn);
    const sin = Math.sin(turn);
    const tx = dx;

    dx = tx * cos + dy * sin;
    dy = dy * cos - tx * sin;
    angle = 0;
  }

  scratch[0] = dx;
  scratch[1] = dy;
  applyInverseLinear(basis, 0, scratch, inherit);

  if (scratch[0] === 0 && scratch[1] === 0) {
    return;
  }

  const target = (angle - Math.atan2(scratch[1], scratch[0])) * degrees;

  pose.local[r] = pose.local[r]! + shortestArc(pose.local[r]!, target) * mix;
};

/** Built-in one- and two-bone IK: aims a bone, or bends a limb analytically, toward a target bone. */
export class IkConstraint implements SkeletonConstraint {
  public readonly name: string;
  public mix: number;
  /** 1 or -1: which side a two-bone limb bends to. */
  public bend: 1 | -1;
  /** Bone index the chain reaches for. Move that bone to steer the limb. */
  public target: number;
  public readonly bones: readonly number[];

  /** @param _tipLength Length of the last bone, from its data; a two-bone limb needs it to know its reach. */
  public constructor(
    data: ConstraintData,
    private readonly _tipLength: number,
  ) {
    this.name = data.name;
    this.mix = data.mix;
    this.bend = data.bend;
    this.target = data.target;
    this.bones = data.bones;
  }

  public apply(pose: ConstraintPose): void {
    if (this.mix <= 0) {
      return;
    }

    const world = pose.world;
    const gx = world[this.target * 6 + 4]!;
    const gy = world[this.target * 6 + 5]!;

    if (this.bones.length === 1) {
      const bone = this.bones[0]!;

      aimBone(pose, bone, gx, gy, 1, 0, this.mix);
      pose.updateFrom(bone);

      return;
    }

    const upper = this.bones[0]!;
    const lower = this.bones[1]!;
    const u = upper * 6;
    const l = lower * 6;
    const px = world[u + 4]!;
    const py = world[u + 5]!;
    const cx = world[l + 4]!;
    const cy = world[l + 5]!;

    applyPoint(world, l, this._tipLength, 0, scratch);

    const l1 = Math.sqrt((cx - px) ** 2 + (cy - py) ** 2);
    const l2 = Math.sqrt((scratch[0]! - cx) ** 2 + (scratch[1]! - cy) ** 2);
    const distance = Math.sqrt((gx - px) ** 2 + (gy - py) ** 2);

    if (l1 > 0 && l2 > 0 && distance > 0) {
      const d = Math.min(l1 + l2, Math.max(Math.abs(l1 - l2) + 1e-6, distance));
      const cos = Math.min(1, Math.max(-1, (l1 * l1 + d * d - l2 * l2) / (2 * l1 * d)));
      const angle = Math.atan2(gy - py, gx - px) + this.bend * Math.acos(cos);
      const localX = pose.local[lower * 5]!;
      const localY = pose.local[lower * 5 + 1]!;

      aimBone(pose, upper, px + Math.cos(angle) * l1, py + Math.sin(angle) * l1, localX, localY, this.mix);
      pose.updateFrom(upper);
    }

    aimBone(pose, lower, gx, gy, 1, 0, this.mix);
    pose.updateFrom(lower);
  }
}

/**
 * Built-in FABRIK chain solver for tentacles, tails and segmented bodies.
 * With a free root (`fixedRoot: false`) the whole chain trails behind its
 * tip, which makes a body follow its head.
 */
export class ChainConstraint implements SkeletonConstraint {
  public readonly name: string;
  public mix: number;
  public target: number;
  public fixedRoot: boolean;
  public iterations: number;
  /** Distance below which the tip counts as having reached the target. */
  public tolerance = 0.01;
  public readonly bones: readonly number[];

  private readonly _joints: Float64Array;
  private readonly _lengths: Float64Array;
  private readonly _trailJoints: Float64Array;
  private readonly _trailInputs: Float64Array;
  private _trailValid = false;
  private _world: Float64Array | null = null;

  /** @param _tipLength Length of the last bone, from its data. */
  public constructor(
    data: ConstraintData,
    private readonly _tipLength: number,
  ) {
    this.name = data.name;
    this.mix = data.mix;
    this.target = data.target;
    this.fixedRoot = data.fixedRoot;
    this.iterations = data.iterations;
    this.bones = data.bones;
    this._joints = new Float64Array((data.bones.length + 1) * 2);
    this._lengths = new Float64Array(data.bones.length);
    this._trailJoints = new Float64Array(this._joints.length);
    this._trailInputs = new Float64Array(data.bones.length * 5 + 6);
  }

  /** @internal Discard the free-root solver's history, not the authored bone pose. */
  public _resetTrail(): void {
    this._trailValid = false;
  }

  public apply(pose: ConstraintPose): void {
    if (this.mix <= 0) {
      this._resetTrail();

      return;
    }

    const world = pose.world;
    const joints = this._joints;
    const lengths = this._lengths;

    this._world = world;
    const count = this.bones.length;
    const gx = world[this.target * 6 + 4]!;
    const gy = world[this.target * 6 + 5]!;
    let reach = 0;

    for (let i = 0; i < count; i++) {
      const o = this.bones[i]! * 6;

      joints[i * 2] = world[o + 4]!;
      joints[i * 2 + 1] = world[o + 5]!;
    }

    applyPoint(world, this.bones[count - 1]! * 6, this._tipLength, 0, joints, count * 2);

    for (let i = 0; i < count; i++) {
      lengths[i] = Math.sqrt((joints[i * 2 + 2]! - joints[i * 2]!) ** 2 + (joints[i * 2 + 3]! - joints[i * 2 + 1]!) ** 2);
      reach += lengths[i]!;
    }

    const rootX = joints[0]!;
    const rootY = joints[1]!;

    if (!this.fixedRoot) {
      // The trailing chain deliberately retains its *unblended* solution as
      // the next solver seed. Blending still starts from the current input
      // pose, so partial mix cannot feed its own output back into the base.
      if (this._sameTrailInputs(pose)) {
        joints.set(this._trailJoints);
      }

      this._reachBackward(this.target);
      this._trailJoints.set(joints);
      this._trailValid = true;
    } else if (Math.sqrt((gx - rootX) ** 2 + (gy - rootY) ** 2) >= reach) {
      const angle = Math.atan2(gy - rootY, gx - rootX);

      for (let i = 0; i < count; i++) {
        joints[i * 2 + 2] = joints[i * 2]! + Math.cos(angle) * lengths[i]!;
        joints[i * 2 + 3] = joints[i * 2 + 1]! + Math.sin(angle) * lengths[i]!;
      }
    } else {
      for (let pass = 0; pass < this.iterations; pass++) {
        this._reachBackward(this.target);
        joints[0] = rootX;
        joints[1] = rootY;
        this._reachForward();

        if (Math.sqrt((joints[count * 2]! - gx) ** 2 + (joints[count * 2 + 1]! - gy) ** 2) < this.tolerance) {
          break;
        }
      }
    }

    if (this.fixedRoot) {
      this._resetTrail();
    }

    this._write(pose);
  }

  /** A change to the chain's authored input or parent frame reseeds its trajectory. */
  private _sameTrailInputs(pose: ConstraintPose): boolean {
    const inputs = this._trailInputs;
    let same = this._trailValid;
    let offset = 0;

    for (const bone of this.bones) {
      const start = bone * 5;

      for (let i = 0; i < 5; i++) {
        const value = pose.local[start + i]!;

        same &&= inputs[offset] === value;
        inputs[offset++] = value;
      }
    }

    const parent = pose.parentOf(this.bones[0]!);
    const frame = parent < 0 ? identity : pose.world;
    const start = parent < 0 ? 0 : parent * 6;

    for (let i = 0; i < 6; i++) {
      const value = frame[start + i]!;

      same &&= inputs[offset] === value;
      inputs[offset++] = value;
    }

    return same;
  }

  /** Tip to the target bone, then every joint toward its successor. */
  private _reachBackward(target: number): void {
    const joints = this._joints;
    const count = this.bones.length;
    const world = this._world!;

    joints[count * 2] = world[target * 6 + 4]!;
    joints[count * 2 + 1] = world[target * 6 + 5]!;

    for (let i = count - 1; i >= 0; i--) {
      place(joints, i, i + 1, this._lengths, i);
    }
  }

  /** Root fixed, every joint toward its predecessor. */
  private _reachForward(): void {
    const joints = this._joints;

    for (let i = 0; i < this.bones.length; i++) {
      place(joints, i + 1, i, this._lengths, i);
    }
  }

  private _write(pose: ConstraintPose): void {
    const joints = this._joints;
    const count = this.bones.length;
    const root = this.bones[0]!;

    if (!this.fixedRoot) {
      const parent = pose.parentOf(root);
      const o = root * 5;

      if (parent < 0) {
        scratch[0] = joints[0]!;
        scratch[1] = joints[1]!;
      } else {
        applyInverse(pose.world, parent * 6, joints[0]!, joints[1]!, scratch);
      }

      pose.local[o] = pose.local[o]! + (scratch[0]! - pose.local[o]!) * this.mix;
      pose.local[o + 1] = pose.local[o + 1]! + (scratch[1]! - pose.local[o + 1]!) * this.mix;
    }

    for (let i = 0; i < count; i++) {
      const bone = this.bones[i]!;
      const next = i + 1 < count ? this.bones[i + 1]! : -1;

      pose.updateBone(bone);
      aim[0] = joints[i * 2 + 2]!;
      aim[1] = joints[i * 2 + 3]!;
      aim[2] = next < 0 ? 1 : pose.local[next * 5]!;
      aim[3] = next < 0 ? 0 : pose.local[next * 5 + 1]!;
      aim[4] = this.mix;
      aimFromScratch(pose, bone);
      pose.updateBone(bone);
    }

    pose.updateFrom(root);
  }
}

/** Move joint `index` to segment length `lengths[segment]` from joint `anchor`, along their current direction. */
const place = (joints: Float64Array, index: number, anchor: number, lengths: Float64Array, segment: number): void => {
  const length = lengths[segment]!;
  const ax = joints[anchor * 2]!;
  const ay = joints[anchor * 2 + 1]!;
  const dx = joints[index * 2]! - ax;
  const dy = joints[index * 2 + 1]! - ay;
  const distance = Math.sqrt(dx ** 2 + dy ** 2);

  if (distance === 0) {
    joints[index * 2] = ax + length;
    joints[index * 2 + 1] = ay;

    return;
  }

  joints[index * 2] = ax + (dx / distance) * length;
  joints[index * 2 + 1] = ay + (dy / distance) * length;
};
