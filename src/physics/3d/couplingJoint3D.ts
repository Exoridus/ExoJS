import type { Vector3Like } from '#math/Vector3';

import { AngularResponse, type Body } from './Body';
import { Joint, type JointAnchors3D, type PhysicsJoint3D } from './joint3D';
import { clamp, dot, Rot, scalar, validate, Vec } from './math';

/** Specifies the rotation axis of each body and the gear ratio that couples them. */
export interface GearJointOptions3D extends Omit<JointAnchors3D, 'anchorA' | 'anchorB'> {
  /** Fixed world shaft direction for A. Provide a bearing separately. */
  axisA: Vector3Like;
  /** Fixed world shaft direction for B. */
  axisB: Vector3Like;
  /** Signed coefficient on B. Positive ratios give opposite directions. */
  ratio: number;
}

export interface GearJoint3D extends PhysicsJoint3D {
  readonly type: 'gear';
}

class Shaft {
  public readonly direction = new Vec();
  private readonly _axis = new Vec();
  private readonly _initial = new Rot();
  private readonly _relative = new Rot();
  private _angle = 0;

  public constructor(body: Body, axis: Vector3Like) {
    if (dot(validate(axis), axis) < 1e-20) {
      throw new RangeError('Expected a nonzero shaft axis.');
    }

    this._axis.copy(axis).normalize();
    this._initial.inverse(body.rotation);
  }

  public update(body: Body): number {
    const q = this._relative.mul(body.rotation, this._initial);
    const n = this._axis;
    const projected = dot(q, n);
    const denominator = q.w * q.w + projected * projected;

    if (denominator < 1e-10) {
      // A bearing turned through a half turn has no defined shaft twist.
      this.direction.copy(n);

      return this._angle;
    }

    this.direction
      .cross(q, n)
      .scale(q.w)
      .add(n, q.w * q.w)
      .add(q, projected)
      .scale(1 / denominator);
    const angle = 2 * Math.atan2(projected, q.w);
    const turn = 2 * Math.PI;
    this._angle = angle + turn * Math.round((this._angle - angle) / turn);

    return this._angle;
  }

  public reseed(): void {
    this._angle = 0;
  }
}

/** Hold the weighted sum of the shaft twists at its creation value. Shaft positions remain free. */
export const GearJoint3D: new (options: GearJointOptions3D) => GearJoint3D = class extends Joint {
  declare public readonly type: 'gear';
  private readonly _shaftA;
  private readonly _shaftB;
  private readonly _ratio;

  public constructor(options: GearJointOptions3D) {
    super(options.a as Body, options.b as Body, { ...options, type: 'gear' });
    this._shaftA = new Shaft(this.a, options.axisA);
    this._shaftB = new Shaft(this.b, options.axisB);
    this._ratio = scalar(options.ratio);

    if (Math.abs(this._ratio) < 1e-12) {
      throw new RangeError('Expected a nonzero gear ratio.');
    }
  }

  public override reset(discontinuous = false): void {
    super.reset(discontinuous);

    if (discontinuous) {
      this._shaftA.reseed();
      this._shaftB.reseed();
    }
  }

  public override supports(): boolean {
    return false;
  }

  public override prepare(h: number): void {
    this._beginRows(h);
    const error = this._shaftA.update(this.a) + this._ratio * this._shaftB.update(this.b);
    const first = this._shaftA.direction;
    const second = this._shaftB.direction.scale(this._ratio);
    const largest = dot(first, first) > dot(second, second) ? first : second;
    const row = this._row(largest, true, clamp((-0.22 * error) / h, 10));
    // Both gradients have the same sign for external gears. Equation subtracts A's response.
    row._ja.copy(first).scale(-1);
    row._jb.copy(second);
    row.response(this.a, this.b, this._ra, this._rb);
    this._correct = error !== 0;
    this._bilateral = 1;
  }

  public override refreshResponses(): void {
    const row = this._rows[0]!;
    this.load?.angular.add(row._axis, row._impulse);
    this._shaftA.update(this.a);
    this._shaftB.update(this.b);
    row._ja.copy(this._shaftA.direction).scale(-1);
    row._jb.copy(this._shaftB.direction).scale(this._ratio);
    row._axis.copy(dot(row._ja, row._ja) > dot(row._jb, row._jb) ? this._shaftA.direction : row._jb);
    this.load?.angular.add(row._axis, -row._impulse);
    row.response(this.a, this.b, this._ra, this._rb);
  }
};

export interface PulleyJointOptions3D extends JointAnchors3D {
  /** Fixed guides in world meters. */
  guideA: Vector3Like;
  guideB: Vector3Like;
  /** Positive length coefficient on B. Defaults to one. */
  ratio?: number;
  /** Maximum weighted length in meters. Omit to use the initial length. */
  length?: number;
}

export interface PulleyJoint3D extends PhysicsJoint3D {
  readonly type: 'pulley';
}

class Leg {
  public readonly direction = new Vec();
  private readonly _angular = new Vec();
  private readonly _response = new AngularResponse();
  private readonly _guide;
  public inverseMass = 0;

  public constructor(
    private readonly _body: Body,
    guide: Vector3Like,
    private readonly _ratio: number,
  ) {
    this._guide = new Vec().copy(validate(guide));
  }

  public update(arm: Vec): number {
    const n = this.direction.sub(this._body.centerOfMass, this._guide).add(arm);
    const length = Math.sqrt(dot(n, n));

    if (length > 0) {
      n.scale(this._ratio / length);
    }

    this._angular.cross(arm, n);
    this._body.inverseRow(this._response, this._angular);
    this.inverseMass = this._body.invMass * dot(n, n) + this._response.inverseMass;

    return length * this._ratio;
  }

  public speed(split: boolean): number {
    const b = this._body;

    return dot(this.direction, split ? b.push : b.linearVelocity) + dot(this._angular, split ? b.turn : b.angularVelocity);
  }

  public apply(value: number, split: boolean): void {
    const b = this._body;

    if (!b.invMass || !value) {
      return;
    }

    if (split) {
      b.split = true;
      b.push.add(this.direction, value * b.invMass);
      b.turn.add(this._response, value);
    } else {
      b.linearVelocity.add(this.direction, value * b.invMass);
      b.angularVelocity.add(this._response, value);
    }
  }
}

/** Limit the weighted length over two fixed world guides. Slack produces no force. */
export const PulleyJoint3D: new (options: PulleyJointOptions3D) => PulleyJoint3D = class extends Joint {
  declare public readonly type: 'pulley';
  private readonly _left;
  private readonly _right;
  private readonly _loaded;
  private readonly _maximum;
  private _impulse = 0;
  private _split = 0;
  private _speedLimit = 0;
  private _bias = 0;
  private _mass = 0;

  public constructor(options: PulleyJointOptions3D) {
    super(options.a as Body, options.b as Body, { ...options, type: 'pulley' });
    const ratio = scalar(options.ratio ?? 1, 1e-12);
    this._left = new Leg(this.a, options.guideA, 1);
    this._right = new Leg(this.b, options.guideB, ratio);
    this._loaded = ratio > 1 ? this._right : this._left;
    this._maximum = scalar(options.length ?? this._left.update(this._ra) + this._right.update(this._rb), 1e-12);
  }

  public override reset(discontinuous = false): void {
    super.reset(discontinuous);
    this._impulse = this._split = 0;
  }

  public override supports(): boolean {
    return this._impulse < 0;
  }

  public override prepare(h: number): void {
    this._beginRows(h);
    const slack = this._maximum - this._left.update(this._ra) - this._right.update(this._rb);
    const k = this._left.inverseMass + this._right.inverseMass;
    this._mass = k > 0 ? 1 / k : 0;
    this._speedLimit = Math.max(0, slack / h);
    this._bias = Math.max(-10, Math.min(0, (0.22 * slack) / h));
    this._split = 0;

    if (!this._mass || slack > 1e-9) {
      this._impulse = 0;
    }
  }

  public override warm(): void {
    this._left.apply(this._impulse, false);
    this._right.apply(this._impulse, false);
  }

  private _tension(limit: number): void {
    const next = Math.min(0, this._impulse + this._mass * (limit - this._left.speed(false) - this._right.speed(false)));
    const delta = next - this._impulse;
    this._impulse = next;
    this._left.apply(delta, false);
    this._right.apply(delta, false);
  }

  public override solve(): void {
    this._tension(this._speedLimit);
    this.coupleSplit();
  }

  public override coupleSplit(): void {
    const speed = this._left.speed(false) + this._right.speed(false) + this._left.speed(true) + this._right.speed(true);
    const next = Math.min(0, this._split + this._mass * (this._bias + this._speedLimit - speed));
    const delta = next - this._split;
    this._split = next;
    this._left.apply(delta, true);
    this._right.apply(delta, true);
  }

  public override solveImpactReaction(): void {
    if (!this._speedLimit) {
      this._tension(0);
    }
  }

  public override converged(tolerance: number): boolean {
    const speed = this._left.speed(false) + this._right.speed(false) - this._speedLimit;
    const split = speed + this._left.speed(true) + this._right.speed(true) - this._bias;

    return speed <= tolerance && (!this._impulse || speed >= -tolerance) && split <= tolerance && (!this._split || split >= -tolerance);
  }

  public override captureLoad(): void {
    this.load?.linear.add(this._loaded.direction, this._impulse);
  }
};
