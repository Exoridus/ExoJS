import type { PointLike } from '#math/PointLike';
import type { PhysicsBody } from '#physics/2d/PhysicsBody';

import { Joint, type JointOptions, type JointSoftness } from './Joint';

/** Position in pixels or radians. Velocity is in pixels/s or rad/s. */
export interface JointDrive {
  position: number;
  velocity?: number;
  stiffness: number;
  damping: number;
  /** Force or torque cap in the world's mass, pixel and second units. */
  maxForce: number;
}

/** Locks or frees a joint axis, or sets limits and an optional drive for that axis. */
export type AxisConstraint = 'locked' | 'free' | { min?: number; max?: number; drive?: JointDrive };

interface Endpoints extends JointOptions {
  bodyA: PhysicsBody;
  bodyB: PhysicsBody;
}

interface Anchors extends Endpoints {
  /** Anchor local to the authored origin of A, in pixels. Defaults to zero. */
  anchorA?: Readonly<PointLike>;
  /** Anchor local to the authored origin of B, in pixels. Defaults to zero. */
  anchorB?: Readonly<PointLike>;
}

const finite = (value: number, min = -1e12): number => {
  if (!Number.isFinite(value) || value < min || value > 1e12) {
    throw new RangeError('Invalid joint parameter.');
  }

  return value;
};

const angle = (body: PhysicsBody): number => body.angle + body._deltaAngle;

class Anchor {
  public x = 0;
  public y = 0;
  public rx = 0;
  public ry = 0;
  private readonly _x;
  private readonly _y;

  public constructor(
    private readonly _body: PhysicsBody,
    local?: Readonly<PointLike>,
  ) {
    this._x = finite(local?.x ?? 0);
    this._y = finite(local?.y ?? 0);
    this.update();
  }

  public update(): void {
    const b = this._body;
    const c = b.transform.cos * b._deltaCos - b.transform.sin * b._deltaSin;
    const s = b.transform.sin * b._deltaCos + b.transform.cos * b._deltaSin;
    const x = this._x - b.centerOfMassX;
    const y = this._y - b.centerOfMassY;
    this.rx = c * x - s * y;
    this.ry = s * x + c * y;
    this.x = b.worldCenterOfMassX + b._deltaPosX + this.rx;
    this.y = b.worldCenterOfMassY + b._deltaPosY + this.ry;
  }
}

class Axis {
  public ax = 0;
  public ay = 0;
  public aw = 0;
  public bx = 0;
  public by = 0;
  public bw = 0;
  public position = 0;
  private readonly _min;
  private readonly _max;
  private _impulse = 0;
  private _motor = 0;
  private _drive: JointDrive | undefined;

  public get driven(): boolean {
    return this._drive !== undefined && (this._drive.stiffness > 0 || this._drive.velocity !== 0);
  }

  public supports(pull: number): boolean {
    return this._min === this._max || Math.abs(pull) < 1e-12 || (pull > 0 ? this.position >= this._max : this.position <= this._min);
  }

  public constructor(config: AxisConstraint) {
    if (config === 'locked') {
      this._min = this._max = 0;

      return;
    }

    if (config !== 'free' && typeof config !== 'object') {
      throw new TypeError('Expected an axis constraint.');
    }

    const o = config === 'free' ? undefined : config;
    this._min = o?.min === undefined ? -Infinity : finite(o.min);
    this._max = o?.max === undefined ? Infinity : finite(o.max);

    if (this._min > this._max) {
      throw new RangeError('Inverted joint limits.');
    }

    if (o?.drive) {
      this.setDrive(o.drive);
    }
  }

  public setDrive(drive: JointDrive | null): void {
    if (this._min === this._max) {
      throw new RangeError('Cannot drive a locked axis.');
    }

    if (drive === null) {
      this._drive = undefined;
      this._motor = 0;

      return;
    }

    const position = finite(drive.position);
    const velocity = finite(drive.velocity ?? 0);
    const stiffness = finite(drive.stiffness, 0);
    const damping = finite(drive.damping, 0);
    const maxForce = finite(drive.maxForce, 0);
    this._drive = maxForce && (stiffness || damping) ? { position, velocity, stiffness, damping, maxForce } : undefined;
    this._motor = 0;
  }

  public reset(): void {
    this._impulse = this._motor = 0;
  }

  public warm(a: PhysicsBody, b: PhysicsBody): void {
    this._apply(a, b, this._impulse + this._motor);
  }

  private _apply(a: PhysicsBody, b: PhysicsBody, p: number): void {
    a.linearVelocityX += a.invMass * this.ax * p;
    a.linearVelocityY += a.invMass * this.ay * p;
    a.angularVelocity += a.invInertia * this.aw * p;
    b.linearVelocityX += b.invMass * this.bx * p;
    b.linearVelocityY += b.invMass * this.by * p;
    b.angularVelocity += b.invInertia * this.bw * p;
  }

  private _speed(a: PhysicsBody, b: PhysicsBody): number {
    return (
      this.ax * a.linearVelocityX +
      this.ay * a.linearVelocityY +
      this.aw * a.angularVelocity +
      this.bx * b.linearVelocityX +
      this.by * b.linearVelocityY +
      this.bw * b.angularVelocity
    );
  }

  public solve(a: PhysicsBody, b: PhysicsBody, h: number, rigid: JointSoftness, bias: boolean): void {
    const k =
      a.invMass * (this.ax * this.ax + this.ay * this.ay) +
      a.invInertia * this.aw * this.aw +
      b.invMass * (this.bx * this.bx + this.by * this.by) +
      b.invInertia * this.bw * this.bw;

    if (!(k > 0)) {
      this.reset();

      return;
    }

    const drive = this._drive;

    if (bias && drive) {
      const d = drive.damping + h * drive.stiffness;
      const load = drive.stiffness * (drive.position - this.position) + drive.damping * (drive.velocity ?? 0);
      const free = this._speed(a, b) - k * this._motor;
      const next = (h * (load - d * free)) / (1 + h * d * k);
      const cap = h * drive.maxForce;
      const old = this._motor;
      this._motor = Math.max(-cap, Math.min(cap, next));
      this._apply(a, b, this._motor - old);
    }

    const min = this._min;
    const max = this._max;
    const value = this.position;
    const old = this._impulse;
    const free = this._speed(a, b) - k * old;
    let next: number;

    if (min === max) {
      next = (-(free + (bias ? rigid.biasRate * (value - min) : 0)) * (bias ? rigid.massScale : 1)) / k;
    } else {
      // Only the violated side recovers. Inside the interval limit the approach speed.
      const rate = bias ? rigid.biasRate : 0;
      const lower = value > min ? (min - value) / h : rate * (min - value);
      const upper = value < max ? (max - value) / h : rate * (max - value);
      next = (Math.max(lower, Math.min(upper, free)) - free) / k;
    }

    this._impulse = next;
    this._apply(a, b, next - old);
  }
}

abstract class AxisJoint extends Joint {
  private _h = 0;
  private _rigid!: JointSoftness;

  protected constructor(
    options: Endpoints,
    protected readonly rows: Axis[],
  ) {
    super(options.bodyA, options.bodyB, options.collideConnected, options);
  }

  protected abstract updateRows(): void;

  public override _prepare(h: number, rigid: JointSoftness): void {
    this._active = this.enabled && !this.bodyA.isSleeping && !this.bodyB.isSleeping && (this.bodyA.invMass > 0 || this.bodyB.invMass > 0);
    this._h = h;
    this._rigid = rigid;

    if (!this._active) {
      this._resetImpulses();
    }
  }

  public override _resetImpulses(): void {
    for (const row of this.rows) {
      row.reset();
    }
  }

  public override _warmStart(): void {
    this.updateRows();

    for (const row of this.rows) {
      row.warm(this.bodyA, this.bodyB);
    }
  }

  public override _solve(useBias: boolean): void {
    if (!useBias) {
      this.updateRows();
    }

    for (const row of this.rows) {
      row.solve(this.bodyA, this.bodyB, this._h, this._rigid, useBias);
    }
  }
}

const coordinates = ['x', 'y', 'angle'] as const;

/** Defines joint frames on both bodies and the constraints that apply along each axis. */
export interface GenericJointOptions extends Anchors {
  /** Orientation of the translation axes in A's local frame, in radians. */
  frameA?: number;
  /** Local orientation in B. Omit to align both frames at creation. */
  frameB?: number;
  axes: Partial<Record<'x' | 'y' | 'angle', AxisConstraint>>;
}

/** Independent translation and unwrapped relative angle constraints. Unspecified axes are free. */
export class GenericJoint extends AxisJoint {
  private readonly _a;
  private readonly _b;
  private readonly _frameA;
  private readonly _frameB;

  public constructor(options: GenericJointOptions) {
    const axes = options.axes;
    super(options, [new Axis(axes.x ?? 'free'), new Axis(axes.y ?? 'free'), new Axis(axes.angle ?? 'free')]);
    this._a = new Anchor(this.bodyA, options.anchorA);
    this._b = new Anchor(this.bodyB, options.anchorB);
    this._frameA = finite(options.frameA ?? 0);
    this._frameB = finite(options.frameB ?? this.bodyA.angle + this._frameA - this.bodyB.angle);
    this.rows[2]!.aw = -1;
    this.rows[2]!.bw = 1;
  }

  /** @internal */
  public override _isDriven(): boolean {
    return this.rows[0]!.driven || this.rows[1]!.driven || this.rows[2]!.driven;
  }

  public override _supportsGravity(body: PhysicsBody, gx: number, gy: number): boolean {
    const scale = body === this.bodyA ? -body.gravityScale : body.gravityScale;

    for (let i = 0; i < 2; i++) {
      const axis = this.rows[i]!;

      if (!axis.supports(scale * (gx * axis.bx + gy * axis.by))) {
        return false;
      }
    }

    return true;
  }

  /** Copy a new target or pass null to release the selected axis. */
  public setAxisDrive(axis: 'x' | 'y' | 'angle', drive: JointDrive | null): void {
    const index = coordinates.indexOf(axis);
    const row = this.rows[index];

    if (!row) {
      throw new RangeError('Invalid joint axis.');
    }

    row.setDrive(drive);
    this.bodyA.wake();
    this.bodyB.wake();
  }

  protected override updateRows(): void {
    const a = this._a;
    const b = this._b;
    a.update();
    b.update();
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const theta = angle(this.bodyA) + this._frameA;
    const c = Math.cos(theta);
    const s = Math.sin(theta);

    for (let i = 0; i < 2; i++) {
      const row = this.rows[i]!;
      const x = i === 0 ? c : -s;
      const y = i === 0 ? s : c;
      row.position = x * dx + y * dy;
      row.ax = -x;
      row.ay = -y;
      row.bx = x;
      row.by = y;
      // The reference frame rotates with A, so the lever is measured to B's anchor.
      row.aw = (a.ry + dy) * x - (a.rx + dx) * y;
      row.bw = b.rx * y - b.ry * x;
    }

    this.rows[2]!.position = angle(this.bodyB) + this._frameB - theta;
  }
}

/** Sets the ratio coupling the motion of the two joints in a gear constraint. */
export interface GearJointOptions extends Endpoints {
  /** Nonzero signed coefficient of body B's angle. Positive gears counter-rotate. */
  ratio: number;
}

/** Couple two rotations to the fixed world. Add bearings separately to hold their shaft positions. */
export class GearJoint extends AxisJoint {
  private readonly _phase;

  public override _supportsGravity(): boolean {
    return false;
  }

  public constructor(options: GearJointOptions) {
    const ratio = finite(options.ratio);

    if (!ratio) {
      throw new RangeError('Expected a nonzero gear ratio.');
    }

    super(options, [new Axis('locked')]);
    const row = this.rows[0]!;
    row.aw = 1;
    row.bw = ratio;
    this._phase = this.bodyA.angle + ratio * this.bodyB.angle;
  }

  protected override updateRows(): void {
    const row = this.rows[0]!;
    row.position = angle(this.bodyA) + row.bw * angle(this.bodyB) - this._phase;
  }
}

/** Connects bodies through two guide points with a shared length and a pulley ratio. */
export interface PulleyJointOptions extends Anchors {
  /** First fixed guide in world pixels. */
  guideA: Readonly<PointLike>;
  /** Second fixed guide in world pixels. */
  guideB: Readonly<PointLike>;
  /** Positive length coefficient on B. Defaults to 1. */
  ratio?: number;
  /** Maximum weighted length in pixels. Omit to capture the initial weighted length. */
  length?: number;
}

/** A tension-only cable between two body anchors over two fixed world guides. */
export class PulleyJoint extends AxisJoint {
  public override _supportsGravity(body: PhysicsBody, gx: number, gy: number): boolean {
    const axis = this.rows[0]!;
    const pull = body === this.bodyA ? gx * axis.ax + gy * axis.ay : gx * axis.bx + gy * axis.by;

    return pull * body.gravityScale > 0 && axis.supports(pull * body.gravityScale);
  }

  private readonly _a;
  private readonly _b;
  private readonly _ax;
  private readonly _ay;
  private readonly _bx;
  private readonly _by;
  private readonly _ratio;

  public constructor(options: PulleyJointOptions) {
    const a = new Anchor(options.bodyA, options.anchorA);
    const b = new Anchor(options.bodyB, options.anchorB);
    const ax = finite(options.guideA.x);
    const ay = finite(options.guideA.y);
    const bx = finite(options.guideB.x);
    const by = finite(options.guideB.y);
    const ratio = finite(options.ratio ?? 1, 1e-12);
    const length = finite(options.length ?? Math.hypot(a.x - ax, a.y - ay) + ratio * Math.hypot(b.x - bx, b.y - by), 1e-12);
    super(options, [new Axis({ max: length })]);
    this._a = a;
    this._b = b;
    this._ax = ax;
    this._ay = ay;
    this._bx = bx;
    this._by = by;
    this._ratio = ratio;
  }

  protected override updateRows(): void {
    const a = this._a;
    const b = this._b;
    a.update();
    b.update();
    const ax = a.x - this._ax;
    const ay = a.y - this._ay;
    const bx = b.x - this._bx;
    const by = b.y - this._by;
    const la = Math.hypot(ax, ay);
    const lb = Math.hypot(bx, by);
    const row = this.rows[0]!;
    row.position = la + this._ratio * lb;
    row.ax = la ? ax / la : 0;
    row.ay = la ? ay / la : 0;
    row.aw = a.rx * row.ay - a.ry * row.ax;
    row.bx = lb ? (this._ratio * bx) / lb : 0;
    row.by = lb ? (this._ratio * by) / lb : 0;
    row.bw = b.rx * row.by - b.ry * row.bx;
  }
}
