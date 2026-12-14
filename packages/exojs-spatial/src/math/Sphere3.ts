import type { Matrix4 } from './Matrix4';
import { Vector3, type Vector3Like } from './Vector3';

const centerScratch = new Vector3();

/** Bounding sphere. A negative radius represents the empty set. */
export class Sphere3 {
  public readonly center = new Vector3();
  public radius: number;

  public constructor(center?: Vector3Like, radius = -1) {
    if (center !== undefined) {
      this.center.copy(center);
    }

    this.radius = radius;
  }

  public get empty(): boolean {
    return this.radius < 0;
  }

  public set(center: Vector3Like, radius: number): this {
    this.center.copy(center);
    this.radius = radius;

    return this;
  }

  public copy(value: Sphere3): this {
    return this.set(value.center, value.radius);
  }

  public clone(): Sphere3 {
    return new Sphere3(this.center, this.radius);
  }

  public containsPoint(point: Vector3Like): boolean {
    return !this.empty && this.center.distanceTo(point) <= this.radius;
  }

  public intersectsSphere(value: Sphere3): boolean {
    return !this.empty && !value.empty && this.center.distanceTo(value.center) <= this.radius + value.radius;
  }

  /** Enclose an affine image, using a conservative spectral-norm bound when the matrix contains shear. */
  public applyMatrix4(matrix: Matrix4): this {
    if (this.empty) {
      return this;
    }

    const m = matrix.elements;

    if (m[3] !== 0 || m[7] !== 0 || m[11] !== 0 || m[15] !== 1) {
      throw new RangeError('Sphere3.applyMatrix4() requires an affine matrix.');
    }

    let maximum = 0;

    for (let column = 0; column < 3; column++) {
      for (let row = 0; row < 3; row++) {
        maximum = Math.max(maximum, Math.abs(m[column * 4 + row]!));
      }
    }

    let bound = 0;

    if (maximum > 0) {
      for (let column = 0; column < 3; column++) {
        let sum = 0;

        for (let other = 0; other < 3; other++) {
          let dot = 0;

          for (let row = 0; row < 3; row++) {
            dot += (m[column * 4 + row]! / maximum) * (m[other * 4 + row]! / maximum);
          }

          sum += Math.abs(dot);
        }

        bound = Math.max(bound, sum);
      }
    }

    const radius = this.radius * maximum * Math.sqrt(bound);

    if (!Number.isFinite(radius)) {
      throw new RangeError('Transformed sphere exceeds the finite numerical range.');
    }

    matrix.transformPoint(this.center, centerScratch);
    this.center.copy(centerScratch);
    this.radius = radius;

    return this;
  }
}
