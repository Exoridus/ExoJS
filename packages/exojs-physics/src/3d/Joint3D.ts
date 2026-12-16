import type { Vector3Like as V } from '@codexo/exojs/spatial';

import { AngularResponse, type Body } from './Body';
import { clamp, dot, Rot, scalar, validate, Vec, zero } from './math';
import type { PhysicsBody3D } from './PhysicsBody3D';

/** Local anchors are measured from the authored body origins. */
export interface JointAnchors3D {
  a: PhysicsBody3D;
  b: PhysicsBody3D;
  anchorA?: V;
  anchorB?: V;
  /** Permit collision between connected bodies. Defaults to false. */
  collideConnected?: boolean;
}

/** Angular limits are radians about the initial relative pose. Slider limits are signed anchor separations in meters. */
export type JointOptions3D = JointAnchors3D &
  (
    | { type: 'fixed' | 'ball' }
    | { type: 'distance'; length?: number }
    | { type: 'spring'; length?: number; frequency: number; dampingRatio?: number }
    | {
        type: 'cone-twist';
        /** Nonzero axis local to A. B captures the coincident axis at creation. */
        axis: V;
        /** Maximum swing from the axis in radians, from zero to pi. */
        swing: number;
        /** Lower twist limit in radians relative to the creation pose. Omit for no lower stop. */
        min?: number;
        /** Upper twist limit in radians relative to the creation pose. Omit for no upper stop. */
        max?: number;
      }
    | { type: 'hinge' | 'slider'; axis: V; min?: number; max?: number; motorSpeed?: number; maxForce?: number }
  );

/** Owned by the world. Removing either endpoint also removes this joint. */
export interface PhysicsJoint3D {
  readonly a: PhysicsBody3D;
  readonly b: PhysicsBody3D;
  readonly type: JointOptions3D['type'];
  readonly destroyed: boolean;
  /** Target rad/s and maximum N m for a hinge, m/s and N for a slider. Zero effort disables the drive. */
  setMotor(speed: number, maxForce: number): void;
  destroy(): void;
}

const x = Object.freeze({ x: 1, y: 0, z: 0 });
const y = Object.freeze({ x: 0, y: 1, z: 0 });
const z = Object.freeze({ x: 0, y: 0, z: 1 });
const basis = [x, y, z];

// One scalar velocity constraint. The angular Jacobians use lever arms
// about the current mass centers, even after a compound edit.
class Equation {
  private readonly _axis = new Vec();
  private readonly _ja = new Vec();
  private readonly _jb = new Vec();
  private readonly _ia = new AngularResponse();
  private readonly _ib = new AngularResponse();
  private _mass = 0;
  private _impulse = 0;
  private _angular = false;
  public low = -Infinity;
  public high = Infinity;
  public target = 0;
  public gamma = 0;

  public prepare(a: Body, b: Body, axis: V, ra: Vec, rb: Vec, angular: boolean, target: number): void {
    if (dot(this._axis, axis) < 0.95 || angular !== this._angular) {
      this._impulse = 0;
    }

    this._axis.copy(axis);
    this._angular = angular;

    if (angular) {
      this._ja.copy(axis);
      this._jb.copy(axis);
    } else {
      this._ja.cross(ra, axis);
      this._jb.cross(rb, axis);
    }

    a.inverse(this._ia, this._ja);
    b.inverse(this._ib, this._jb);
    this._mass = (angular ? 0 : a.invMass + b.invMass) + this._ia.inverseMass + this._ib.inverseMass;
    this.target = target;
    this.low = -Infinity;
    this.high = Infinity;
    this.gamma = 0;
  }

  // Implicit spring with stiffness m_eff * omega^2 and damping 2*m_eff*zeta*omega.
  public soften(h: number, omega: number, zeta: number, error: number): void {
    const d = 2 * zeta + omega * h;
    this.gamma = this._mass / (h * omega * d);
    this.target = (-omega * error) / d;
  }

  public reset(): void {
    this._impulse = 0;
  }

  public solve(a: Body, b: Body, warm = false): void {
    const denominator = this._mass + this.gamma;

    if (!(denominator > 0) || !Number.isFinite(denominator)) {
      this.reset();

      return;
    }

    let next: number;

    if (warm) {
      // Dampen the cached impulse to suppress alternating errors in under-solved chains.
      next = this._impulse * 0.8;
      this._impulse = 0;
    } else {
      let speed = dot(this._jb, b.angularVelocity) - dot(this._ja, a.angularVelocity);

      if (!this._angular) {
        speed += dot(this._axis, b.linearVelocity) - dot(this._axis, a.linearVelocity);
      }

      next = this._impulse + (this.target - speed - this.gamma * this._impulse) / denominator;
    }

    const value = Math.min(this.high, Math.max(this.low, next));
    const delta = value - this._impulse;

    if (delta === 0 || !Number.isFinite(delta)) {
      return;
    }

    this._impulse = value;

    // Keep scaled additions in the row. Calls with a scalar argument box
    // impulses when the outer iteration exhausts the JIT inlining budget.
    if (!this._angular) {
      const da = delta * a.invMass;
      const db = delta * b.invMass;
      a.linearVelocity.x -= this._axis.x * da;
      a.linearVelocity.y -= this._axis.y * da;
      a.linearVelocity.z -= this._axis.z * da;
      b.linearVelocity.x += this._axis.x * db;
      b.linearVelocity.y += this._axis.y * db;
      b.linearVelocity.z += this._axis.z * db;
    }

    a.angularVelocity.x -= this._ia.x * delta;
    a.angularVelocity.y -= this._ia.y * delta;
    a.angularVelocity.z -= this._ia.z * delta;
    b.angularVelocity.x += this._ib.x * delta;
    b.angularVelocity.y += this._ib.y * delta;
    b.angularVelocity.z += this._ib.z * delta;
  }
}

export class Joint implements PhysicsJoint3D {
  public readonly type;
  public readonly collideConnected;
  public destroyed = false;
  public stamp = -1;
  public driven = false;
  private readonly _anchorA = new Vec();
  private readonly _anchorB = new Vec();
  private readonly _ra = new Vec();
  private readonly _rb = new Vec();
  private readonly _delta = new Vec();
  private readonly _local = new Vec();
  private readonly _axis = new Vec(1, 0, 0);
  private readonly _u = new Vec();
  private readonly _v = new Vec();
  private readonly _error = new Vec();
  private readonly _reference = new Rot();
  private readonly _rotation = new Rot();
  private readonly _inverse = new Rot();
  private readonly _rows: Equation[] = [];
  private _count = 0;
  private _min = -Infinity;
  private _max = Infinity;
  private _speed = 0;
  private _force = 0;
  private _length = 0;
  private _angle = NaN;
  private _trackingTwist = false;
  public readonly cone?: { axis: V; anchor: V; reference: Rot; swing: number; min: number; max: number };
  private _omega = 0;
  private _zeta = 0;

  public constructor(
    public readonly a: Body,
    public readonly b: Body,
    o: JointOptions3D,
    private _release: ((joint: Joint) => void) | null,
  ) {
    this.type = o.type;
    this.collideConnected = o.collideConnected ?? false;
    this._anchorA.copy(validate(o.anchorA ?? zero));
    this._anchorB.copy(validate(o.anchorB ?? zero));
    this._reference.inverse(b.rotation).mul(this._reference, a.rotation);
    this._anchors();

    switch (o.type) {
      case 'fixed':
      case 'ball':
        break;
      case 'spring':
      case 'distance':
        this._length = scalar(o.length ?? Math.sqrt(dot(this._delta, this._delta)), 0);

        if (o.type === 'spring') {
          this._omega = 2 * Math.PI * scalar(o.frequency, 1e-5, 1e6);
          this._zeta = scalar(o.dampingRatio ?? 1, 0, 1e6);
        }

        break;
      case 'cone-twist':
      case 'slider':
      case 'hinge': {
        this._configureAxis(o.axis, o.type === 'slider' ? 1e12 : Math.PI, o.min, o.max);

        if (o.type === 'cone-twist') {
          this.cone = {
            axis: this._local,
            anchor: this._anchorA,
            reference: this._reference,
            swing: scalar(o.swing, 0, Math.PI),
            min: this._min,
            max: this._max,
          };
        } else {
          this._motor(o.motorSpeed ?? 0, o.maxForce ?? 0);
        }

        break;
      }
      default:
        throw new TypeError('Unknown joint type.');
    }
  }

  private _configureAxis(axis: V, limit: number, min?: number, max?: number): void {
    this._local.copy(validate(axis));

    if (dot(this._local, this._local) < 1e-20) {
      throw new RangeError('Invalid joint axis.');
    }

    this._local.normalize();

    if (min !== undefined) {
      this._min = scalar(min, -limit, limit);
    }

    if (max !== undefined) {
      this._max = scalar(max, -limit, limit);
    }

    if (this._max < this._min) {
      throw new RangeError('Inverted joint interval.');
    }
  }

  public supports(gravity: Vec, scale: number): boolean {
    if (this.type !== 'slider') {
      return true;
    }

    const drive = scale * dot(this._axis, gravity);
    const distance = dot(this._axis, this._delta);

    return Math.abs(drive) < 1e-12 || (drive < 0 ? distance <= this._min + 1e-5 : distance >= this._max - 1e-5);
  }

  public other(b: Body): Body {
    return b === this.a ? this.b : this.a;
  }

  public destroy(): void {
    this._release?.(this);
    this._release = null;
    this.destroyed = true;
  }

  public setMotor(speed: number, maxForce: number): void {
    if (this.destroyed || (this.type !== 'slider' && this.type !== 'hinge')) {
      throw new Error('Expected a live motor joint.');
    }

    scalar(speed);
    scalar(maxForce, 0);
    this.a.wake();
    this.b.wake();
    this._motor(speed, maxForce);
    this.reset();
  }

  private _motor(speed: number, maxForce: number): void {
    this._speed = scalar(speed);
    this._force = scalar(maxForce, 0);
    this.driven = speed !== 0 && maxForce !== 0;
  }

  public reset(discontinuous = false): void {
    if (discontinuous) {
      this._angle = NaN;
      this._trackingTwist = false;
    }

    for (const row of this._rows) {
      row.reset();
    }
  }

  private _anchors(): void {
    const a = this.a,
      b = this.b;
    this._ra.rotate(this._anchorA, a.rotation).add(a.position);
    this._rb.rotate(this._anchorB, b.rotation).add(b.position);
    this._delta.sub(this._rb, this._ra);

    if (this.type === 'slider') {
      this._ra.copy(this._rb);
    }

    this._ra.add(a.centerOfMass, -1);
    this._rb.add(b.centerOfMass, -1);
  }

  private _row(axis: V, angular: boolean, target: number): Equation {
    const i = this._count++;
    const row = (this._rows[i] ??= new Equation());
    row.prepare(this.a, this.b, axis, this._ra, this._rb, angular, target);

    return row;
  }

  public prepare(h: number): void {
    this._count = 0;
    this._anchors();
    const k = -0.22 / h;

    if (this.type === 'distance' || this.type === 'spring') {
      if (this._length === 0) {
        // The distance gradient is singular at zero. Constrain each axis instead.
        for (const axis of basis) {
          const error = dot(axis, this._delta);
          const row = this._row(axis, false, clamp(k * error, 10));

          if (this._omega) {
            row.soften(h, this._omega, this._zeta, error);
          }
        }

        return;
      }

      const l = Math.sqrt(dot(this._delta, this._delta));

      if (l > 1e-12) {
        this._axis.copy(this._delta).scale(1 / l);
      }

      const row = this._row(this._axis, false, clamp(k * (l - this._length), 10));

      if (this._omega) {
        row.soften(h, this._omega, this._zeta, l - this._length);
      }

      return;
    }

    if (this.type !== 'slider') {
      for (const axis of basis) {
        this._row(axis, false, clamp(k * dot(axis, this._delta), 10));
      }
    }

    if (this.type === 'ball') {
      return;
    }

    const q = this._rotation.mul(this.b.rotation, this._reference);
    q.mul(q, this._inverse.inverse(this.a.rotation));

    if (q.w < 0) {
      q.set(-q.x, -q.y, -q.z, -q.w);
    }

    if (this.cone && this.cone.swing > 0) {
      this._cone(h, k, this.cone.swing);

      return;
    }

    this._error.copy(q).scale(2);

    if (this.type === 'fixed' || this.type === 'slider') {
      for (const axis of basis) {
        this._row(axis, true, clamp(k * dot(axis, this._error), 10));
      }
    }

    if (this.type !== 'fixed') {
      this._axial(h, k);
    }
  }

  private _axial(h: number, k: number): void {
    const n = this._axis.rotate(this._local, this.a.rotation);
    const u = this._u.cross(n, Math.abs(n.x) < 0.8 ? x : y).normalize(),
      v = this._v.cross(n, u);
    const angular = this.type !== 'slider';
    let value = dot(n, this._delta);
    let error = this._delta;

    if (angular) {
      const q = this._rotation;

      if (!this.cone) {
        value = this._twist(n, true);
      }

      // Swing error remains independent of the allowed twist.
      const other = this._error.rotate(n, q),
        c = clamp(dot(n, other), 1);
      error = this._error.cross(n, other);
      const s = Math.sqrt(dot(error, error));

      if (s > 1e-10) {
        error.scale(Math.atan2(s, c) / s);
      } else if (c < 0) {
        error.copy(u).scale(Math.PI);
      }
    }

    this._row(u, angular, clamp(k * dot(error, u), 10));
    this._row(v, angular, clamp(k * dot(error, v), 10));

    if (this._force) {
      const motor = this._row(n, angular, this._speed);
      motor.low = -this._force * h;
      motor.high = this._force * h;
    }

    if (this.cone) {
      this._coneTwist(n, this._error.rotate(n, this._rotation), h, k, true);
    } else {
      this._limits(n, angular, value, h, k);
    }
  }

  private _twist(n: V, track: boolean): number {
    const q = this._rotation;
    const value = 2 * Math.atan2(dot(q, n), q.w);
    const bounded = this.cone !== undefined && Number.isFinite(this._min) && Number.isFinite(this._max);
    const lift = track && !bounded;
    let center = 0;

    if (lift && this._trackingTwist) {
      center = this._angle;
    } else if (bounded) {
      // Put the branch cut midway through the forbidden arc.
      center = (this._min + this._max) / 2;
    }

    const angle = value + 2 * Math.PI * Math.round((center - value) / (2 * Math.PI));

    // A branch change invalidates impulses from the previous limit error.
    if (Math.abs(angle - this._angle) > Math.PI) {
      this._resetTwistRows();
    }

    this._trackingTwist = lift;
    this._angle = angle;

    return angle;
  }

  private _resetTwistRows(): void {
    for (let i = this._count; i < this._rows.length; i++) {
      this._rows[i]!.reset();
    }
  }

  private _cone(h: number, k: number, swing: number): void {
    const n = this._axis.rotate(this._local, this.a.rotation);
    const other = this._error.rotate(n, this._rotation);
    const axis = this._u.cross(n, other);
    const sin = Math.sqrt(dot(axis, axis));
    const cos = clamp(dot(n, other), 1);

    let track = false;

    if (swing < Math.PI) {
      if (sin > 1e-10) {
        axis.scale(1 / sin);
      } else {
        // At alignment use the impending swing.
        axis.sub(this.b.angularVelocity, this.a.angularVelocity);
        axis.add(n, -dot(n, axis));

        if (cos < 0) {
          // Undo the half turn itself, with the same escape axis for q and -q.
          axis.copy(this._rotation).add(n, -dot(n, this._rotation));
          const yz = Math.abs(axis.y) > 0.5 ? axis.y : axis.z;
          const component = Math.abs(axis.x) > 0.5 ? axis.x : yz;

          if (component < 0) {
            axis.scale(-1);
          }
        } else if (dot(axis, axis) < 1e-20) {
          axis.cross(n, Math.abs(n.x) < 0.8 ? x : y);
        }

        axis.normalize();
      }

      const d = Math.atan2(sin, cos) - swing;
      // Roundoff at the cap boundary must not restart an otherwise continuous lift.
      track = d <= 16 * Number.EPSILON;
      this._row(axis, true, d < 0 ? -d / h : clamp(k * d, 10)).high = 0;
    }

    this._coneTwist(n, other, h, k, track);
  }

  private _coneTwist(n: Vec, other: Vec, h: number, k: number, track: boolean): void {
    // The twist gradient is (n + other) / (1 + cos). Normalize the row
    // and scale its target by cos(swing / 2) to keep effective mass bounded.
    const bisector = this._v.copy(n).add(other);
    const half = 0.5 * Math.sqrt(dot(bisector, bisector));

    if (half < 1e-5) {
      // Twist is undefined at opposition. Never replay a stale stop on exit.
      this._angle = NaN;
      this._trackingTwist = false;
      this._resetTwistRows();

      return;
    }

    this._limits(bisector.scale(0.5 / half), true, this._twist(n, track), h, k, half);
  }

  private _limits(n: V, angular: boolean, value: number, h: number, k: number, scale = 1): void {
    if (Number.isFinite(this._min)) {
      const d = (value - this._min) * scale;
      this._row(n, angular, d > 0 ? -d / h : clamp(k * d, 10)).low = 0;
    }

    if (Number.isFinite(this._max)) {
      const d = (value - this._max) * scale;
      this._row(n, angular, d < 0 ? -d / h : clamp(k * d, 10)).high = 0;
    }
  }

  public warm(): void {
    for (let i = 0; i < this._count; i++) {
      this._rows[i]!.solve(this.a, this.b, true);
    }
  }

  public solve(): void {
    for (let i = 0; i < this._count; i++) {
      this._rows[i]!.solve(this.a, this.b);
    }
  }
}
