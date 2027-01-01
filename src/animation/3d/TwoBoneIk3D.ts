import { Matrix4 } from '#math/Matrix4';
import { Quaternion, type QuaternionLike } from '#math/Quaternion';
import { Vector3, type Vector3Like } from '#math/Vector3';
import type { Node3D } from '#rendering/3d/Node3D';

import { limbReach } from './limbReach';
import { validateIkScale } from './validateIkScale';

export interface LimbContact3D {
  /** Desired end joint and bend reference, both world points. */
  readonly target: Vector3Like;
  readonly pole?: Vector3Like;
  /** Blend from the current animated pose, in [0, 1]. */
  readonly weight?: number;
  /** Optional end orientation relative to its solved parent. */
  readonly endRotation?: QuaternionLike;
  /** Flexion in radians from straight. Defaults to the full [0, pi] range. */
  readonly minBend?: number;
  readonly maxBend?: number;
}

const origin = new Vector3();

const perpendicular = (axis: Vector3, out: Vector3): Vector3 => {
  if (Math.abs(axis.x) < 0.8) {
    out.set(1, 0, 0);
  } else {
    out.set(0, 1, 0);
  }

  return out.addScaledVector(axis, -out.dot(axis)).normalize();
};

const check = (point: Vector3Like): void => {
  if (!Number.isFinite(point.x) || !Number.isFinite(point.y) || !Number.isFinite(point.z)) {
    throw new RangeError('Expected a finite contact point.');
  }
};

/**
 * Analytic swing corrections for consecutive joints. Borrows nodes, preserves bone lengths and authored twist.
 * Ancestors of the end joint need finite, nonzero uniform absolute scale. The product of their
 * largest-to-smallest axis magnitude ratios may exceed 1 by at most 2e-5 for export roundoff.
 */
export class TwoBoneIk3D {
  private readonly a = new Vector3();
  private readonly b = new Vector3();
  private readonly c = new Vector3();
  private readonly axis = new Vector3();
  private readonly bend = new Vector3();
  private readonly elbow = new Vector3();
  private readonly goal = new Vector3();
  private readonly from = new Vector3();
  private readonly to = new Vector3();
  private readonly cross = new Vector3();
  private readonly inverse = new Matrix4();
  private readonly swing = new Quaternion();
  private readonly upper = new Quaternion();
  private readonly lower = new Quaternion();
  private readonly tip = new Quaternion();

  public constructor(
    private readonly root: Node3D,
    private readonly middle: Node3D,
    private readonly end: Node3D,
  ) {}

  /** Apply once after sampling. Returns the remaining world distance, including blending and reach limits. */
  public solve(contact: LimbContact3D): number {
    const { target, pole, weight = 1, minBend = 0, maxBend = Math.PI, endRotation } = contact;
    const { root, middle, end, a, b, c, axis, bend, elbow, goal } = this;

    const noisyScale = this.validateChain();
    this.validateContact(target, pole, endRotation, weight, minBend, maxBend);
    root.transform.toWorld(origin, a);
    middle.transform.toWorld(origin, b);
    end.transform.toWorld(origin, c);
    const first = a.distanceTo(b),
      second = b.distanceTo(c);

    if (!(first > 1e-9 && second > 1e-9) || !Number.isFinite(first + second)) {
      throw new RangeError('IK requires finite nonzero bones.');
    }

    if (!weight) {
      return c.distanceTo(target);
    }

    this.upper.copy(root.rotation).normalize();
    this.lower.copy(middle.rotation).normalize();
    const distance = axis.copy(target).subtract(a).length;

    if (distance < 1e-10) {
      axis.copy(b).subtract(a);
    }

    axis.normalize();
    bend.copy(pole ?? b).subtract(a);
    bend.addScaledVector(axis, -axis.dot(bend));

    if (bend.lengthSquared < 1e-18) {
      bend.copy(b).subtract(a);
      bend.addScaledVector(axis, -axis.dot(bend));
    }

    if (bend.lengthSquared < 1e-18) {
      perpendicular(axis, bend);
    } else {
      bend.normalize();
    }

    const low = limbReach(first, second, maxBend);
    const high = limbReach(first, second, minBend);
    const reach = Math.max(low, Math.min(distance, high));
    const along = reach > 1e-12 ? (((first - second) * (first + second)) / reach + reach) * 0.5 : 0;
    // Use the shorter side for the height when preserving the analytic lower direction.
    // Subtracting nearly equal upper lengths can otherwise erase the bend entirely.
    const heightSquared =
      noisyScale && second < first ? second * second - (reach - along) * (reach - along) : first * first - along * along;
    elbow
      .copy(a)
      .addScaledVector(axis, along)
      .addScaledVector(bend, Math.sqrt(Math.max(0, heightSquared)));
    goal.copy(a).addScaledVector(axis, reach);
    this.aim(root, a, b, elbow);
    middle.transform.toWorld(origin, b);
    end.transform.toWorld(origin, c);
    // A small scale error can move the elbow by more than the entire lower bone.
    // Preserve the analytic bend direction instead of chasing that positional error.
    this.aim(middle, b, c, goal, noisyScale ? elbow : b);

    if (weight < 1) {
      root.rotation.copy(this.upper.slerp(root.rotation, weight));
      middle.rotation.copy(this.lower.slerp(middle.rotation, weight));
    }

    if (endRotation) {
      end.rotation.slerp(this.tip, weight);
    }

    return end.transform.toWorld(origin, c).distanceTo(target);
  }

  private validateChain(): boolean {
    const { root, middle, end } = this;

    if (middle.parent !== root || end.parent !== middle || end.destroyed || middle.destroyed || root.destroyed) {
      throw new Error('IK requires three live consecutive joints.');
    }

    if (root.transform.pivot.lengthSquared !== 0 || middle.transform.pivot.lengthSquared !== 0 || end.transform.pivot.lengthSquared !== 0) {
      throw new RangeError('IK joint origins must be zero.');
    }

    return validateIkScale(middle, true);
  }

  private validateContact(
    target: Vector3Like,
    pole: Vector3Like | undefined,
    endRotation: QuaternionLike | undefined,
    weight: number,
    minBend: number,
    maxBend: number,
  ): void {
    if (!(weight >= 0 && weight <= 1 && minBend >= 0 && minBend <= maxBend && maxBend <= Math.PI)) {
      throw new RangeError('Invalid IK weight or bend range.');
    }

    check(target);

    if (pole) {
      check(pole);
    }

    if (endRotation) {
      this.tip.copy(endRotation).normalize();
    }
  }

  private aim(node: Node3D, pivot: Vector3, child: Vector3, desired: Vector3, desiredPivot = pivot): void {
    const { from, to, cross, inverse, swing } = this;
    from.copy(child).subtract(pivot);
    to.copy(desired).subtract(desiredPivot);

    // Transform BOTH directions before crossing. This also handles reflected parents.
    if (node.parent) {
      node.parent.transform.getInverseWorldMatrix(inverse);
      inverse.transformDirection(from, from);
      inverse.transformDirection(to, to);
    }

    from.normalize();
    to.normalize();
    cross.crossVectors(from, to);
    const cosine = from.dot(to);

    if (cosine < 0 && cross.lengthSquared < 1e-24) {
      swing.setFromAxisAngle(perpendicular(from, cross), Math.PI);
    } else {
      swing.set(cross.x, cross.y, cross.z, 1 + cosine).normalize();
    }

    node.rotation.premultiply(swing).normalize();
  }
}
