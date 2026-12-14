import type { Vector3Like } from './Vector3';

/** Structural quaternion in x, y, z, w order. */
export interface QuaternionLike {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly w: number;
}

/** Mutable rotation quaternion. Angles are radians; identity is (0, 0, 0, 1). */
export class Quaternion implements QuaternionLike {
  private _x: number;
  private _y: number;
  private _z: number;
  private _w: number;

  public constructor(x = 0, y = 0, z = 0, w = 1) {
    this._x = x;
    this._y = y;
    this._z = z;
    this._w = w;
  }

  public get x(): number {
    return this._x;
  }

  public set x(value: number) {
    this.set(value, this._y, this._z, this._w);
  }

  public get y(): number {
    return this._y;
  }

  public set y(value: number) {
    this.set(this._x, value, this._z, this._w);
  }

  public get z(): number {
    return this._z;
  }

  public set z(value: number) {
    this.set(this._x, this._y, value, this._w);
  }

  public get w(): number {
    return this._w;
  }

  public set w(value: number) {
    this.set(this._x, this._y, this._z, value);
  }

  public set(x: number, y: number, z: number, w: number): this {
    if (x !== this._x || y !== this._y || z !== this._z || w !== this._w) {
      this._x = x;
      this._y = y;
      this._z = z;
      this._w = w;
      this._changed();
    }

    return this;
  }

  public identity(): this {
    return this.set(0, 0, 0, 1);
  }

  public copy(value: QuaternionLike): this {
    return this.set(value.x, value.y, value.z, value.w);
  }

  public clone(): Quaternion {
    return new Quaternion(this._x, this._y, this._z, this._w);
  }

  public normalize(): this {
    const maximum = Math.max(Math.abs(this._x), Math.abs(this._y), Math.abs(this._z), Math.abs(this._w));

    if (!(maximum > 0) || !Number.isFinite(maximum)) {
      throw new RangeError('A rotation quaternion must be finite and nonzero.');
    }

    const x = this._x / maximum;
    const y = this._y / maximum;
    const z = this._z / maximum;
    const w = this._w / maximum;
    const length = Math.hypot(x, y, z, w);

    return this.set(x / length, y / length, z / length, w / length);
  }

  public setFromAxisAngle(axis: Vector3Like, angle: number): this {
    const maximum = Math.max(Math.abs(axis.x), Math.abs(axis.y), Math.abs(axis.z));

    if (!(maximum > 0) || !Number.isFinite(maximum) || !Number.isFinite(angle)) {
      throw new RangeError('Axis-angle rotation requires a finite nonzero axis and a finite angle.');
    }

    const x = axis.x / maximum;
    const y = axis.y / maximum;
    const z = axis.z / maximum;
    const factor = Math.sin(angle * 0.5) / Math.hypot(x, y, z);

    return this.set(x * factor, y * factor, z * factor, Math.cos(angle * 0.5));
  }

  /** Yaw about Y, then pitch about X, then roll about Z (YXZ order). */
  public setFromEuler(yaw: number, pitch = 0, roll = 0): this {
    if (!Number.isFinite(yaw) || !Number.isFinite(pitch) || !Number.isFinite(roll)) {
      throw new RangeError('Euler angles must be finite.');
    }

    const cy = Math.cos(yaw * 0.5);
    const sy = Math.sin(yaw * 0.5);
    const cx = Math.cos(pitch * 0.5);
    const sx = Math.sin(pitch * 0.5);
    const cz = Math.cos(roll * 0.5);
    const sz = Math.sin(roll * 0.5);

    return this.set(cy * sx * cz + sy * cx * sz, sy * cx * cz - cy * sx * sz, cy * cx * sz - sy * sx * cz, cy * cx * cz + sy * sx * sz);
  }

  public multiply(value: QuaternionLike): this {
    return this.multiplyQuaternions(this, value);
  }

  public premultiply(value: QuaternionLike): this {
    return this.multiplyQuaternions(value, this);
  }

  public multiplyQuaternions(a: QuaternionLike, b: QuaternionLike): this {
    return this.set(
      a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
      a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
      a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
      a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z,
    );
  }

  /** Inverse rotation. Normalizes first, so non-unit authored rotations are accepted. */
  public invert(): this {
    this.normalize();

    return this.set(-this._x, -this._y, -this._z, this._w);
  }

  /** Shortest-path spherical interpolation. Inputs are normalized, including antipodal rotations. */
  public slerp(value: QuaternionLike, alpha: number): this {
    if (!Number.isFinite(alpha)) {
      throw new RangeError('Quaternion interpolation requires a finite fraction.');
    }

    const am = Math.max(Math.abs(this._x), Math.abs(this._y), Math.abs(this._z), Math.abs(this._w));
    const bm = Math.max(Math.abs(value.x), Math.abs(value.y), Math.abs(value.z), Math.abs(value.w));

    if (!(am > 0) || !(bm > 0) || !Number.isFinite(am) || !Number.isFinite(bm)) {
      throw new RangeError('Quaternion interpolation requires finite nonzero rotations.');
    }

    const al = Math.hypot(this._x / am, this._y / am, this._z / am, this._w / am);
    const bl = Math.hypot(value.x / bm, value.y / bm, value.z / bm, value.w / bm);
    const ax = this._x / am / al;
    const ay = this._y / am / al;
    const az = this._z / am / al;
    const aw = this._w / am / al;
    let bx = value.x / bm / bl;
    let by = value.y / bm / bl;
    let bz = value.z / bm / bl;
    let bw = value.w / bm / bl;
    let dot = ax * bx + ay * by + az * bz + aw * bw;

    if (dot < 0) {
      dot = -dot;
      bx = -bx;
      by = -by;
      bz = -bz;
      bw = -bw;
    }

    let first = 1 - alpha;
    let second = alpha;

    if (dot < 0.9995) {
      const angle = Math.acos(Math.min(1, dot));
      const sine = Math.sin(angle);
      first = Math.sin((1 - alpha) * angle) / sine;
      second = Math.sin(alpha * angle) / sine;
    }

    return this.set(ax * first + bx * second, ay * first + by * second, az * first + bz * second, aw * first + bw * second).normalize();
  }

  /** Set from the orthonormal columns of a rotation basis. */
  public setFromBasis(right: Vector3Like, up: Vector3Like, back: Vector3Like): this {
    const trace = right.x + up.y + back.z;
    let x: number;
    let y: number;
    let z: number;
    let w: number;

    if (trace > 0) {
      const s = 2 * Math.sqrt(trace + 1);
      x = (up.z - back.y) / s;
      y = (back.x - right.z) / s;
      z = (right.y - up.x) / s;
      w = s * 0.25;
    } else if (right.x > up.y && right.x > back.z) {
      const s = 2 * Math.sqrt(1 + right.x - up.y - back.z);
      x = s * 0.25;
      y = (up.x + right.y) / s;
      z = (back.x + right.z) / s;
      w = (up.z - back.y) / s;
    } else if (up.y > back.z) {
      const s = 2 * Math.sqrt(1 + up.y - right.x - back.z);
      x = (up.x + right.y) / s;
      y = s * 0.25;
      z = (back.y + up.z) / s;
      w = (back.x - right.z) / s;
    } else {
      const s = 2 * Math.sqrt(1 + back.z - right.x - up.y);
      x = (back.x + right.z) / s;
      y = (back.y + up.z) / s;
      z = s * 0.25;
      w = (right.y - up.x) / s;
    }

    return this.set(x, y, z, w).normalize();
  }

  protected _changed(): void {
    // Value quaternions have no owner.
  }
}
