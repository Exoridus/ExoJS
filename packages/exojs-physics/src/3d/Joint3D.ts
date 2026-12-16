import type { Vector3Like as V } from '@codexo/exojs/spatial';

import type { Body } from './Body';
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
  private readonly _ia = new Vec();
  private readonly _ib = new Vec();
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
    this._mass = (angular ? 0 : a.invMass + b.invMass) + dot(this._ja, this._ia) + dot(this._jb, this._ib);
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

  public warm(a: Body, b: Body): void {
    const old = this._impulse;
    this._impulse = 0;
    // Dampen the cached impulse to suppress alternating errors in under-solved chains.
    this._apply(a, b, old * 0.8);
  }

  private _apply(a: Body, b: Body, next: number): void {
    const value = Math.min(this.high, Math.max(this.low, next));
    const delta = value - this._impulse;
    this._impulse = value;

    if (!this._angular) {
      a.linearVelocity.add(this._axis, -delta * a.invMass);
      b.linearVelocity.add(this._axis, delta * b.invMass);
    }

    a.angularVelocity.add(this._ia, -delta);
    b.angularVelocity.add(this._ib, delta);
  }

  public solve(a: Body, b: Body): void {
    let speed = dot(this._jb, b.angularVelocity) - dot(this._ja, a.angularVelocity);

    if (!this._angular) {
      speed += dot(this._axis, b.linearVelocity) - dot(this._axis, a.linearVelocity);
    }

    this._apply(a, b, this._impulse + (this.target - speed - this.gamma * this._impulse) / (this._mass + this.gamma));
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
  private _angle = 0;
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
      case 'slider':
      case 'hinge': {
        this._local.copy(validate(o.axis));

        if (dot(this._local, this._local) < 1e-20) {
          throw new RangeError('Invalid joint axis.');
        }

        this._local.normalize();
        const limit = o.type === 'hinge' ? Math.PI : 1e12;

        if (o.min !== undefined) {
          this._min = scalar(o.min, -limit, limit);
        }

        if (o.max !== undefined) {
          this._max = scalar(o.max, -limit, limit);
        }

        if (this._max < this._min) {
          throw new RangeError('Inverted joint interval.');
        }

        this._motor(o.motorSpeed ?? 0, o.maxForce ?? 0);
        break;
      }
      default:
        throw new TypeError('Unknown joint type.');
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

  public reset(): void {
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

    this._error.copy(q).scale(2);

    if (this.type !== 'hinge') {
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
    const angular = this.type === 'hinge';
    let value = dot(n, this._delta);
    let error = this._delta;

    if (angular) {
      const q = this._rotation;
      value = 2 * Math.atan2(dot(q, n), q.w);
      // Follow the nearest continuous turn across quaternion sign changes.
      value += 2 * Math.PI * Math.round((this._angle - value) / (2 * Math.PI));
      this._angle = value;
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

    if (Number.isFinite(this._min)) {
      const d = value - this._min;
      this._row(n, angular, d > 0 ? -d / h : clamp(k * d, 10)).low = 0;
    }

    if (Number.isFinite(this._max)) {
      const d = value - this._max;
      this._row(n, angular, d < 0 ? -d / h : clamp(k * d, 10)).high = 0;
    }
  }

  public warm(): void {
    for (let i = 0; i < this._count; i++) {
      this._rows[i]!.warm(this.a, this.b);
    }
  }

  public solve(): void {
    for (let i = 0; i < this._count; i++) {
      this._rows[i]!.solve(this.a, this.b);
    }
  }
}
