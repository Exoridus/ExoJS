import type { Box3 } from '@codexo/exojs/math';

export const floatMinimumNormal = 2 ** -126;
export const floatMaximum = 3.4028234663852886e38;
/** Unit roundoff bound for 64 single-precision operations. */
const transformRoundoff = (64 * 2 ** -24) / (1 - 64 * 2 ** -24);

export const storageError = (value: number): number => {
  const magnitude = Math.abs(value);

  return magnitude < floatMinimumNormal ? magnitude : Math.abs(value - Math.fround(value));
};

/** Write a * b for the matrix at the given offset, in the summation order of Matrix4. Returns false when it is not finite. */
export const multiplyAt = (out: Float32Array | Float64Array, a: Float64Array, matrices: Float64Array, offset: number): boolean => {
  // Stays zero for finite values and becomes NaN otherwise.
  let probe = 0;

  for (let column = 0; column < 16; column += 4) {
    const x = matrices[offset + column]!;
    const y = matrices[offset + column + 1]!;
    const z = matrices[offset + column + 2]!;
    const w = matrices[offset + column + 3]!;

    for (let row = 0; row < 4; row++) {
      const index = offset + column + row;
      out[index] = a[row]! * x + a[row + 4]! * y + a[row + 8]! * z + a[row + 12]! * w;
      probe += out[index] * 0;
    }
  }

  return probe === 0;
};

/**
 * Grow [min, max] by a box under the matrix at the given offset, and return the error budget of the same transform in
 * GPU arithmetic.
 */
export const growTransformed = (out: Float64Array, box: Float64Array, matrices: Float64Array, offset: number): number => {
  if (matrices[offset + 3] !== 0 || matrices[offset + 7] !== 0 || matrices[offset + 11] !== 0 || matrices[offset + 15] !== 1) {
    throw new RangeError('Deformed bounds require affine matrices.');
  }

  let margin = 0;

  for (let axis = 0; axis < 3; axis++) {
    const translation = matrices[offset + axis + 12]!;
    let low = 0;
    let high = 0;
    let magnitude = 0;
    let quantization = 0;
    let extent = 1;

    for (let column = 0; column < 3; column++) {
      const factor = matrices[offset + axis + column * 4]!;
      const first = factor * box[column]!;
      const second = factor * box[column + 3]!;
      const reach = Math.max(Math.abs(box[column]!), Math.abs(box[column + 3]!));
      low += Math.min(first, second);
      high += Math.max(first, second);
      magnitude += Math.abs(factor) * reach;
      quantization += storageError(factor) * reach;
      extent += reach;
    }

    magnitude += Math.abs(translation);
    quantization += storageError(translation);

    if (!(quantization < Infinity) || !(magnitude <= floatMaximum)) {
      throw new RangeError('Deformed positions can overflow finite GPU arithmetic.');
    }

    out[axis] = Math.min(out[axis]!, low + translation);
    out[axis + 3] = Math.max(out[axis + 3]!, high + translation);
    // Absolute intermediate terms retain the error budget even when large terms cancel.
    // 64 operations cover palette storage, eight-influence matrix blending/normalization and the affine product.
    margin = Math.max(margin, quantization + transformRoundoff * magnitude + 16 * floatMinimumNormal * extent);
  }

  return margin;
};

/** Write [min, max] with a margin on every side. Empty bounds stay empty. */
export const writeBounds = ({ min, max }: Box3, bounds: Float64Array, margin: number): void => {
  min.set(bounds[0]! - margin, bounds[1]! - margin, bounds[2]! - margin);
  max.set(bounds[3]! + margin, bounds[4]! + margin, bounds[5]! + margin);
};

/** Sign of the linear determinant at the given offset, zero when it is degenerate. */
export const matrixHandedness = (values: Float64Array, offset: number): -1 | 0 | 1 => {
  const maximum = Math.max(
    Math.abs(values[offset]!),
    Math.abs(values[offset + 1]!),
    Math.abs(values[offset + 2]!),
    Math.abs(values[offset + 4]!),
    Math.abs(values[offset + 5]!),
    Math.abs(values[offset + 6]!),
    Math.abs(values[offset + 8]!),
    Math.abs(values[offset + 9]!),
    Math.abs(values[offset + 10]!),
  );

  if (maximum === 0) {
    return 0;
  }

  const a = values[offset]! / maximum;
  const b = values[offset + 1]! / maximum;
  const c = values[offset + 2]! / maximum;
  const d = values[offset + 4]! / maximum;
  const e = values[offset + 5]! / maximum;
  const f = values[offset + 6]! / maximum;
  const g = values[offset + 8]! / maximum;
  const h = values[offset + 9]! / maximum;
  const i = values[offset + 10]! / maximum;
  const determinant = a * (e * i - f * h) - d * (b * i - c * h) + g * (b * f - c * e);

  if (determinant < 0) {
    return -1;
  }

  return determinant > 0 ? 1 : 0;
};

export const sameElements = (first: Float64Array, second: Float64Array): boolean => {
  for (let index = 0; index < 16; index++) {
    if (first[index] !== second[index]) {
      return false;
    }
  }

  return true;
};
