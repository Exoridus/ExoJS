import type { Box3 } from '#math/Box3';
import type { Ray3 } from '#math/Ray3';
import type { Sphere3 } from '#math/Sphere3';
import type { Vector3 } from '#math/Vector3';

import type { Geometry3D } from '#rendering/3d/Geometry3D';
import { composableParentLengthSquared } from '#rendering/3d/instanceValidation';

/** Parent distance, in smallest scaled geometry radii, up to which single-precision composition stays below a thousandth of a radius. */
const maximumPopulationOffset = 4096;

/** Determinant of the linear part of a column record with a stride of four. */
export const linearDeterminant = (d: ArrayLike<number>, o = 0): number =>
  d[o]! * (d[o + 5]! * d[o + 10]! - d[o + 6]! * d[o + 9]!) -
  d[o + 4]! * (d[o + 1]! * d[o + 10]! - d[o + 2]! * d[o + 9]!) +
  d[o + 8]! * (d[o + 1]! * d[o + 6]! - d[o + 2]! * d[o + 5]!);

/**
 * Pack a parent matrix for composition on the GPU: linear columns with the translation in w. Returns the determinant
 * relative to that of a uniform scale with the same column lengths: 1 for uniform scaling, less when axes differ or
 * shear, and at most 0 when rejected. Reflections would change instance winding, and opposing large local and parent
 * translations must cancel in double precision.
 */
export const packPopulation = (out: Float32Array, world: Float64Array, radius: number): number => {
  let lengthSquared = 0;
  let scaleSquared = Infinity;

  for (let column = 0; column < 3; column++) {
    const offset = column * 4;
    const x = (out[offset] = world[offset]!);
    const y = (out[offset + 1] = world[offset + 1]!);
    const z = (out[offset + 2] = world[offset + 2]!);
    const columnSquared = x * x + y * y + z * z;
    out[offset + 3] = world[12 + column]!;
    scaleSquared = Math.min(scaleSquared, columnSquared);
    lengthSquared += columnSquared;
  }

  const reach = maximumPopulationOffset * radius;
  const distanceSquared = world[12]! ** 2 + world[13]! ** 2 + world[14]! ** 2;

  // Written so that NaN is rejected.
  if (!(distanceSquared <= reach * reach * scaleSquared && lengthSquared + distanceSquared <= composableParentLengthSquared)) {
    return 0;
  }

  return linearDeterminant(world) / (lengthSquared / 3) ** 1.5;
};

/** Read one GPU record back into column-major matrix elements. */
export const unpackRecord = (out: Float64Array, data: Float32Array, offset: number): void => {
  for (let column = 0; column < 3; column++) {
    for (let row = 0; row < 3; row++) {
      out[column * 4 + row] = data[offset + column * 4 + row]!;
    }

    out[column * 4 + 3] = 0;
    out[12 + column] = data[offset + column * 4 + 3]!;
  }

  out[15] = 1;
};

/** Express packed frustum planes in the parent's space, so local bounding spheres can be tested directly. */
export const localizePlanes = (planes: Float64Array, world: Float64Array): void => {
  for (let offset = 0; offset < planes.length; offset += 4) {
    const nx = planes[offset]!;
    const ny = planes[offset + 1]!;
    const nz = planes[offset + 2]!;
    const x = world[0]! * nx + world[1]! * ny + world[2]! * nz;
    const y = world[4]! * nx + world[5]! * ny + world[6]! * nz;
    const z = world[8]! * nx + world[9]! * ny + world[10]! * nz;
    // An infinite projection has a zero far-plane normal.
    const scale = 1 / (Math.hypot(x, y, z) || 1);
    planes[offset] = x * scale;
    planes[offset + 1] = y * scale;
    planes[offset + 2] = z * scale;
    planes[offset + 3] = (world[12]! * nx + world[13]! * ny + world[14]! * nz + planes[offset + 3]!) * scale;
  }
};

/** World center of a local record, and the squared Frobenius norm of its composed linear part: a bound on its squared scale. */
export const composeRecord = (center: Vector3, world: Float64Array, data: Float32Array, offset: number): number => {
  let lengthSquared = 0;

  for (let column = offset; column < offset + 12; column += 4) {
    const x = data[column]!;
    const y = data[column + 1]!;
    const z = data[column + 2]!;
    const wx = world[0]! * x + world[4]! * y + world[8]! * z;
    const wy = world[1]! * x + world[5]! * y + world[9]! * z;
    const wz = world[2]! * x + world[6]! * y + world[10]! * z;
    lengthSquared += wx * wx + wy * wy + wz * wz;
  }

  const x = data[offset + 3]!;
  const y = data[offset + 7]!;
  const z = data[offset + 11]!;
  center.set(
    world[0]! * x + world[4]! * y + world[8]! * z + world[12]!,
    world[1]! * x + world[5]! * y + world[9]! * z + world[13]!,
    world[2]! * x + world[6]! * y + world[10]! * z + world[14]!,
  );

  return lengthSquared;
};

/** Float32 products cannot overflow or underflow a double. Round the Frobenius bound outward to cover summation, square-root and radius rounding. */
export const boundingRadius = (geometry: Geometry3D, lengthSquared: number): number =>
  geometry.boundingRadius * Math.sqrt(lengthSquared) * (1 + 4 * Number.EPSILON);

/** Grow bounds to contain a sphere. */
export const expandBySphere = ({ min, max }: Box3, { center, radius }: Sphere3): void => {
  min.set(Math.min(min.x, center.x - radius), Math.min(min.y, center.y - radius), Math.min(min.z, center.z - radius));
  max.set(Math.max(max.x, center.x + radius), Math.max(max.y, center.y + radius), Math.max(max.z, center.z + radius));
};

/** Store the affine rows of a column-major matrix as twelve packed floats. */
export const packLocal = (local: Float32Array, elements: ArrayLike<number>, offset: number): void => {
  local[offset] = elements[0]!;
  local[offset + 1] = elements[1]!;
  local[offset + 2] = elements[2]!;
  local[offset + 3] = elements[4]!;
  local[offset + 4] = elements[5]!;
  local[offset + 5] = elements[6]!;
  local[offset + 6] = elements[8]!;
  local[offset + 7] = elements[9]!;
  local[offset + 8] = elements[10]!;
  local[offset + 9] = elements[12]!;
  local[offset + 10] = elements[13]!;
  local[offset + 11] = elements[14]!;
};

/**
 * Matrix4.multiplyMatrices with the same summation order, for an affine second operand of twelve elements.
 * Returns false when the product may not be finite.
 */
export const composeAffine = (out: Float64Array, a: Float64Array, b: Float64Array, offset: number): boolean => {
  let sum = 0;
  const a0 = a[0]!;
  const a1 = a[1]!;
  const a2 = a[2]!;
  const a4 = a[4]!;
  const a5 = a[5]!;
  const a6 = a[6]!;
  const a8 = a[8]!;
  const a9 = a[9]!;
  const a10 = a[10]!;

  for (let column = 0; column < 4; column++) {
    const x = b[offset + column * 3]!;
    const y = b[offset + column * 3 + 1]!;
    const z = b[offset + column * 3 + 2]!;
    const output = column * 4;
    out[output] = a0 * x + a4 * y + a8 * z;
    out[output + 1] = a1 * x + a5 * y + a9 * z;
    out[output + 2] = a2 * x + a6 * y + a10 * z;
    out[output + 3] = 0;
    sum += out[output] + out[output + 1]! + out[output + 2]!;
  }

  out[12]! += a[12]!;
  out[13]! += a[13]!;
  out[14]! += a[14]!;
  out[15] = 1;

  return Number.isFinite(sum + out[12]! + out[13]! + out[14]!);
};

/** Append the twelve affine elements of a matrix by column. */
export const pushAffine = (out: number[], elements: Float64Array): void => {
  for (let column = 0; column < 16; column += 4) {
    out.push(elements[column]!, elements[column + 1]!, elements[column + 2]!);
  }
};

/**
 * First slot from the given one that a ray might hit, or count. Rejects only certain misses; the caller repeats the
 * exact sphere test. Spheres hold center and radius per slot, relative to world unless that is null.
 */
export const nextRayCandidate = (
  { origin, direction }: Ray3,
  spheres: Float64Array,
  active: Uint8Array,
  world: Float64Array | null,
  slot: number,
  count: number,
): number => {
  const { x: ox, y: oy, z: oz } = origin;
  // Callers may assign a direction of any length. Scaling first, as Vector3.normalize() does, neither overflows nor
  // loses subnormal components. A direction that is zero or not finite yields NaN and keeps every slot.
  const largest = Math.max(Math.abs(direction.x), Math.abs(direction.y), Math.abs(direction.z));
  const sx = direction.x / largest;
  const sy = direction.y / largest;
  const sz = direction.z / largest;
  const length = Math.hypot(sx, sy, sz);
  const dx = sx / length;
  const dy = sy / length;
  const dz = sz / length;
  // The Frobenius norm bounds how far a parent can stretch a sphere.
  const scale =
    world === null ? 1 : Math.hypot(world[0]!, world[1]!, world[2]!, world[4]!, world[5]!, world[6]!, world[8]!, world[9]!, world[10]!);

  for (; slot < count; slot++) {
    if (active[slot] !== 1) {
      continue;
    }

    const offset = slot * 4;
    let x = spheres[offset]!;
    let y = spheres[offset + 1]!;
    let z = spheres[offset + 2]!;
    const radius = spheres[offset + 3]! * scale;

    if (world !== null) {
      const wx = world[0]! * x + world[4]! * y + world[8]! * z + world[12]!;
      const wy = world[1]! * x + world[5]! * y + world[9]! * z + world[13]!;
      z = world[2]! * x + world[6]! * y + world[10]! * z + world[14]!;
      x = wx;
      y = wy;
    }

    x -= ox;
    y -= oy;
    z -= oz;
    const forward = x * dx + y * dy + z * dz;
    const distanceSquared = x * x + y * y + z * z;
    // The slack exceeds the cancellation error of the subtraction below. Comparisons with NaN keep the slot.
    const reach = radius * radius + distanceSquared * 1e-12;

    if (!((forward < 0 ? distanceSquared : distanceSquared - forward * forward) > reach)) {
      return slot;
    }
  }

  return count;
};
