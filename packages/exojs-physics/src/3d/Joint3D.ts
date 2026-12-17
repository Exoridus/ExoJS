import type { Vector3Like as V } from '@codexo/exojs/spatial';

import { AngularResponse, type Body } from './Body';
import { clamp, dot, Rot, scalar, validate, Vec, zero } from './math';
import type { PhysicsBody3D } from './PhysicsBody3D';
import { rowDot } from './SoftStep';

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
type JointOptions3D = JointAnchors3D &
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

/** Construct with distinct endpoints, then call `world.addJoint(joint)`. Removing an endpoint detaches the joint. Destroying a registered endpoint destroys the joint. */
export interface PhysicsJoint3D {
  readonly a: PhysicsBody3D;
  readonly b: PhysicsBody3D;
  readonly type: JointOptions3D['type'];
  readonly destroyed: boolean;
  readonly attached: boolean;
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
  private _invMass = 0;
  private _impulse = 0;
  private _split = 0;
  private _angular = false;
  public low = -Infinity;
  public high = Infinity;
  public target = 0;
  public bias = 0;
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
    }

    this.response(a, b, ra, rb);
    this.target = target;
    this.bias = 0;
    this._split = 0;
    this.low = -Infinity;
    this.high = Infinity;
    this.gamma = 0;
  }

  public response(a: Body, b: Body, ra: Vec, rb: Vec): void {
    if (!this._angular) {
      this._ja.cross(ra, this._axis);
      this._jb.cross(rb, this._axis);
    }

    a.inverseRow(this._ia, this._ja);
    b.inverseRow(this._ib, this._jb);
    const mass = (this._angular ? 0 : a.invMass + b.invMass) + this._ia.inverseMass + this._ib.inverseMass;
    this._mass = mass;
    const inv = mass > 0 ? 1 / mass : 0;

    if (inv > 0 && Number.isFinite(inv)) {
      this._invMass = inv;
    } else {
      this._invMass = 0;
      this._impulse = 0;
    }
  }

  // Implicit spring with stiffness m_eff * omega^2 and damping 2*m_eff*zeta*omega.
  public soften(h: number, omega: number, zeta: number, error: number): void {
    const d = 2 * zeta + omega * h;
    this.gamma = this._mass / (h * omega * d);
    this.target = (-omega * error) / d;
    const denominator = this._mass + this.gamma;
    const inv = denominator > 0 ? 1 / denominator : 0;

    if (inv > 0 && Number.isFinite(inv)) {
      this._invMass = inv;
    } else {
      this._invMass = 0;
      this._impulse = 0;
    }
  }

  public reset(): void {
    this._impulse = 0;
    this._split = 0;
  }

  public warm(a: Body, b: Body): void {
    if (!this._invMass) {
      return;
    }

    // Bleeding support impulses each substep forces stacked joints and
    // unilateral stops to rebuild their equilibrium under gravity.
    const driven = this.gamma > 0 || (Number.isFinite(this.low) && Number.isFinite(this.high));
    const value = Math.min(this.high, Math.max(this.low, this._impulse * (driven ? 0.8 : 1)));

    if (value === 0 || !Number.isFinite(value)) {
      this._impulse = 0;

      return;
    }

    this._impulse = value;

    if (!this._angular) {
      const da = value * a.invMass;
      const db = value * b.invMass;
      a.linearVelocity.x -= this._axis.x * da;
      a.linearVelocity.y -= this._axis.y * da;
      a.linearVelocity.z -= this._axis.z * da;
      b.linearVelocity.x += this._axis.x * db;
      b.linearVelocity.y += this._axis.y * db;
      b.linearVelocity.z += this._axis.z * db;
    }

    a.angularVelocity.x -= this._ia.x * value;
    a.angularVelocity.y -= this._ia.y * value;
    a.angularVelocity.z -= this._ia.z * value;
    b.angularVelocity.x += this._ib.x * value;
    b.angularVelocity.y += this._ib.y * value;
    b.angularVelocity.z += this._ib.z * value;
  }

  public solve(a: Body, b: Body): void {
    const invMass = this._invMass;

    if (!invMass) {
      return;
    }

    let speed = rowDot(this._jb, b.angularVelocity) - rowDot(this._ja, a.angularVelocity);

    if (!this._angular) {
      speed += rowDot(this._axis, b.linearVelocity) - rowDot(this._axis, a.linearVelocity);
    }

    const next = this._impulse + (this.target - speed - this.gamma * this._impulse) * invMass;
    const value = Math.min(this.high, Math.max(this.low, next));
    const delta = value - this._impulse;

    if (delta !== 0 && Number.isFinite(delta)) {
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

    // Keep split recovery out of the main velocity body (and without scalar args)
    // so V8 keeps solve() within its inlining budget without heap-boxing numbers.
    if (this.bias || this._split) {
      this._solveSplit(a, b);
    }
  }

  public coupling(row: Equation): number {
    return rowDot(this._ja, row._ia) + rowDot(this._jb, row._ib);
  }

  public get diagonal(): number {
    return this._mass;
  }

  public error = -0;
  public delta = -0;

  public measure(a: Body, b: Body, split: boolean): void {
    let speed = rowDot(this._jb, split ? b.turn : b.angularVelocity) - rowDot(this._ja, split ? a.turn : a.angularVelocity);

    if (!this._angular) {
      speed += rowDot(this._axis, split ? b.push : b.linearVelocity) - rowDot(this._axis, split ? a.push : a.linearVelocity);
    }

    this.error = (split ? this.target : 0) - speed;
  }

  public applyRigid(a: Body, b: Body, split: boolean): void {
    const delta = this.delta;

    if (!delta || !Number.isFinite(delta)) {
      return;
    }

    if (split) {
      if (a.invMass) {
        a.split = true;
      }

      if (b.invMass) {
        b.split = true;
      }
    } else {
      this._impulse += delta;
    }

    if (!this._angular) {
      const va = split ? a.push : a.linearVelocity,
        vb = split ? b.push : b.linearVelocity;
      const da = -a.invMass * delta,
        db = b.invMass * delta;
      va.x += this._axis.x * da;
      va.y += this._axis.y * da;
      va.z += this._axis.z * da;
      vb.x += this._axis.x * db;
      vb.y += this._axis.y * db;
      vb.z += this._axis.z * db;
    }

    const wa = split ? a.turn : a.angularVelocity,
      wb = split ? b.turn : b.angularVelocity;
    wa.x -= this._ia.x * delta;
    wa.y -= this._ia.y * delta;
    wa.z -= this._ia.z * delta;
    wb.x += this._ib.x * delta;
    wb.y += this._ib.y * delta;
    wb.z += this._ib.z * delta;
  }

  public solveRigid(a: Body, b: Body, split: boolean): void {
    if (this._invMass) {
      this.measure(a, b, split);
      this.delta = this.error * this._invMass;
      this.applyRigid(a, b, split);
    }
  }

  private _solveSplit(a: Body, b: Body): void {
    const speed = rowDot(this._jb, b.angularVelocity) - rowDot(this._ja, a.angularVelocity);
    const pseudo = rowDot(this._jb, b.turn) - rowDot(this._ja, a.turn);
    const splitNext = this._split + (this.bias - speed - pseudo) * this._invMass;
    const splitValue = Math.min(this.high, Math.max(this.low, splitNext));
    const splitDelta = splitValue - this._split;

    if (splitDelta !== 0 && Number.isFinite(splitDelta)) {
      this._split = splitValue;

      if (a.invMass) {
        a.turn.x -= this._ia.x * splitDelta;
        a.turn.y -= this._ia.y * splitDelta;
        a.turn.z -= this._ia.z * splitDelta;
        a.split = true;
      }

      if (b.invMass) {
        b.turn.x += this._ib.x * splitDelta;
        b.turn.y += this._ib.y * splitDelta;
        b.turn.z += this._ib.z * splitDelta;
        b.split = true;
      }
    }
  }
}

// Orthonormal linear or angular rows share one symmetric response. Reject
// small relative pivots before cancellation can amplify a thin body's spin.
class Block {
  private _xx = 0;
  private _yy = 0;
  private _zz = 0;
  private _xy = 0;
  private _xz = 0;
  private _yz = 0;
  private _valid = false;

  public constructor(
    private readonly _x: Equation,
    private readonly _y: Equation,
    private readonly _z?: Equation,
  ) {}

  public prepare(): void {
    const rowX = this._x,
      rowY = this._y,
      rowZ = this._z;
    const a = rowX.diagonal,
      b = rowY.diagonal,
      c = rowZ?.diagonal ?? 1;
    const d = rowX.coupling(rowY),
      e = rowZ ? rowX.coupling(rowZ) : 0,
      f = rowZ ? rowY.coupling(rowZ) : 0;
    const xx = b * c - f * f,
      xy = e * f - d * c,
      xz = d * f - e * b,
      zz = a * b - d * d;
    const det = a * xx + d * xy + e * xz;
    this._valid = det > 1e-10 * a * b * c && zz > 0 && Number.isFinite(1 / det);

    if (!this._valid) {
      return;
    }

    this._xx = xx / det;
    this._yy = (a * c - e * e) / det;
    this._zz = zz / det;
    this._xy = xy / det;
    this._xz = xz / det;
    this._yz = (d * e - a * f) / det;
  }

  public solve(a: Body, b: Body, split: boolean): void {
    const rowX = this._x,
      rowY = this._y,
      rowZ = this._z;

    if (!this._valid) {
      rowX.solveRigid(a, b, split);
      rowY.solveRigid(a, b, split);
      rowZ?.solveRigid(a, b, split);

      return;
    }

    rowX.measure(a, b, split);
    rowY.measure(a, b, split);
    rowZ?.measure(a, b, split);
    const u = rowX.error,
      v = rowY.error,
      w = rowZ?.error ?? 0;
    rowX.delta = this._xx * u + this._xy * v + this._xz * w;
    rowY.delta = this._xy * u + this._yy * v + this._yz * w;
    rowX.applyRigid(a, b, split);
    rowY.applyRigid(a, b, split);

    if (rowZ) {
      rowZ.delta = this._xz * u + this._yz * v + this._zz * w;
      rowZ.applyRigid(a, b, split);
    }
  }
}

const assertEndpoints = (a: Body, b: Body): void => {
  if (a === b || a.destroyed || b.destroyed || (!a.invMass && !b.invMass)) {
    throw new Error('Invalid joint endpoints.');
  }
};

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
  private _bilateral = 0;
  private _linearBilateral = 0;
  private _min = -Infinity;
  private _max = Infinity;
  private _speed = 0;
  private _force = 0;
  private _length = 0;
  private _previousStep = 0;
  private _angle = NaN;
  private _trackingTwist = false;
  public readonly cone?: { axis: V; anchor: V; reference: Rot; swing: number; min: number; max: number };
  private _omega = 0;
  private _zeta = 0;

  public constructor(
    public readonly a: Body,
    public readonly b: Body,
    o: JointOptions3D,
  ) {
    assertEndpoints(a, b);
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

  public fixedSpin(body: Body): boolean {
    if (this.type !== 'hinge' || this.other(body).type !== 'static') {
      return false;
    }

    const w = body.angularVelocity;
    const transverse = this._v.cross(w, this._axis);

    return dot(transverse, transverse) <= 1e-24 * dot(w, w);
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

  private _release: ((joint: Joint) => void) | null = null;

  public get attached(): boolean {
    return this._release !== null;
  }

  public attach(release: (joint: Joint) => void): void {
    if (this.attached || this.destroyed) {
      throw new Error('Expected a detached live joint.');
    }

    this._release = release;
  }

  public detach(): void {
    this._release?.(this);
    this._release = null;
    this.stamp = -1;
    this.reset(true);
  }

  public destroy(): void {
    this.detach();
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

  private _first?: Block;
  private _second?: Block;
  private _correct = false;

  public prepare(h: number): void {
    this._prepareRows(h);
    const rows = this._rows;
    this._correct = false;

    for (let i = 0; i < this._bilateral; i++) {
      if (rows[i]!.target !== 0) {
        this._correct = true;
      }
    }

    if (this._bilateral >= 3) {
      (this._first ??= new Block(rows[0]!, rows[1]!, rows[2])).prepare();

      if (this._bilateral >= 5) {
        (this._second ??= new Block(rows[3]!, rows[4]!, this._bilateral === 6 ? rows[5] : undefined)).prepare();
      }
    }
  }

  private _prepareRows(h: number): void {
    // Impulses depend on the step duration. The unwrapped angle remains continuous.
    if (this._previousStep !== h) {
      this.reset();
      this._previousStep = h;
    }

    this._count = 0;
    this._bilateral = 0;
    this._linearBilateral = 0;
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

        if (!this._omega) {
          this._linearBilateral = this._count;
          this._bilateral = this._count;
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
      } else {
        this._linearBilateral = this._count;
        this._bilateral = this._count;
      }

      return;
    }

    if (this.type !== 'slider') {
      for (const axis of basis) {
        this._row(axis, false, clamp(k * dot(axis, this._delta), 10));
      }

      this._linearBilateral = this._count;
      this._bilateral = this._count;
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

      this._bilateral = this._count;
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
    this._bilateral = this._count;

    if (this._force) {
      const motor = this._row(n, angular, this._speed);
      motor.low = -this._force * h;
      motor.high = this._force * h;
    }

    if (this.cone) {
      const other = this._error.rotate(n, this._rotation);
      this._coneTwist(n, other, h, k, dot(n, other) >= 0);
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
      // Preserve continuous one-sided twist tracking across normal rim compliance,
      // dropping to pose twist only beyond the midpoint toward opposition.
      track = d <= 0.5 * (Math.PI - swing);
      const target = d < 0 ? -d / h : 0;

      this._swingRemaining = -d;
      const row = this._row(axis, true, target);
      row.high = 0;

      if (d > 0) {
        row.bias = clamp(k * d, 10);
      }
    }

    this._coneTwist(n, other, h, k, track);
  }

  private _swingRemaining = -Infinity;
  private _guard?: Equation;

  private _predictSwing(): void {
    // Test the solved velocity, including motor and twist reactions. At the
    // rim even a purely tangential shock can cross the cone in one interval.
    const n = this._axis,
      other = this._error,
      h = this._previousStep;
    const future = this._v.sub(this.b.angularVelocity, this.a.angularVelocity);
    const speed2 = rowDot(future, future),
      axial = rowDot(other, future);
    const transverse2 = speed2 - axial * axial;
    const budget = Math.max(0, this._swingRemaining);

    if (h * h * transverse2 <= (budget + 1e-10) ** 2) {
      return;
    }

    const speed = Math.sqrt(speed2),
      angle = h * speed;
    const projection = (rowDot(n, future) * axial) / speed2;
    const cross = this._delta.cross(n, other);
    const end = projection + (rowDot(n, other) - projection) * Math.cos(angle) - (rowDot(cross, future) * Math.sin(angle)) / speed;

    if (end >= Math.cos(this.cone!.swing) - 1e-12 && h * h * transverse2 <= Math.PI * Math.PI) {
      return;
    }

    // A unit sphere's geodesic distance cannot exceed the swept arc length.
    future.add(other, -axial);

    if (rowDot(future, future) < 1e-24) {
      return;
    }

    const row = (this._guard ??= new Equation());
    row.reset();
    row.prepare(this.a, this.b, future.normalize(), this._ra, this._rb, true, budget / h);
    row.high = 0;
    row.solve(this.a, this.b);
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
      let target = 0;

      if (d > 0) {
        target = -d / h;
      } else if (!angular) {
        target = clamp(k * d, 10);
      }

      const row = this._row(n, angular, target);
      row.low = 0;

      if (angular && d < 0) {
        row.bias = clamp(k * d, 10);
      }
    }

    if (Number.isFinite(this._max)) {
      const d = (value - this._max) * scale;
      let target = 0;

      if (d < 0) {
        target = -d / h;
      } else if (!angular) {
        target = clamp(k * d, 10);
      }

      const row = this._row(n, angular, target);
      row.high = 0;

      if (angular && d > 0) {
        row.bias = clamp(k * d, 10);
      }
    }
  }

  public warm(): void {
    for (let i = 0; i < this._count; i++) {
      this._rows[i]!.warm(this.a, this.b);
    }
  }

  public solve(): void {
    this._rigid(false);

    for (let i = this._bilateral; i < this._count; i++) {
      this._rows[i]!.solve(this.a, this.b);
    }

    if (this._swingRemaining >= -1e-10) {
      this._predictSwing();
    }

    if (this._correct || this.a.split || this.b.split) {
      this.coupleSplit();
    }
  }

  public relax(): void {
    // The drift changes the energy metric. Projecting post-drift spin
    // through the old inverse inertia can accelerate a tilted hinge.
    for (let i = 0; i < this._bilateral; i++) {
      this._rows[i]!.response(this.a, this.b, this._ra, this._rb);
    }

    this._first?.prepare();
    this._second?.prepare();
    this._rigid(false);
  }

  public coupleSplit(): void {
    this._rigid(true);
  }

  private _rigid(split: boolean): void {
    if (this._first) {
      this._first.solve(this.a, this.b, split);
      this._second?.solve(this.a, this.b, split);
    } else if (this._bilateral) {
      this._rows[0]!.solveRigid(this.a, this.b, split);
    }
  }

  public projectPivot(h: number): void {
    const { a, b } = this;

    if ((this._linearBilateral !== 3 && this.type !== 'distance' && this.type !== 'slider') || a.ccd === 'static' || b.ccd === 'static') {
      return;
    }

    // The tangent solve omits the sagitta of a finite rotation. Project
    // the updated anchors with equal and opposite mass-weighted translations.
    this._anchors();

    if (this.type === 'slider') {
      const axis = this._axis.rotate(this._local, a.rotation);
      this._delta.add(axis, -dot(this._delta, axis));
    } else if (this._length) {
      const length = Math.sqrt(dot(this._delta, this._delta));

      if (!length) {
        return;
      }

      this._delta.scale(1 - this._length / length);
    }

    const length2 = dot(this._delta, this._delta);

    if (length2 < 1e-24) {
      return;
    }

    const coupled = (a.joints?.size ?? 0) > 1 || (b.joints?.size ?? 0) > 1;
    const k = Math.min(coupled ? 0.5 : 1, (10 * h) / Math.sqrt(length2)) / (a.invMass + b.invMass);

    if (a.invMass) {
      a.position.add(this._delta, k * a.invMass);
      a.refresh();
    }

    if (b.invMass) {
      b.position.add(this._delta, -k * b.invMass);
      b.refresh();
    }
  }
}

type Options<K extends JointOptions3D['type']> = Omit<Extract<JointOptions3D, { type: K }>, 'type'>;

/** Pass `new WeldJoint3D({ a, b })` to `world.addJoint`. Preserve the relative orientation and keep the anchors coincident. */
export interface WeldJoint3D extends PhysicsJoint3D {
  readonly type: 'fixed';
}
export const WeldJoint3D: new (options: JointAnchors3D) => WeldJoint3D = class extends Joint {
  declare public readonly type: 'fixed';

  public constructor(options: JointAnchors3D) {
    super(options.a as Body, options.b as Body, { ...options, type: 'fixed' });
  }
};

/** Pass `new SphericalJoint3D({ a, b })` to `world.addJoint`. Keep the local anchors coincident while allowing free rotation. */
export interface SphericalJoint3D extends PhysicsJoint3D {
  readonly type: 'ball';
}
export const SphericalJoint3D: new (options: JointAnchors3D) => SphericalJoint3D = class extends Joint {
  declare public readonly type: 'ball';

  public constructor(options: JointAnchors3D) {
    super(options.a as Body, options.b as Body, { ...options, type: 'ball' });
  }
};

/** Pass `new DistanceJoint3D({ a, b, length })` to `world.addJoint`. Omit length to capture the initial anchor distance. */
export interface DistanceJoint3D extends PhysicsJoint3D {
  readonly type: 'distance';
}
export const DistanceJoint3D: new (options: Options<'distance'>) => DistanceJoint3D = class extends Joint {
  declare public readonly type: 'distance';

  public constructor(options: Options<'distance'>) {
    super(options.a as Body, options.b as Body, { ...options, type: 'distance' });
  }
};

/** Pass `new SpringJoint3D({ a, b, frequency })` to `world.addJoint`. Frequency is in Hz. Optional dampingRatio defaults to one. */
export interface SpringJoint3D extends PhysicsJoint3D {
  readonly type: 'spring';
}
export const SpringJoint3D: new (options: Options<'spring'>) => SpringJoint3D = class extends Joint {
  declare public readonly type: 'spring';

  public constructor(options: Options<'spring'>) {
    super(options.a as Body, options.b as Body, { ...options, type: 'spring' });
  }
};

/** Pass `new RevoluteJoint3D({ a, b, axis })` to `world.addJoint`. Optional min and max are angles in radians relative to the initial pose. */
export interface RevoluteJoint3D extends PhysicsJoint3D {
  readonly type: 'hinge';
}
export const RevoluteJoint3D: new (options: Options<'hinge' | 'slider'>) => RevoluteJoint3D = class extends Joint {
  declare public readonly type: 'hinge';

  public constructor(options: Options<'hinge' | 'slider'>) {
    super(options.a as Body, options.b as Body, { ...options, type: 'hinge' });
  }
};

/** Pass `new PrismaticJoint3D({ a, b, axis })` to `world.addJoint`. Optional min and max are signed anchor separations in meters. */
export interface PrismaticJoint3D extends PhysicsJoint3D {
  readonly type: 'slider';
}
export const PrismaticJoint3D: new (options: Options<'hinge' | 'slider'>) => PrismaticJoint3D = class extends Joint {
  declare public readonly type: 'slider';

  public constructor(options: Options<'hinge' | 'slider'>) {
    super(options.a as Body, options.b as Body, { ...options, type: 'slider' });
  }
};

/** Pass `new ConeTwistJoint3D({ a, b, axis, swing })` to `world.addJoint`. Set the swing cap in radians about a nonzero axis local to A. Optional min and max bound twist. */
export interface ConeTwistJoint3D extends PhysicsJoint3D {
  readonly type: 'cone-twist';
}
export const ConeTwistJoint3D: new (options: Options<'cone-twist'>) => ConeTwistJoint3D = class extends Joint {
  declare public readonly type: 'cone-twist';

  public constructor(options: Options<'cone-twist'>) {
    super(options.a as Body, options.b as Body, { ...options, type: 'cone-twist' });
  }
};
