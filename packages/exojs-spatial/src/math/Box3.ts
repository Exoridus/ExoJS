import type { Matrix4 } from './Matrix4';
import { Vector3, type Vector3Like } from './Vector3';

/** Axis-aligned spatial bounds. An inverted range represents the empty set. */
export class Box3 {
  public readonly min = new Vector3(Infinity, Infinity, Infinity);
  public readonly max = new Vector3(-Infinity, -Infinity, -Infinity);

  public constructor(min?: Vector3Like, max?: Vector3Like) {
    if (min !== undefined && max !== undefined) {
      this.set(min, max);
    }
  }

  public get empty(): boolean {
    return this.min.x > this.max.x || this.min.y > this.max.y || this.min.z > this.max.z;
  }

  public set(min: Vector3Like, max: Vector3Like): this {
    this.min.copy(min);
    this.max.copy(max);

    return this;
  }

  public copy(value: Box3): this {
    return this.set(value.min, value.max);
  }

  public clone(): Box3 {
    return new Box3(this.min, this.max);
  }

  public makeEmpty(): this {
    this.min.set(Infinity, Infinity, Infinity);
    this.max.set(-Infinity, -Infinity, -Infinity);

    return this;
  }

  public expandByPoint(point: Vector3Like): this {
    this.min.set(Math.min(this.min.x, point.x), Math.min(this.min.y, point.y), Math.min(this.min.z, point.z));
    this.max.set(Math.max(this.max.x, point.x), Math.max(this.max.y, point.y), Math.max(this.max.z, point.z));

    return this;
  }

  public union(value: Box3): this {
    if (!value.empty) {
      this.expandByPoint(value.min);
      this.expandByPoint(value.max);
    }

    return this;
  }

  public containsPoint(point: Vector3Like): boolean {
    return (
      point.x >= this.min.x &&
      point.x <= this.max.x &&
      point.y >= this.min.y &&
      point.y <= this.max.y &&
      point.z >= this.min.z &&
      point.z <= this.max.z
    );
  }

  public intersectsBox(value: Box3): boolean {
    return (
      !this.empty &&
      !value.empty &&
      this.min.x <= value.max.x &&
      this.max.x >= value.min.x &&
      this.min.y <= value.max.y &&
      this.max.y >= value.min.y &&
      this.min.z <= value.max.z &&
      this.max.z >= value.min.z
    );
  }

  public getCenter(out: Vector3): Vector3 {
    return this.empty
      ? out.set(0, 0, 0)
      : out.set(this.min.x * 0.5 + this.max.x * 0.5, this.min.y * 0.5 + this.max.y * 0.5, this.min.z * 0.5 + this.max.z * 0.5);
  }

  public getSize(out: Vector3): Vector3 {
    return this.empty ? out.set(0, 0, 0) : out.set(this.max.x - this.min.x, this.max.y - this.min.y, this.max.z - this.min.z);
  }

  /** Exact enclosing AABB for an affine transform, including reflections and shear. */
  public applyMatrix4(matrix: Matrix4): this {
    if (this.empty) {
      return this;
    }

    const m = matrix.elements;

    if (m[3] !== 0 || m[7] !== 0 || m[11] !== 0 || m[15] !== 1) {
      throw new RangeError('Box3.applyMatrix4() requires an affine matrix.');
    }

    const minX = this.min.x;
    const minY = this.min.y;
    const minZ = this.min.z;
    const maxX = this.max.x;
    const maxY = this.max.y;
    const maxZ = this.max.z;
    let lowX = Infinity;
    let lowY = Infinity;
    let lowZ = Infinity;
    let highX = -Infinity;
    let highY = -Infinity;
    let highZ = -Infinity;

    for (let corner = 0; corner < 8; corner++) {
      const x = (corner & 1) === 0 ? minX : maxX;
      const y = (corner & 2) === 0 ? minY : maxY;
      const z = (corner & 4) === 0 ? minZ : maxZ;
      const tx = m[0]! * x + m[4]! * y + m[8]! * z + m[12]!;
      const ty = m[1]! * x + m[5]! * y + m[9]! * z + m[13]!;
      const tz = m[2]! * x + m[6]! * y + m[10]! * z + m[14]!;

      if (!Number.isFinite(tx) || !Number.isFinite(ty) || !Number.isFinite(tz)) {
        throw new RangeError('Transformed bounds exceed the finite numerical range.');
      }

      lowX = Math.min(lowX, tx);
      lowY = Math.min(lowY, ty);
      lowZ = Math.min(lowZ, tz);
      highX = Math.max(highX, tx);
      highY = Math.max(highY, ty);
      highZ = Math.max(highZ, tz);
    }

    this.min.set(lowX, lowY, lowZ);
    this.max.set(highX, highY, highZ);

    return this;
  }
}
