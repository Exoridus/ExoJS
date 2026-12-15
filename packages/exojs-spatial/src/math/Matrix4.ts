import type { QuaternionLike } from './Quaternion';
import { Vector3, type Vector3Like } from './Vector3';

/** Clip-space depth convention of the rendering backend. */
export type ClipDepthMode = 'webgl2' | 'webgpu';

const product = new Float64Array(16);
const inverseRows = new Float64Array(32);
const right = new Vector3();
const up = new Vector3();
const back = new Vector3();

const finiteMatrix = (values: ArrayLike<number>): void => {
  for (let index = 0; index < 16; index++) {
    if (!Number.isFinite(values[index])) {
      throw new RangeError('Matrix4 exceeds the supported finite numerical range.');
    }
  }
};

/** Column-major double-precision homogeneous matrix, multiplying column vectors. */
export class Matrix4 {
  /** Owned storage. Treat cached node/camera matrices as read-only; use copy for edits. */
  public readonly elements = new Float64Array(16);

  public constructor() {
    this.identity();
  }

  public identity(): this {
    this.elements.fill(0);
    this.elements[0] = 1;
    this.elements[5] = 1;
    this.elements[10] = 1;
    this.elements[15] = 1;

    return this;
  }

  public copy(value: Matrix4): this {
    this.elements.set(value.elements);

    return this;
  }

  public clone(): Matrix4 {
    return new Matrix4().copy(this);
  }

  public fromArray(values: ArrayLike<number>, offset = 0): this {
    if (!Number.isInteger(offset) || offset < 0 || values.length < offset + 16) {
      throw new RangeError('Matrix4 requires sixteen elements at the requested offset.');
    }

    for (let index = 0; index < 16; index++) {
      product[index] = values[offset + index]!;
    }

    finiteMatrix(product);
    this.elements.set(product);

    return this;
  }

  public toArray(out: Record<number, number>, offset = 0): void {
    for (let index = 0; index < 16; index++) {
      out[offset + index] = this.elements[index]!;
    }
  }

  public multiply(value: Matrix4): this {
    return this.multiplyMatrices(this, value);
  }

  public premultiply(value: Matrix4): this {
    return this.multiplyMatrices(value, this);
  }

  /** Alias-safe product. The receiver is unchanged if the product is non-finite. */
  public multiplyMatrices(first: Matrix4, second: Matrix4): this {
    const a = first.elements;
    const b = second.elements;

    for (let column = 0; column < 4; column++) {
      const offset = column * 4;

      for (let row = 0; row < 4; row++) {
        product[offset + row] =
          a[row]! * b[offset]! + a[row + 4]! * b[offset + 1]! + a[row + 8]! * b[offset + 2]! + a[row + 12]! * b[offset + 3]!;
      }
    }

    finiteMatrix(product);
    this.elements.set(product);

    return this;
  }

  /** Compose translation * rotation * scale * translation(-origin). */
  public compose(position: Vector3Like, rotation: QuaternionLike, scale: Vector3Like, origin?: Vector3Like): this {
    const maximum = Math.max(Math.abs(rotation.x), Math.abs(rotation.y), Math.abs(rotation.z), Math.abs(rotation.w));

    if (!(maximum > 0) || !Number.isFinite(maximum)) {
      throw new RangeError('Matrix4.compose() requires a finite nonzero quaternion.');
    }

    const qx = rotation.x / maximum;
    const qy = rotation.y / maximum;
    const qz = rotation.z / maximum;
    const qw = rotation.w / maximum;
    // Maximum scaling bounds the squared norm to [1, 4], including subnormals.
    const norm = Math.sqrt(qx * qx + qy * qy + qz * qz + qw * qw);
    const x = qx / norm;
    const y = qy / norm;
    const z = qz / norm;
    const w = qw / norm;
    const xx = x * x;
    const yy = y * y;
    const zz = z * z;
    const xy = x * y;
    const xz = x * z;
    const yz = y * z;
    const wx = w * x;
    const wy = w * y;
    const wz = w * z;

    product[0] = (1 - 2 * (yy + zz)) * scale.x;
    product[1] = 2 * (xy + wz) * scale.x;
    product[2] = 2 * (xz - wy) * scale.x;
    product[3] = 0;
    product[4] = 2 * (xy - wz) * scale.y;
    product[5] = (1 - 2 * (xx + zz)) * scale.y;
    product[6] = 2 * (yz + wx) * scale.y;
    product[7] = 0;
    product[8] = 2 * (xz + wy) * scale.z;
    product[9] = 2 * (yz - wx) * scale.z;
    product[10] = (1 - 2 * (xx + yy)) * scale.z;
    product[11] = 0;
    product[12] = position.x;
    product[13] = position.y;
    product[14] = position.z;
    product[15] = 1;

    if (origin !== undefined) {
      product[12] -= product[0] * origin.x + product[4] * origin.y + product[8] * origin.z;
      product[13] -= product[1] * origin.x + product[5] * origin.y + product[9] * origin.z;
      product[14] -= product[2] * origin.x + product[6] * origin.y + product[10] * origin.z;
    }

    finiteMatrix(product);
    this.elements.set(product);

    return this;
  }

  /**
   * Invert with scaled partial pivoting, preserving the receiver on failure.
   * Singular matrices and unrepresentable finite inverses raise RangeError.
   */
  public invert(): this {
    const m = this.elements;
    finiteMatrix(m);

    for (let row = 0; row < 4; row++) {
      for (let column = 0; column < 4; column++) {
        inverseRows[row * 8 + column] = m[column * 4 + row]!;
        inverseRows[row * 8 + column + 4] = row === column ? 1 : 0;
      }
    }

    for (let column = 0; column < 4; column++) {
      let pivotRow = column;
      let best = -1;

      for (let row = column; row < 4; row++) {
        let rowScale = 0;

        for (let index = column; index < 4; index++) {
          rowScale = Math.max(rowScale, Math.abs(inverseRows[row * 8 + index]!));
        }

        const score = rowScale === 0 ? 0 : Math.abs(inverseRows[row * 8 + column]!) / rowScale;

        if (score > best) {
          best = score;
          pivotRow = row;
        }
      }

      if (inverseRows[pivotRow * 8 + column] === 0) {
        throw new RangeError('Matrix4 is singular.');
      }

      if (pivotRow !== column) {
        for (let index = 0; index < 8; index++) {
          const value = inverseRows[column * 8 + index]!;
          inverseRows[column * 8 + index] = inverseRows[pivotRow * 8 + index]!;
          inverseRows[pivotRow * 8 + index] = value;
        }
      }

      const pivot = inverseRows[column * 8 + column]!;

      for (let index = 0; index < 8; index++) {
        inverseRows[column * 8 + index] = inverseRows[column * 8 + index]! / pivot;
      }

      for (let row = 0; row < 4; row++) {
        if (row === column) {
          continue;
        }

        const factor = inverseRows[row * 8 + column]!;

        if (factor === 0) {
          continue;
        }

        for (let index = 0; index < 8; index++) {
          inverseRows[row * 8 + index] = inverseRows[row * 8 + index]! - factor * inverseRows[column * 8 + index]!;
        }
      }
    }

    for (let column = 0; column < 4; column++) {
      for (let row = 0; row < 4; row++) {
        product[column * 4 + row] = inverseRows[row * 8 + column + 4]!;
      }
    }

    finiteMatrix(product);
    this.elements.set(product);

    return this;
  }

  public transpose(): this {
    const m = this.elements;

    for (let column = 0; column < 4; column++) {
      for (let row = 0; row < column; row++) {
        const value = m[column * 4 + row]!;
        m[column * 4 + row] = m[row * 4 + column]!;
        m[row * 4 + column] = value;
      }
    }

    return this;
  }

  public transformPoint(point: Vector3Like, out: Vector3): Vector3 {
    const m = this.elements;
    const w = m[3]! * point.x + m[7]! * point.y + m[11]! * point.z + m[15]!;
    const x = (m[0]! * point.x + m[4]! * point.y + m[8]! * point.z + m[12]!) / w;
    const y = (m[1]! * point.x + m[5]! * point.y + m[9]! * point.z + m[13]!) / w;
    const z = (m[2]! * point.x + m[6]! * point.y + m[10]! * point.z + m[14]!) / w;

    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      throw new RangeError('The homogeneous point has no finite projection.');
    }

    return out.set(x, y, z);
  }

  /** Apply only the linear part. The direction is not normalized. */
  public transformDirection(direction: Vector3Like, out: Vector3): Vector3 {
    const m = this.elements;

    return out.set(
      m[0]! * direction.x + m[4]! * direction.y + m[8]! * direction.z,
      m[1]! * direction.x + m[5]! * direction.y + m[9]! * direction.z,
      m[2]! * direction.x + m[6]! * direction.y + m[10]! * direction.z,
    );
  }

  public makePerspective(fovY: number, aspect: number, near: number, far: number, depth: ClipDepthMode = 'webgl2'): this {
    if (
      !(fovY > 0 && fovY < Math.PI && aspect > 0 && near > 0 && far > near) ||
      !Number.isFinite(aspect) ||
      !Number.isFinite(near) ||
      (!Number.isFinite(far) && far !== Infinity)
    ) {
      throw new RangeError('Perspective projection requires 0 < fovY < PI, positive aspect and 0 < near < far.');
    }

    const f = 1 / Math.tan(fovY * 0.5);
    const ratio = near / far;
    product.fill(0);
    product[0] = f / aspect;
    product[5] = f;
    product[10] = depth === 'webgpu' ? -1 / (1 - ratio) : -(1 + ratio) / (1 - ratio);
    product[11] = -1;
    product[14] = (-(depth === 'webgpu' ? 1 : 2) * near) / (1 - ratio);
    finiteMatrix(product);
    this.elements.set(product);

    return this;
  }

  public makeOrthographic(
    left: number,
    rightEdge: number,
    bottom: number,
    top: number,
    near: number,
    far: number,
    depth: ClipDepthMode = 'webgl2',
  ): this {
    const width = rightEdge - left;
    const height = top - bottom;
    const range = far - near;

    if (
      !(width > 0 && height > 0 && range > 0 && near >= 0) ||
      !Number.isFinite(width) ||
      !Number.isFinite(height) ||
      !Number.isFinite(range)
    ) {
      throw new RangeError('Orthographic projection requires finite ordered extents and 0 <= near < far.');
    }

    product.fill(0);
    product[0] = 2 / width;
    product[5] = 2 / height;
    product[10] = -(depth === 'webgpu' ? 1 : 2) / range;
    product[12] = -(rightEdge / width + left / width);
    product[13] = -(top / height + bottom / height);
    product[14] = depth === 'webgpu' ? -near / range : -(far / range + near / range);
    product[15] = 1;
    finiteMatrix(product);
    this.elements.set(product);

    return this;
  }

  /** Right-handed view matrix looking along -Z. A collinear up vector gets a deterministic alternate axis. */
  public makeLookAt(eye: Vector3Like, target: Vector3Like, upAxis: Vector3Like): this {
    back.copy(eye).subtract(target).normalize();

    if (back.lengthSquared === 0) {
      throw new RangeError('A look-at target must differ from the eye.');
    }

    up.copy(upAxis).normalize();

    if (up.lengthSquared === 0) {
      throw new RangeError('A look-at up vector must be nonzero.');
    }

    right.crossVectors(up, back);

    if (right.lengthSquared < 1e-24) {
      up.set(Math.abs(back.y) < 0.9 ? 0 : 1, Math.abs(back.y) < 0.9 ? 1 : 0, 0);
      right.crossVectors(up, back);
    }

    right.normalize();
    up.crossVectors(back, right).normalize();
    product[0] = right.x;
    product[1] = up.x;
    product[2] = back.x;
    product[3] = 0;
    product[4] = right.y;
    product[5] = up.y;
    product[6] = back.y;
    product[7] = 0;
    product[8] = right.z;
    product[9] = up.z;
    product[10] = back.z;
    product[11] = 0;
    product[12] = -right.dot(eye);
    product[13] = -up.dot(eye);
    product[14] = -back.dot(eye);
    product[15] = 1;
    finiteMatrix(product);
    this.elements.set(product);

    return this;
  }
}
