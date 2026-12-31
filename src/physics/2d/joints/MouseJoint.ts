import type { PointLike } from '#math/PointLike';

import { applyInverseTransform, applyTransform } from '#physics/2d/math';
import { PhysicsBody } from '#physics/2d/PhysicsBody';
import { Joint, type JointOptions, type JointSoftness } from './Joint';

/** Construction options for a {@link MouseJoint}. */
export interface MouseJointOptions extends Pick<JointOptions, 'breakForce' | 'breakTorque'> {
  /** The body to drag. */
  body: PhysicsBody;
  /** World point to pull the body toward - also the grab point on the body at creation. */
  target: Readonly<PointLike>;
  /** Positive finite soft-spring frequency in Hz (higher = snappier). Default `5`. */
  hertz?: number;
  /** Nonnegative finite soft-spring damping ratio; zero is undamped. Default `0.7`. */
  dampingRatio?: number;
  /** Positive maximum pulling force, finite or `Infinity`. Clamps the per-step impulse so heavy bodies lag. Default `Infinity`. */
  maxForce?: number;
}

/** Reused output sink - physics steps single-threaded, so a shared scratch is safe. */
const scratch: PointLike = { x: 0, y: 0 };

/**
 * Softly pulls a single body's grab point toward a movable **target** point
 * (typically the mouse cursor). The grab point is fixed on the body at creation;
 * update {@link target} each frame to drag. A soft constraint bounded by
 * {@link maxForce} - solved in the sub-step loop, warm-started. Internally the
 * "other" body is a private static ground sentinel, so this is a single-body
 * constraint that touches only the dragged body.
 */
export class MouseJoint extends Joint {
  private _hertz = 5;
  private _dampingRatio = 0.7;
  private _maxForce = Infinity;

  private readonly _localAnchorX: number;
  private readonly _localAnchorY: number;
  private _targetX: number;
  private _targetY: number;

  private _rx = 0;
  private _ry = 0;
  private _cx = 0;
  private _cy = 0;
  private _invK11 = 0;
  private _invK12 = 0;
  private _invK22 = 0;
  private _biasRate = 0;
  private _massScale = 1;
  private _impulseScale = 0;
  private _impulseX = 0;
  private _impulseY = 0;
  private _maxImpulse = 0;
  private _h = 0;

  public constructor(options: MouseJointOptions) {
    // Single-body constraint: a private static ground stands in for bodyA so the
    // island/solver machinery (which assumes two bodies) sees a static anchor that
    // it never integrates, unions or mutates.
    super(new PhysicsBody({ type: 'static', position: options.target }), options.body, true, options);

    applyInverseTransform(options.body.transform, options.target.x, options.target.y, scratch);
    this._localAnchorX = scratch.x;
    this._localAnchorY = scratch.y;
    this._targetX = options.target.x;
    this._targetY = options.target.y;

    this.hertz = options.hertz ?? 5;
    this.dampingRatio = options.dampingRatio ?? 0.7;
    this.maxForce = options.maxForce ?? Infinity;
  }

  /** Positive finite soft-spring frequency in Hz. Invalid assignments throw `RangeError`. */
  public get hertz(): number {
    return this._hertz;
  }

  public set hertz(value: number) {
    if (!Number.isFinite(value) || value <= 0) {
      throw new RangeError('MouseJoint.hertz must be finite and greater than zero.');
    }

    this._hertz = value;
  }

  /** Nonnegative finite damping ratio. Invalid assignments throw `RangeError`; zero is undamped. */
  public get dampingRatio(): number {
    return this._dampingRatio;
  }

  public set dampingRatio(value: number) {
    if (!Number.isFinite(value) || value < 0) {
      throw new RangeError('MouseJoint.dampingRatio must be finite and nonnegative.');
    }

    this._dampingRatio = value;
  }

  /** Positive pulling force limit, finite or `Infinity`. Invalid assignments throw `RangeError`. */
  public get maxForce(): number {
    return this._maxForce;
  }

  public set maxForce(value: number) {
    if (!(value > 0)) {
      throw new RangeError('MouseJoint.maxForce must be greater than zero.');
    }

    this._maxForce = value;
  }

  /** The world point the body is pulled toward. Reassigning wakes the body so a drag tracks live. */
  public get target(): Readonly<PointLike> {
    return { x: this._targetX, y: this._targetY };
  }

  public set target(value: Readonly<PointLike>) {
    this._targetX = value.x;
    this._targetY = value.y;
    this.bodyB.wake();
  }

  /** @internal */
  public override _prepare(h: number, _rigid: JointSoftness): void {
    const body = this.bodyB;

    this._active = this.enabled && !body.isSleeping && body.invMass > 0;

    if (!this._active) {
      return;
    }

    applyTransform(body.transform, this._localAnchorX, this._localAnchorY, scratch);
    this._rx = scratch.x - body.worldCenterOfMassX;
    this._ry = scratch.y - body.worldCenterOfMassY;
    this._cx = scratch.x - this._targetX;
    this._cy = scratch.y - this._targetY;

    const m = body.invMass;
    const i = body.invInertia;

    // 2×2 effective-mass matrix K (only the dragged body contributes) and its inverse.
    const k11 = m + i * this._ry * this._ry;
    const k12 = -i * this._rx * this._ry;
    const k22 = m + i * this._rx * this._rx;
    const det = k11 * k22 - k12 * k12;
    const invDet = det !== 0 ? 1 / det : 0;

    this._invK11 = invDet * k22;
    this._invK12 = -invDet * k12;
    this._invK22 = invDet * k11;
    this._maxImpulse = this.maxForce * h;
    this._h = h;

    const omega = 2 * Math.PI * this.hertz;
    const a1 = 2 * this.dampingRatio + h * omega;
    const a2 = h * omega * a1;
    const a3 = 1 / (1 + a2);

    this._biasRate = omega / a1;
    this._massScale = a2 * a3;
    this._impulseScale = a3;
  }

  /** @internal */
  public override _resetImpulses(): void {
    this._impulseX = 0;
    this._impulseY = 0;
  }

  /** @internal */
  public override _warmStart(): void {
    if (!this._active) {
      return;
    }

    this._applyImpulse(this._impulseX, this._impulseY);
  }

  /** @internal */
  public override _solve(useBias: boolean): void {
    if (!this._active) {
      return;
    }

    const body = this.bodyB;

    // Velocity of the grab point.
    const cdotX = body.linearVelocityX - body.angularVelocity * this._ry;
    const cdotY = body.linearVelocityY + body.angularVelocity * this._rx;
    // The spring is a real force, so the relax pass keeps its bias (a bias-free relax would
    // drive the grab point to rest and brake a throw). Positions advanced since _prepare, so
    // the relax pass measures the error at the advanced grab point to avoid applying it twice.
    const advance = useBias ? 0 : this._h;
    const rhsX = cdotX + this._biasRate * (this._cx + advance * cdotX);
    const rhsY = cdotY + this._biasRate * (this._cy + advance * cdotY);

    const solvedX = this._invK11 * rhsX + this._invK12 * rhsY;
    const solvedY = this._invK12 * rhsX + this._invK22 * rhsY;
    let impulseX = -this._massScale * solvedX - this._impulseScale * this._impulseX;
    let impulseY = -this._massScale * solvedY - this._impulseScale * this._impulseY;

    // Clamp the accumulated impulse magnitude to maxForce·h (a heavy body lags).
    const oldX = this._impulseX;
    const oldY = this._impulseY;
    this._impulseX += impulseX;
    this._impulseY += impulseY;

    const magnitude = Math.hypot(this._impulseX, this._impulseY);

    if (magnitude > this._maxImpulse) {
      const scale = this._maxImpulse / magnitude;

      this._impulseX *= scale;
      this._impulseY *= scale;
    }

    impulseX = this._impulseX - oldX;
    impulseY = this._impulseY - oldY;
    this._applyImpulse(impulseX, impulseY);
  }

  private _applyImpulse(jx: number, jy: number): void {
    const body = this.bodyB;

    body.linearVelocityX += body.invMass * jx;
    body.linearVelocityY += body.invMass * jy;
    body.angularVelocity += body.invInertia * (this._rx * jy - this._ry * jx);
  }
}
