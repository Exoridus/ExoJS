import type { QuaternionLike as Q } from '#math/Quaternion';
import type { Vector3Like as V } from '#math/Vector3';

export const zero = Object.freeze({ x: 0, y: 0, z: 0 });
export const identity = Object.freeze({ ...zero, w: 1 });

export const scalar = (x: number, min = -1e12, max = 1e12): number => {
  if (!Number.isFinite(x) || x < min || x > max) {
    throw new RangeError('Physics value outside supported range.');
  }

  return x;
};

export const validate = (v: V): V => {
  scalar(v.x);
  scalar(v.y);
  scalar(v.z);

  return v;
};

export const dot = (a: V, b: V): number => a.x * b.x + a.y * b.y + a.z * b.z;
export const clamp = (n: number, r: number): number => Math.max(-r, Math.min(n, r));
export const squared = (a: V, b: V): number => (a.x - b.x) ** 2 + (a.y - b.y) ** 2 + (a.z - b.z) ** 2;
export class Vec {
  // Seed double fields before the first integer-valued pose. Transitioning
  // hot vector stores from small integers later created boxed numbers in V8.
  public x = -0;
  public y = -0;
  public z = -0;

  public constructor(x = 0, y = 0, z = 0) {
    this.set(x, y, z);
  }

  public set(x: number, y: number, z: number): this {
    this.x = x;
    this.y = y;
    this.z = z;

    return this;
  }

  public copy(a: V): this {
    return this.set(a.x, a.y, a.z);
  }

  public sub(a: V, b: V): this {
    return this.set(a.x - b.x, a.y - b.y, a.z - b.z);
  }

  public add(a: V, k = 1): this {
    return this.set(this.x + k * a.x, this.y + k * a.y, this.z + k * a.z);
  }

  public scale(k: number): this {
    return this.set(this.x * k, this.y * k, this.z * k);
  }

  public cross(a: V, b: V): this {
    return this.set(a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x);
  }

  public normalize(): this {
    return this.scale(1 / Math.sqrt(dot(this, this)));
  }

  public rotate(a: V, q: Q): this {
    const x = 2 * (q.y * a.z - q.z * a.y),
      y = 2 * (q.z * a.x - q.x * a.z),
      z = 2 * (q.x * a.y - q.y * a.x);

    return this.set(a.x + q.w * x + q.y * z - q.z * y, a.y + q.w * y + q.z * x - q.x * z, a.z + q.w * z + q.x * y - q.y * x);
  }
}
export class Rot {
  // Seed double fields so V8 stores quaternion components unboxed from first write.
  public x = -0;
  public y = -0;
  public z = -0;
  public w = -0;

  public constructor() {
    this.w = 1;
  }

  public set(x: number, y: number, z: number, w: number): this {
    this.x = x;
    this.y = y;
    this.z = z;
    this.w = w;

    return this;
  }

  public copy(q: Q): this {
    return this.set(q.x, q.y, q.z, q.w);
  }

  public read(q: Q): this {
    validate(q);
    scalar(q.w);
    const k = 1 / scalar(Math.sqrt(dot(q, q) + q.w * q.w), 1e-12, 3e12);

    return this.set(q.x * k, q.y * k, q.z * k, q.w * k);
  }

  public mul(a: Q, b: Q): this {
    return this.set(
      a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
      a.w * b.y + a.y * b.w + a.z * b.x - a.x * b.z,
      a.w * b.z + a.z * b.w + a.x * b.y - a.y * b.x,
      a.w * b.w - dot(a, b),
    );
  }

  public inverse(q: Q): this {
    return this.set(-q.x, -q.y, -q.z, q.w);
  }

  public integrate(v: V, h: number): void {
    const l = Math.sqrt(dot(v, v));

    if (l === 0) {
      return;
    }

    const half = h * l * 0.5,
      k = Math.sin(half) / l,
      w = Math.cos(half);
    const { x, y, z } = this;
    this.set(
      w * x + k * (this.w * v.x + v.y * z - v.z * y),
      w * y + k * (this.w * v.y + v.z * x - v.x * z),
      w * z + k * (this.w * v.z + v.x * y - v.y * x),
      w * this.w - k * dot(this, v),
    );
    const s = 1 / Math.sqrt(dot(this, this) + this.w * this.w);
    this.set(this.x * s, this.y * s, this.z * s, this.w * s);
  }
}
