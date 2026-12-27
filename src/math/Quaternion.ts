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
    const { _x: x, _y: y, _z: z, _w: w } = this;
    const squared = x * x + y * y + z * z + w * w;

    // Outside this range, or for NaN, the squares may have overflowed or lost components that matter.
    if (!(squared > 1e-200 && squared < 1e200)) {
      const maximum = Math.max(Math.abs(x), Math.abs(y), Math.abs(z), Math.abs(w));

      if (!(maximum > 0) || !Number.isFinite(maximum)) {
        throw new RangeError('A rotation quaternion must be finite and nonzero.');
      }

      return this.set(x / maximum, y / maximum, z / maximum, w / maximum).normalize();
    }

    const length = Math.sqrt(squared);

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
    const factor = Math.sin(angle * 0.5) / Math.sqrt(x * x + y * y + z * z);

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

    const { _x: ax, _y: ay, _z: az, _w: aw } = startScratch.copy(this).normalize();
    let { _x: bx, _y: by, _z: bz, _w: bw } = endScratch.copy(value).normalize();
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

const startScratch = new Quaternion();
const endScratch = new Quaternion();
