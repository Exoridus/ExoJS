import { Vector3, type Vector3Like } from './Vector3';

/** Plane equation normal.dot(point) + constant = 0. */
export class Plane3 {
  public readonly normal = new Vector3(1, 0, 0);
  public constant: number;

  public constructor(normal?: Vector3Like, constant = 0) {
    if (normal !== undefined) {
      this.normal.copy(normal);
    }

    this.constant = constant;
  }

  public set(x: number, y: number, z: number, constant: number): this {
    this.normal.set(x, y, z);
    this.constant = constant;

    return this;
  }

  public setFromNormalAndPoint(normal: Vector3Like, point: Vector3Like): this {
    this.normal.copy(normal).normalize();

    if (this.normal.lengthSquared === 0) {
      throw new RangeError('A plane requires a nonzero normal.');
    }

    this.constant = -this.normal.dot(point);

    return this;
  }

  public copy(value: Plane3): this {
    return this.set(value.normal.x, value.normal.y, value.normal.z, value.constant);
  }

  public normalize(): this {
    const n = this.normal;
    const maximum = Math.max(Math.abs(n.x), Math.abs(n.y), Math.abs(n.z));

    if (!(maximum > 0) || !Number.isFinite(maximum)) {
      throw new RangeError('A plane requires a finite nonzero normal.');
    }

    const x = n.x / maximum;
    const y = n.y / maximum;
    const z = n.z / maximum;
    const length = Math.hypot(x, y, z);
    const constant = this.constant / maximum / length;

    if (!Number.isFinite(constant)) {
      throw new RangeError('Plane normalization exceeds the finite numerical range.');
    }

    return this.set(x / length, y / length, z / length, constant);
  }

  /** Signed Euclidean distance when the normal is normalized. */
  public distanceToPoint(point: Vector3Like): number {
    return this.normal.dot(point) + this.constant;
  }
}
