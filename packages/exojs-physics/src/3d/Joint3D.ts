import type { Vector3Like as V } from '@codexo/exojs/spatial';

import type { Body } from './Body';
import { Block, Equation } from './JointBlock';
import { clamp, dot, Rot, scalar, validate, Vec, zero } from './math';
import type { PhysicsBody3D } from './PhysicsBody3D';
import { rowDot } from './SoftStep';
import { SwingEllipse, type SwingEllipse3D } from './SwingEllipse';

/** Local anchors are measured from the authored body origins. */
export interface JointAnchors3D {
  a: PhysicsBody3D;
  b: PhysicsBody3D;
  anchorA?: V;
  anchorB?: V;
  /** Permit collision between connected bodies. Defaults to false. */
  collideConnected?: boolean;
  /** Detach if the net pivot impulse divided by the substep duration exceeds this many N. */
  breakForce?: number;
  /** Detach above this direct angular load in N m, excluding the moment of pivot forces. */
  breakTorque?: number;
}

/** Snapshot delivered after the outer step. The detached joint can be registered again. */
export interface JointBreakEvent3D {
  readonly joint: PhysicsJoint3D;
  readonly force: number;
  readonly torque: number;
}

class JointLoad {
  public static create(o: JointAnchors3D): JointLoad | undefined {
    return o.breakForce !== undefined || o.breakTorque !== undefined ? new JointLoad(o) : undefined;
  }

  public readonly linear = new Vec();
  public readonly angular = new Vec();
  private readonly _force;
  private readonly _torque;

  public constructor(options: JointAnchors3D) {
    this._force = options.breakForce === undefined ? Infinity : scalar(options.breakForce, 0);
    this._torque = options.breakTorque === undefined ? Infinity : scalar(options.breakTorque, 0);
  }

  public finish(joint: Joint, h: number): JointBreakEvent3D | undefined {
    joint.captureLoad();
    const force = Math.sqrt(dot(this.linear, this.linear)) / h;
    const torque = Math.sqrt(dot(this.angular, this.angular)) / h;
    this.linear.copy(zero);
    this.angular.copy(zero);

    return force > this._force || torque > this._torque ? { joint, force, torque } : undefined;
  }
}

/** Implicit position and velocity targets. Distances are meters and angles are unwrapped radians. */
export interface JointDrive3D {
  position: number;
  /** Target speed in m/s or rad/s. Defaults to zero. */
  velocity?: number;
  /** Force or torque per unit position error. */
  stiffness: number;
  /** Force or torque per unit speed error. */
  damping: number;
  /** N for translation or N m for rotation. Zero releases the drive. */
  maxForce: number;
}

/** Angular limits are radians about the initial relative pose. Slider limits are signed anchor separations in meters. */
type JointOptions3D = JointAnchors3D &
  (
    | { type: 'fixed' | 'ball' | 'generic' | 'planar' | 'cylindrical' | 'universal' | 'gear' | 'pulley' }
    | { type: 'distance'; length?: number; minLength?: number; maxLength?: number }
    | { type: 'spring'; length?: number; frequency: number; dampingRatio?: number }
    | {
        type: 'cone-twist';
        /** Nonzero axis local to A. B captures the coincident axis at creation. */
        axis: V;
        /** Circular swing in radians from zero to pi, or four acute elliptical limits. */
        swing: number | SwingEllipse3D;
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

const swingLimit = (axis: V, swing: number | SwingEllipse3D): { swing: number; ellipse: SwingEllipse | undefined } => {
  if (typeof swing === 'number') {
    return { swing: scalar(swing, 0, Math.PI), ellipse: undefined };
  }

  const ellipse = new SwingEllipse(axis, swing);

  return { swing: ellipse.max, ellipse };
};

const x = Object.freeze({ x: 1, y: 0, z: 0 });
const y = Object.freeze({ x: 0, y: 1, z: 0 });
const z = Object.freeze({ x: 0, y: 0, z: 1 });
const basis = [x, y, z];

const assertEndpoints = (a: Body, b: Body): void => {
  if (a === b || a.destroyed || b.destroyed || (!a.invMass && !b.invMass)) {
    throw new Error('Invalid joint endpoints.');
  }
};

export class Joint implements PhysicsJoint3D {
  public readonly type;
  public readonly collideConnected;
  public readonly load: JointLoad | undefined;
  public destroyed = false;
  public stamp = -1;
  public driven = false;
  private readonly _anchorA = new Vec();
  private readonly _anchorB = new Vec();
  protected readonly _ra = new Vec();
  protected readonly _rb = new Vec();
  protected readonly _delta = new Vec();
  private readonly _local = new Vec();
  private readonly _axis = new Vec(1, 0, 0);
  private readonly _u = new Vec();
  private readonly _v = new Vec();
  private readonly _error = new Vec();
  private readonly _reference = new Rot();
  private readonly _rotation = new Rot();
  private readonly _inverse = new Rot();
  public readonly _rows: Equation[] = [];
  protected _count = 0;
  protected _bilateral = 0;
  private _linearBilateral = 0;
  private _min = -Infinity;
  private _max = Infinity;
  private _speed = 0;
  private _force = 0;
  private _drive: JointDrive3D | undefined;
  private _length: number | null = 0;
  private _previousStep = 0;
  private _angle = NaN;
  private _trackingTwist = false;
  public readonly cone?: { axis: V; anchor: V; reference: Rot; ellipse: SwingEllipse | undefined; swing: number; min: number; max: number };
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

    this.load = JointLoad.create(o);
    this._anchorA.copy(validate(o.anchorA ?? zero));
    this._anchorB.copy(validate(o.anchorB ?? zero));
    this._reference.inverse(b.rotation).mul(this._reference, a.rotation);
    this._anchors();

    switch (o.type) {
      case 'fixed':
      case 'ball':
      case 'generic':
      case 'planar':
      case 'cylindrical':
      case 'universal':
      case 'gear':
      case 'pulley':
        break;
      case 'distance':
        this._distance(o);
        break;
      case 'spring':
        this._spring(o);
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
            ...swingLimit(this._local, o.swing),
            min: this._min,
            max: this._max,
          };
        } else {
          this._motor(o.motorSpeed, o.maxForce);
        }

        break;
      }
      default:
        throw new TypeError('Unknown joint type.');
    }
  }

  private _spring(o: Options<'spring'>): void {
    this._length = scalar(o.length ?? Math.sqrt(dot(this._delta, this._delta)), 0);
    this._omega = 2 * Math.PI * scalar(o.frequency, 1e-5, 1e6);
    this._zeta = scalar(o.dampingRatio ?? 1, 0, 1e6);
  }

  private _distance(o: Options<'distance'>): void {
    if (o.minLength === undefined && o.maxLength === undefined) {
      this._length = scalar(o.length ?? Math.sqrt(dot(this._delta, this._delta)), 0);

      return;
    }

    const min = scalar(o.minLength ?? 0, 0);
    const max = o.maxLength === undefined ? Infinity : scalar(o.maxLength, 0);

    if (o.length !== undefined || max < min) {
      throw new RangeError('Expected an ordered distance interval without a fixed length.');
    }

    if (min === max) {
      this._length = min;
    } else {
      this._min = min || -Infinity;
      this._max = max;
      this._length = null;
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
    if (this._length === null) {
      const length = Math.sqrt(dot(this._delta, this._delta));
      const pull = scale * dot(this._delta, gravity);

      return (pull > 0 && length >= this._max - 1e-5) || (pull < 0 && length <= this._min + 1e-5);
    }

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

  public setDrive(drive: JointDrive3D): void {
    const position = scalar(drive.position);
    const velocity = scalar(drive.velocity ?? 0);
    const stiffness = scalar(drive.stiffness, 0);
    const damping = scalar(drive.damping, 0);
    const maxForce = scalar(drive.maxForce, 0);

    if (this._drive && !this.destroyed && maxForce && (stiffness || damping)) {
      this.a.wake();
      this.b.wake();
      this._drive.position = position;
      this._drive.velocity = this._speed = velocity;
      this._drive.stiffness = stiffness;
      this._drive.damping = damping;
      this._drive.maxForce = this._force = maxForce;
      this.driven = stiffness > 0 || velocity !== 0;

      return;
    }

    this.setMotor(velocity, stiffness || damping ? maxForce : 0);

    if (this._force) {
      this._drive = { position, velocity, stiffness, damping, maxForce };
      this.driven = stiffness > 0 || velocity !== 0;
    }
  }

  private _motor(speed = 0, maxForce = 0): void {
    this._drive = undefined;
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

  protected _anchors(): void {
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

  protected _row(axis: V, angular: boolean, target: number): Equation {
    const i = this._count++;
    const row = (this._rows[i] ??= new Equation());
    row.prepare(this.a, this.b, axis, this._ra, this._rb, angular, target);

    return row;
  }

  private _first?: Block;
  private _second?: Block;
  protected _correct = false;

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

  protected _beginRows(h: number): void {
    // Impulses depend on the step duration. The unwrapped angle remains continuous.
    if (this._previousStep !== h) {
      this.reset();
      this._previousStep = h;
    }

    this._count = 0;
    this._bilateral = 0;
    this._linearBilateral = 0;
    this._anchors();
  }

  private _prepareRows(h: number): void {
    this._beginRows(h);
    const k = -0.22 / h;

    if (this.type === 'distance' || this.type === 'spring') {
      this._prepareDistance(h, k);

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

  private _prepareDistance(h: number, k: number): void {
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

    if (this._length === null) {
      this._limits(this._axis, false, l, h, k);

      return;
    }

    const row = this._row(this._axis, false, clamp(k * (l - this._length), 10));

    if (this._omega) {
      row.soften(h, this._omega, this._zeta, l - this._length);
    } else {
      this._linearBilateral = this._count;
      this._bilateral = this._count;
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

      if (this._drive) {
        motor.drive(h, value, this._drive);
      }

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

      const ellipse = this.cone!.ellipse;
      const d = ellipse ? ellipse.prepare(n, other, this.a.rotation, axis, sin, cos) : Math.atan2(sin, cos) - swing;
      // Preserve continuous one-sided twist tracking across normal rim compliance,
      // dropping to pose twist only beyond the midpoint toward opposition.
      track = d <= 0.5 * (Math.PI - swing);
      const target = d < 0 ? -d / h : 0;

      this._swingRemaining = ellipse?.remaining ?? -d;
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

    const cone = this.cone!;
    const inside = cone.ellipse ? cone.ellipse.containsEnd(n, other, future, angle, speed, axial) : end >= Math.cos(cone.swing) - 1e-12;

    if (inside && h * h * transverse2 <= Math.PI * Math.PI) {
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
    this.load?.angular.add(row._axis, row._impulse);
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
      }

      const row = this._row(n, angular, target);
      row.low = 0;

      if (d < 0) {
        row.bias = clamp(k * d, 10);
      }
    }

    if (Number.isFinite(this._max)) {
      const d = (value - this._max) * scale;
      let target = 0;

      if (d < 0) {
        target = -d / h;
      }

      const row = this._row(n, angular, target);
      row.high = 0;

      if (d > 0) {
        row.bias = clamp(k * d, 10);
      }
    }
  }

  public stabilizeTension(): boolean {
    const { a, b, _rows: rows } = this;
    const impulse = this._u.set(rows[0]!._impulse, rows[1]!._impulse, rows[2]!._impulse);
    const ia = a.inverseMoments.x;
    const ib = b.inverseMoments.x;
    // h^2 times the transverse angular stiffness per inertia. Compression is not a restoring load.
    const load = this._previousStep * (Math.max(0, -dot(this._ra, impulse)) * ia + Math.max(0, dot(this._rb, impulse)) * ib);

    if (!(load > 1) || !Number.isFinite(load)) {
      return false;
    }

    const axis = this._v.sub(this._ra, this._rb);
    const lengthSq = dot(axis, axis);

    if (!(lengthSq > 0)) {
      return false;
    }

    // Equal and opposite implicit damping impulses preserve common rotation and axial spin.
    const relative = this._error.sub(b.angularVelocity, a.angularVelocity);
    axis.normalize();
    relative.cross(axis, relative).cross(relative, axis);
    const factor = load / (1 + load) / (ia + ib);
    a.angularVelocity.add(relative, ia * factor);
    b.angularVelocity.add(relative, -ib * factor);

    return true;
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

  public converged(tolerance: number): boolean {
    // The unilateral rows alone do not test finite tangential swing.
    if (this._swingRemaining >= -1e-10) {
      const relative = this._v.sub(this.b.angularVelocity, this.a.angularVelocity);
      const axial = rowDot(relative, this._error);
      const travelSq = this._previousStep ** 2 * (rowDot(relative, relative) - axial * axial);

      if (travelSq > (Math.max(0, this._swingRemaining) + 1e-10) ** 2) {
        return false;
      }
    }

    for (let i = 0; i < this._count; i++) {
      if (!this._rows[i]!.converged(this.a, this.b, i < this._bilateral, tolerance)) {
        return false;
      }
    }

    return true;
  }

  public relax(): void {
    // The drift changes the energy metric. Projecting post-drift spin
    // through the old inverse inertia can accelerate a tilted hinge.
    this.refreshResponses();
    this._rigid(false);
  }

  public refreshResponses(): void {
    for (let i = 0; i < this._bilateral; i++) {
      this._rows[i]!.response(this.a, this.b, this._ra, this._rb);
    }

    this._first?.prepare();
    this._second?.prepare();
  }

  /** Velocity-only bilateral impulse propagation for mid-substep TOI impacts (no bias, motors, or springs). */
  public solveImpactReaction(): void {
    this._rigid(false);
  }

  public captureLoad(): void {
    if (this.load) {
      for (let i = 0; i < this._count; i++) {
        const row = this._rows[i]!;
        const sum = row._angular ? this.load.angular : this.load.linear;
        sum.add(row._axis, row._impulse);
      }
    }
  }

  public finishImpact(): void {
    // Impact reactions contribute to the load but cannot support the next substep.
    this.captureLoad();
    this.reset();
  }

  public coupleSplit(): void {
    this._rigid(true);
  }

  private _rigid(split: boolean): void {
    if (this._first) {
      this._first.solve(this.a, this.b, split);
      this._second?.solve(this.a, this.b, split);
    } else {
      for (let i = 0; i < this._bilateral; i++) {
        this._rows[i]!.solveRigid(this.a, this.b, split);
      }
    }
  }

  private _targetLength(length: number): number {
    return this._length ?? Math.max(this._min, Math.min(this._max, length));
  }

  public projectPivot(h: number, guard?: (body: Body, dx: number, dy: number, dz: number) => void): void {
    const { a, b } = this;

    if ((this._linearBilateral !== 3 && this.type !== 'distance' && this.type !== 'slider') || a.ccd === 'static' || b.ccd === 'static') {
      return;
    }

    // The tangent solve omits the sagitta of a finite rotation. Project
    // the updated anchors with equal and opposite mass-weighted translations.
    this._anchors();

    if (this.type === 'slider') {
      const axis = this._axis.rotate(this._local, a.rotation);
      const position = dot(this._delta, axis);
      this._delta.add(axis, -Math.max(this._min, Math.min(this._max, position)));
    } else if (this._length !== 0) {
      const length = Math.sqrt(dot(this._delta, this._delta));

      if (!length) {
        return;
      }

      const target = this._targetLength(length);
      this._delta.scale(1 - target / length);
    }

    this._projectOffset(h, guard);
  }

  protected _projectOffset(h: number, guard?: (body: Body, dx: number, dy: number, dz: number) => void): void {
    const { a, b } = this;
    const length2 = dot(this._delta, this._delta);

    if (length2 < 1e-24) {
      return;
    }

    const coupled = (a.joints?.length ?? 0) > 1 || (b.joints?.length ?? 0) > 1;
    const k = Math.min(coupled ? 0.5 : 1, (10 * h) / Math.sqrt(length2)) / (a.invMass + b.invMass);

    if (a.invMass) {
      const s = k * a.invMass;

      if (guard) {
        guard(a, this._delta.x * s, this._delta.y * s, this._delta.z * s);
      } else {
        a.position.add(this._delta, s);
        a.refreshPosition();
        a.invalidateMotion();
      }
    }

    if (b.invMass) {
      const s = -k * b.invMass;

      if (guard) {
        guard(b, this._delta.x * s, this._delta.y * s, this._delta.z * s);
      } else {
        b.position.add(this._delta, s);
        b.refreshPosition();
        b.invalidateMotion();
      }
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

/** Omit length to capture the initial distance. Supply minLength or maxLength instead for slack between stops in meters. */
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
  /** Replace the motor with an implicit drive relative to the creation angle. */
  setDrive(drive: JointDrive3D): void;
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
  /** Replace the motor with an implicit drive along the slider axis. */
  setDrive(drive: JointDrive3D): void;
}
export const PrismaticJoint3D: new (options: Options<'hinge' | 'slider'>) => PrismaticJoint3D = class extends Joint {
  declare public readonly type: 'slider';

  public constructor(options: Options<'hinge' | 'slider'>) {
    super(options.a as Body, options.b as Body, { ...options, type: 'slider' });
  }
};

/** Pass `new ConeTwistJoint3D({ a, b, axis, swing })` to `world.addJoint`. Set the swing cap or elliptical limits about a nonzero axis local to A. Optional min and max bound twist. */
export interface ConeTwistJoint3D extends PhysicsJoint3D {
  readonly type: 'cone-twist';
}
export const ConeTwistJoint3D: new (options: Options<'cone-twist'>) => ConeTwistJoint3D = class extends Joint {
  declare public readonly type: 'cone-twist';

  public constructor(options: Options<'cone-twist'>) {
    super(options.a as Body, options.b as Body, { ...options, type: 'cone-twist' });
  }
};
