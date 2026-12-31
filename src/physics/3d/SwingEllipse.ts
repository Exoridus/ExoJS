import type { QuaternionLike } from '#math/Quaternion';
import type { Vector3Like as V } from '#math/Vector3';

import { clamp, dot, scalar, validate, Vec } from './math';

/** Four acute swing limits in radians. Negative directions default to their positive counterparts. */
export interface SwingEllipse3D {
  /** First direction of deflection in A's frame, projected perpendicular to the joint axis. */
  direction: V;
  positive: number;
  negative?: number;
  /** Second direction is the joint axis crossed with the first. */
  sidePositive: number;
  sideNegative?: number;
}

const slope = (angle: number): number => 1 / Math.tan(scalar(angle, 1e-5, Math.PI / 2 - 1e-5));

export class SwingEllipse {
  public readonly first = new Vec();
  public readonly side = new Vec();
  private readonly _u = new Vec();
  private readonly _v = new Vec();
  private readonly _scratch = new Vec();
  private readonly _right;
  private readonly _left;
  private readonly _up;
  private readonly _down;
  private readonly _min;
  public readonly max;
  public remaining = 0;

  public constructor(axis: V, limits: SwingEllipse3D) {
    const first = this.first.copy(validate(limits.direction));
    const length = dot(first, first);
    first.add(axis, -dot(first, axis));

    if (dot(first, first) <= 1e-20 * length) {
      throw new RangeError('Expected a transverse swing direction.');
    }

    this.side.cross(axis, first).normalize();
    first.cross(this.side, axis).normalize();
    this._right = slope(limits.positive);
    this._left = slope(limits.negative ?? limits.positive);
    this._up = slope(limits.sidePositive);
    this._down = slope(limits.sideNegative ?? limits.sidePositive);
    this._min = Math.atan2(1, Math.max(this._right, this._left, this._up, this._down));
    this.max = Math.atan2(1, Math.min(this._right, this._left, this._up, this._down));
  }

  private _radius(x: number, y: number): number {
    return Math.hypot(x * (x < 0 ? this._left : this._right), y * (y < 0 ? this._down : this._up));
  }

  public rim(axis: V, azimuth: number, out: Vec): void {
    const x = Math.cos(azimuth),
      y = Math.sin(azimuth);
    out.copy(axis).scale(this._radius(x, y)).add(this.first, x).add(this.side, y).normalize();
  }

  public prepare(n: Vec, other: Vec, rotation: QuaternionLike, axis: Vec, sin: number, cos: number): number {
    const u = this._u.rotate(this.first, rotation),
      v = this._v.rotate(this.side, rotation);

    if (sin <= 1e-10 || cos <= 0) {
      // At the poles use the impending or canonical escape meridian. Behind the
      // equator the closest tangent plane can otherwise push toward opposition.
      const tangent = this._scratch.cross(axis, n);
      const limit = Math.atan2(1, this._radius(dot(tangent, u), dot(tangent, v)));
      const d = Math.atan2(sin, cos) - limit;
      this.remaining = cos > 0 ? this._min - sin : -d;

      return d;
    }

    const x = dot(other, u),
      y = dot(other, v);
    const sx = x < 0 ? this._left : this._right,
      sy = y < 0 ? this._down : this._up;
    const r = Math.hypot(sx * x, sy * y);
    // F(o)=hypot(sx*x,sy*y)-z. The normalized tangent plane gives the
    // unilateral angular row o cross grad(F) and its signed great-circle error.
    const gradient = this._scratch
      .copy(u)
      .scale((sx * sx * x) / r)
      .add(v, (sy * sy * y) / r)
      .add(n, -1);
    axis.cross(other, gradient).normalize();
    const d = Math.asin(clamp((r - cos) / Math.sqrt(dot(gradient, gradient)), 1));
    // The global Lipschitz bound covers changing quadrants, unlike the local row.
    this.remaining = d > 0 ? -d : (cos - r) * Math.sin(this._min);

    return d;
  }

  public containsEnd(n: Vec, other: Vec, velocity: Vec, angle: number, speed: number, axial: number): boolean {
    const c = Math.cos(angle);
    const end = this._scratch
      .cross(velocity, other)
      .scale(Math.sin(angle) / speed)
      .add(other, c)
      .add(velocity, (axial * (1 - c)) / (speed * speed));

    return this._radius(dot(end, this._u), dot(end, this._v)) <= dot(n, end) + 1e-12;
  }
}
