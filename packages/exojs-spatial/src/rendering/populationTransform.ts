import type { Geometry3D } from '#Geometry3D';
import { storableLengthSquared } from '#instanceValidation';
import type { Box3 } from '#math/Box3';
import type { Frustum } from '#math/Frustum';

/** Parent distance, in smallest scaled geometry radii, up to which single-precision composition stays below a thousandth of a radius. */
const maximumPopulationOffset = 4096;

/** Determinant of the linear part of a column record with a stride of four. */
export const linearDeterminant = (d: ArrayLike<number>, o = 0): number =>
  d[o]! * (d[o + 5]! * d[o + 10]! - d[o + 6]! * d[o + 9]!) -
  d[o + 4]! * (d[o + 1]! * d[o + 10]! - d[o + 2]! * d[o + 9]!) +
  d[o + 8]! * (d[o + 1]! * d[o + 6]! - d[o + 2]! * d[o + 5]!);

/**
 * Pack a parent matrix for composition on the GPU: linear columns with the translation in w. Rejects reflections, which
 * would change instance winding, and distant parents: opposing large local and parent translations must cancel in
 * double precision.
 */
export const packPopulation = (out: Float32Array, world: Float64Array, radius: number): boolean => {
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

  return (
    lengthSquared <= storableLengthSquared &&
    world[12]! ** 2 + world[13]! ** 2 + world[14]! ** 2 <= reach * reach * scaleSquared &&
    linearDeterminant(out) > 0
  );
};

/** Flatten the six planes for tests without per-instance object traffic. */
export const packPlanes = (out: Float64Array, { planes }: Frustum): void => {
  for (let index = 0; index < 6; index++) {
    const { normal, constant } = planes[index]!;
    out[index * 4] = normal.x;
    out[index * 4 + 1] = normal.y;
    out[index * 4 + 2] = normal.z;
    out[index * 4 + 3] = constant;
  }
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

/** Squared Frobenius norm of a matrix's linear part: a conservative bound on its squared scale. */
export const linearLengthSquared = ({ elements: e }: { readonly elements: Float64Array }): number => {
  let sum = 0;

  for (let index = 0; index < 12; index++) {
    sum += e[index]! * e[index]!;
  }

  return sum;
};

/** Float32 products cannot overflow or underflow a double. Round the Frobenius bound outward to cover summation, square-root and radius rounding. */
export const boundingRadius = (geometry: Geometry3D, lengthSquared: number): number =>
  geometry.boundingRadius * Math.sqrt(lengthSquared) * (1 + 4 * Number.EPSILON);

/** Grow bounds by one packed center and radius. */
export const expandBySphere = ({ min, max }: Box3, centers: Float64Array, offset: number): void => {
  const x = centers[offset]!;
  const y = centers[offset + 1]!;
  const z = centers[offset + 2]!;
  const radius = centers[offset + 3]!;
  min.set(Math.min(min.x, x - radius), Math.min(min.y, y - radius), Math.min(min.z, z - radius));
  max.set(Math.max(max.x, x + radius), Math.max(max.y, y + radius), Math.max(max.z, z + radius));
};
