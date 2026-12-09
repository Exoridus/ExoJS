import type { Cloneable } from '#core/types';

import { degreesToRadians } from './utils';

let temp: Matrix | null = null;

/**
 * Mutable 3×3 row-major affine transformation matrix used throughout the
 * rendering and physics pipeline.
 *
 * Layout (row, column):
 * ```
 * | a  b  x |
 * | c  d  y |
 * | e  f  z |
 * ```
 * `a`/`d` are the X/Y scale + rotation cosines, `b`/`c` are the shear/rotation
 * sines, `x`/`y` are the translation components, and `e`/`f`/`z` are the
 * homogeneous row (typically `0, 0, 1`).
 *
 * All mutating methods return `this` for chaining. `Matrix.temp` is a shared
 * scratch instance. `Matrix.identity` is a read-only identity constant.
 */
export class Matrix implements Cloneable<Matrix> {
  // Keep fields numeric from their first write so fractional transforms can use unboxed storage.
  public a = 1;
  public b = 0;
  public x = 0;
  public c = 0;
  public d = 1;
  public y = 0;
  public e = 0;
  public f = 0;
  public z = 1;

  private _array: Float32Array | null = null;

  public constructor(a = 1, b = 0, x = 0, c = 0, d = 1, y = 0, e = 0, f = 0, z = 1) {
    this.a = a;
    this.b = b;
    this.x = x;

    this.c = c;
    this.d = d;
    this.y = y;

    this.e = e;
    this.f = f;
    this.z = z;
  }

  public set(a = this.a, b = this.b, x = this.x, c = this.c, d = this.d, y = this.y, e = this.e, f = this.f, z = this.z): this {
    this.a = a;
    this.b = b;
    this.x = x;
    this.c = c;
    this.d = d;
    this.y = y;
    this.e = e;
    this.f = f;
    this.z = z;

    return this;
  }

  public copy(matrix: Matrix): this {
    this.a = matrix.a;
    this.b = matrix.b;
    this.x = matrix.x;
    this.c = matrix.c;
    this.d = matrix.d;
    this.y = matrix.y;
    this.e = matrix.e;
    this.f = matrix.f;
    this.z = matrix.z;

    return this;
  }

  public clone(): this {
    return new Matrix(this.a, this.b, this.x, this.c, this.d, this.y, this.e, this.f, this.z) as this;
  }

  public equals({ a, b, x, c, d, y, e, f, z }: Partial<Matrix> = {}): boolean {
    return (
      (a === undefined || this.a === a) &&
      (b === undefined || this.b === b) &&
      (x === undefined || this.x === x) &&
      (c === undefined || this.c === c) &&
      (d === undefined || this.d === d) &&
      (y === undefined || this.y === y) &&
      (e === undefined || this.e === e) &&
      (f === undefined || this.f === f) &&
      (z === undefined || this.z === z)
    );
  }

  /**
   * Pre-multiply this matrix by `matrix` (i.e. `this = matrix × this`).
   * With column-vector coordinates, applies `matrix` after this transform.
   * Mutates in place and returns `this` for chaining.
   */
  public combine(matrix: Matrix): this {
    return this.set(
      this.a * matrix.a + this.c * matrix.b + this.e * matrix.x,
      this.b * matrix.a + this.d * matrix.b + this.f * matrix.x,
      this.x * matrix.a + this.y * matrix.b + this.z * matrix.x,

      this.a * matrix.c + this.c * matrix.d + this.e * matrix.y,
      this.b * matrix.c + this.d * matrix.d + this.f * matrix.y,
      this.x * matrix.c + this.y * matrix.d + this.z * matrix.y,

      this.a * matrix.e + this.c * matrix.f + this.e * matrix.z,
      this.b * matrix.e + this.d * matrix.f + this.f * matrix.z,
      this.x * matrix.e + this.y * matrix.f + this.z * matrix.z,
    );
  }

  /**
   * Compute the inverse of this matrix and write it into `result`. Defaults
   * to `this` (in-place inversion). When the matrix is singular (determinant
   * = 0) `result` is set to the identity. Returns `result`.
   */
  public getInverse(result: Matrix = this): Matrix {
    const determinant =
      this.a * (this.z * this.d - this.y * this.f) -
      this.b * (this.z * this.c - this.y * this.e) +
      this.x * (this.f * this.c - this.d * this.e);

    if (determinant === 0) {
      return result.copy(Matrix.identity);
    }

    // Inverse of the row-major affine `[[a,b,x],[c,d,y],[e,f,z]]` - the same
    // convention `transform()`/`combine()` use - so it is the EXACT inverse of
    // the forward map (translation stays in x/y, not e/f). The previous form
    // inverted the transpose, which dropped the translation into e/f and forced
    // hand-rolled inverses in SceneNode.contains / View.screenToWorld.
    return result.set(
      (this.d * this.z - this.y * this.f) / determinant,
      (this.x * this.f - this.b * this.z) / determinant,
      (this.b * this.y - this.x * this.d) / determinant,

      (this.y * this.e - this.c * this.z) / determinant,
      (this.a * this.z - this.x * this.e) / determinant,
      (this.x * this.c - this.a * this.y) / determinant,

      (this.c * this.f - this.d * this.e) / determinant,
      (this.b * this.e - this.a * this.f) / determinant,
      (this.a * this.d - this.b * this.c) / determinant,
    );
  }

  /**
   * Apply a translation of `(x, y)` to this matrix. Mutates in place and
   * returns `this` for chaining.
   */
  public translate(x: number, y: number = x): this {
    // Expanded from `combine(translationMatrix)` with the zero terms dropped.
    // Routing this through `Matrix.temp` made the shared scratch self-aliasing:
    // `Matrix.temp.translate(...)` overwrote the receiver with the translation
    // matrix and then combined that with itself, and any caller parking a value
    // in the scratch had it clobbered by an unrelated transform.
    return this.set(
      this.a + this.e * x,
      this.b + this.f * x,
      this.x + this.z * x,

      this.c + this.e * y,
      this.d + this.f * y,
      this.y + this.z * y,
    );
  }

  /**
   * Apply a rotation of `angle` **degrees** around `(centerX, centerY)` to
   * this matrix. Mutates in place and returns `this` for chaining.
   */
  public rotate(angle: number, centerX = 0, centerY: number = centerX): this {
    const radian = degreesToRadians(angle);
    const cos = Math.cos(radian);
    const sin = Math.sin(radian);
    const offsetX = centerX * (1 - cos) + centerY * sin;
    const offsetY = centerY * (1 - cos) - centerX * sin;

    // Expanded from `combine(rotationMatrix)` - see the note on {@link translate}.
    return this.set(
      this.a * cos - this.c * sin + this.e * offsetX,
      this.b * cos - this.d * sin + this.f * offsetX,
      this.x * cos - this.y * sin + this.z * offsetX,

      this.a * sin + this.c * cos + this.e * offsetY,
      this.b * sin + this.d * cos + this.f * offsetY,
      this.x * sin + this.y * cos + this.z * offsetY,
    );
  }

  /**
   * Apply a scale of `(scaleX, scaleY)` around `(centerX, centerY)` to this
   * matrix. Mutates in place and returns `this` for chaining.
   */
  public scale(scaleX: number, scaleY: number = scaleX, centerX = 0, centerY: number = centerX): this {
    const offsetX = centerX * (1 - scaleX);
    const offsetY = centerY * (1 - scaleY);

    // Expanded from `combine(scaleMatrix)` - see the note on {@link translate}.
    return this.set(
      this.a * scaleX + this.e * offsetX,
      this.b * scaleX + this.f * offsetX,
      this.x * scaleX + this.z * offsetX,

      this.c * scaleY + this.e * offsetY,
      this.d * scaleY + this.f * offsetY,
      this.y * scaleY + this.z * offsetY,
    );
  }

  /**
   * Serialise this matrix into a `Float32Array` suitable for a WebGL uniform.
   * The internal `Float32Array` is lazily allocated and reused across calls.
   *
   * When `transpose` is `false` (default) the array is in column-major order
   * (as OpenGL expects). When `true` it is row-major.
   */
  public toArray(transpose = false): Float32Array {
    const array = (this._array ||= new Float32Array(9));

    if (transpose) {
      array[0] = this.a;
      array[1] = this.b;
      array[2] = this.x;
      array[3] = this.c;
      array[4] = this.d;
      array[5] = this.y;
      array[6] = this.e;
      array[7] = this.f;
      array[8] = this.z;
    } else {
      array[0] = this.a;
      array[1] = this.c;
      array[2] = this.e;
      array[3] = this.b;
      array[4] = this.d;
      array[5] = this.f;
      array[6] = this.x;
      array[7] = this.y;
      array[8] = this.z;
    }

    return array;
  }

  public destroy(): void {
    if (this._array) {
      this._array = null;
    }
  }

  public static readonly identity = new Matrix(1, 0, 0, 0, 1, 0, 0, 0, 1);

  public static get temp(): Matrix {
    if (temp === null) {
      temp = new Matrix();
    }

    return temp;
  }
}
