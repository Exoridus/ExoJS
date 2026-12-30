import type { Matrix4 } from '@codexo/exojs/math';
import { Random } from '@codexo/exojs/math';

/** Index access after layout validation; absent values use zero for deterministic empty-table behavior. */
export const readSpatialNumber = (values: ArrayLike<number>, index: number): number => values[index] ?? 0;

/** Internal sample preparation shared by immutable spatial shapes and correspondences. */
export const validateSpatialSampleCount = (count: number): void => {
  if (!Number.isSafeInteger(count) || count < 0 || count > 0x0fffffff) {
    throw new RangeError('Spatial sample count must be a nonnegative integer within typed-array limits.');
  }
};

export const validateSpatialCoordinates = (positions: ArrayLike<number>, components = 3): void => {
  if (!Number.isSafeInteger(positions.length) || positions.length % components !== 0) {
    throw new RangeError('Spatial samples require complete coordinate tuples.');
  }

  validateSpatialSampleCount(positions.length / components);

  for (let index = 0; index < positions.length; index++) {
    if (!Number.isFinite(positions[index]) || !Number.isFinite(Math.fround(readSpatialNumber(positions, index)))) {
      throw new RangeError('Spatial sample coordinates must fit finite Float32 values.');
    }
  }
};

export const validateSpatialPackedColor = (color: number): void => {
  if (!Number.isInteger(color) || color < 0 || color > 0xffffffff) {
    throw new RangeError('Spatial sample colors must be packed unsigned RGBA values.');
  }
};

export const createSpatialRandom = (seed = 0): Random => {
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) {
    throw new RangeError('Spatial sampling seeds must be unsigned 32-bit integers.');
  }

  return new Random(seed);
};

export const validateSpatialDimension = (value: number, allowZero = false): void => {
  if (!Number.isFinite(Math.fround(value)) || (allowZero ? value < 0 : value <= 0)) {
    throw new RangeError('Spatial primitive dimensions must be finite and positive.');
  }
};

export const validateSpatialAffineTransform = (transform: Matrix4): void => {
  const matrix = transform.elements;

  for (let index = 0; index < 16; index++) {
    if (!Number.isFinite(matrix[index])) {
      throw new RangeError('Spatial sampling requires a finite affine transform.');
    }
  }

  if (matrix[3] !== 0 || matrix[7] !== 0 || matrix[11] !== 0 || matrix[15] !== 1) {
    throw new RangeError('Spatial sampling does not accept projective transforms.');
  }
};

/** Transform before measuring area; sampling object-space areas biases non-uniformly scaled surfaces. */
export const transformSpatialSamples = (positions: ArrayLike<number>, transform?: Matrix4): Float64Array => {
  validateSpatialCoordinates(positions);

  if (transform === undefined) {
    return Float64Array.from(positions);
  }

  validateSpatialAffineTransform(transform);
  const matrix = transform.elements;
  const transformed = new Float64Array(positions.length);

  for (let offset = 0; offset < positions.length; offset += 3) {
    const x = readSpatialNumber(positions, offset);
    const y = readSpatialNumber(positions, offset + 1);
    const z = readSpatialNumber(positions, offset + 2);
    transformed[offset] =
      readSpatialNumber(matrix, 0) * x +
      readSpatialNumber(matrix, 4) * y +
      readSpatialNumber(matrix, 8) * z +
      readSpatialNumber(matrix, 12);
    transformed[offset + 1] =
      readSpatialNumber(matrix, 1) * x +
      readSpatialNumber(matrix, 5) * y +
      readSpatialNumber(matrix, 9) * z +
      readSpatialNumber(matrix, 13);
    transformed[offset + 2] =
      readSpatialNumber(matrix, 2) * x +
      readSpatialNumber(matrix, 6) * y +
      readSpatialNumber(matrix, 10) * z +
      readSpatialNumber(matrix, 14);
  }

  validateSpatialCoordinates(transformed);

  return transformed;
};

const linearByte = (value: number): number => {
  const clamped = Math.max(0, Math.min(1, value));
  const srgb = clamped <= 0.0031308 ? clamped * 12.92 : 1.055 * clamped ** (1 / 2.4) - 0.055;

  return Math.round(srgb * 255);
};

/** Native vertex colors are linear; compact sample colors use the existing straight-alpha sRGB wire format. */
export const packSpatialLinearColor = (red: number, green: number, blue: number, alpha: number): number =>
  (linearByte(red) | (linearByte(green) << 8) | (linearByte(blue) << 16) | (Math.round(Math.max(0, Math.min(1, alpha)) * 255) << 24)) >>> 0;

export const interpolateSpatialPackedColor = (source: number, target: number, progress: number): number => {
  let color = 0;

  for (let shift = 0; shift < 32; shift += 8) {
    const from = (source >>> shift) & 255;
    const to = (target >>> shift) & 255;
    color |= Math.floor(from + (to - from) * progress + 0.5) << shift;
  }

  return color >>> 0;
};

/** Integer hash shared with the existing particle morph formulas; multiplication wraps at 32 bits. */
export const spatialMorphHash = (input: number): number => {
  let value = input >>> 0;
  value = Math.imul(value ^ (value >>> 16), 0x7feb352d);
  value = Math.imul(value ^ (value >>> 15), 0x846ca68b);

  return (value ^ (value >>> 16)) >>> 0;
};

export const spatialMorphUnitHash = (input: number): number => (spatialMorphHash(input) >>> 8) / 16777215;

/** Ten bits per axis fit a three-dimensional Morton key in one unsigned word. */
export const spatialMortonBits = (value: number): number => {
  let bits = value & 0x3ff;
  bits = (bits | (bits << 16)) & 0x030000ff;
  bits = (bits | (bits << 8)) & 0x0300f00f;
  bits = (bits | (bits << 4)) & 0x030c30c3;
  bits = (bits | (bits << 2)) & 0x09249249;

  return bits;
};

export interface SpatialSampleData {
  readonly positions: Float32Array;
  readonly normals: Float32Array | undefined;
  readonly colors: Uint32Array;
}
export interface SpatialSurfaceSamplingOptions {
  readonly count: number;
  readonly seed?: number;
  readonly color?: number;
  readonly indices?: ArrayLike<number>;
  readonly transform?: Matrix4;
  /** Straight-alpha linear RGBA, four floats per vertex. Values above one saturate in compact colors. */
  readonly vertexColors?: ArrayLike<number>;
  readonly vertexNormals?: ArrayLike<number>;
  /** Optional nonnegative importance multiplier per triangle; zero suppresses that triangle. */
  readonly triangleWeights?: ArrayLike<number>;
}

const validateSurfaceAttributes = (vertices: ArrayLike<number>, options: SpatialSurfaceSamplingOptions, triangles: number): void => {
  const { vertexColors, vertexNormals, triangleWeights } = options;

  if (vertexColors !== undefined) {
    validateSpatialCoordinates(vertexColors, 4);

    if (vertexColors.length / 4 !== vertices.length / 3) {
      throw new RangeError('Surface colors require four linear components per vertex.');
    }
  }

  if (vertexNormals !== undefined) {
    validateSpatialCoordinates(vertexNormals);

    if (vertexNormals.length !== vertices.length) {
      throw new RangeError('Surface normals require three components per vertex.');
    }
  }

  if (triangleWeights !== undefined) {
    if (triangleWeights.length !== triangles) {
      throw new RangeError('Surface importance requires one weight per triangle.');
    }

    for (let index = 0; index < triangleWeights.length; index++) {
      if (!Number.isFinite(triangleWeights[index]) || readSpatialNumber(triangleWeights, index) < 0) {
        throw new RangeError('Surface importance weights must be finite and nonnegative.');
      }
    }
  }
};

interface SurfaceTriangle {
  a: number;
  b: number;
  c: number;
  u: number;
  v: number;
  w: number;
}

const surfaceIndices = (vertices: ArrayLike<number>, input?: ArrayLike<number>): ArrayLike<number> => {
  const count = input?.length ?? vertices.length / 3;

  if (!Number.isSafeInteger(count) || count < 0 || count % 3 !== 0) {
    throw new RangeError('Spatial surfaces require complete triangle index triples.');
  }

  const indices = input ?? Uint32Array.from({ length: count }, (_, index) => index);

  for (let index = 0; index < count; index++) {
    const vertex = readSpatialNumber(indices, index);

    if (!Number.isSafeInteger(vertex) || vertex < 0 || vertex >= vertices.length / 3) {
      throw new RangeError('Spatial surface index exceeds the vertex count.');
    }
  }

  return indices;
};

const surfaceAreaDistribution = (points: Float64Array, indices: ArrayLike<number>, weights?: ArrayLike<number>): Float64Array => {
  const cumulative = new Float64Array(indices.length / 3);
  let total = 0;

  for (let triangle = 0; triangle < cumulative.length; triangle++) {
    const a = readSpatialNumber(indices, triangle * 3) * 3;
    const b = readSpatialNumber(indices, triangle * 3 + 1) * 3;
    const c = readSpatialNumber(indices, triangle * 3 + 2) * 3;
    const abx = readSpatialNumber(points, b) - readSpatialNumber(points, a);
    const aby = readSpatialNumber(points, b + 1) - readSpatialNumber(points, a + 1);
    const abz = readSpatialNumber(points, b + 2) - readSpatialNumber(points, a + 2);
    const acx = readSpatialNumber(points, c) - readSpatialNumber(points, a);
    const acy = readSpatialNumber(points, c + 1) - readSpatialNumber(points, a + 1);
    const acz = readSpatialNumber(points, c + 2) - readSpatialNumber(points, a + 2);
    total += Math.hypot(aby * acz - abz * acy, abz * acx - abx * acz, abx * acy - aby * acx) * (weights?.[triangle] ?? 1);
    cumulative[triangle] = total;
  }

  if (!Number.isFinite(total)) {
    throw new RangeError('Spatial surface area exceeds the finite numerical range.');
  }

  return cumulative;
};

const surfaceNormalMatrix = (transform?: Matrix4): Float64Array => {
  const result = new Float64Array(10);
  result[0] = result[4] = result[8] = result[9] = 1;

  if (transform === undefined) {
    return result;
  }

  const matrix = transform.elements;
  result[0] = readSpatialNumber(matrix, 5) * readSpatialNumber(matrix, 10) - readSpatialNumber(matrix, 9) * readSpatialNumber(matrix, 6);
  result[1] = readSpatialNumber(matrix, 9) * readSpatialNumber(matrix, 2) - readSpatialNumber(matrix, 1) * readSpatialNumber(matrix, 10);
  result[2] = readSpatialNumber(matrix, 1) * readSpatialNumber(matrix, 6) - readSpatialNumber(matrix, 5) * readSpatialNumber(matrix, 2);
  result[3] = readSpatialNumber(matrix, 8) * readSpatialNumber(matrix, 6) - readSpatialNumber(matrix, 4) * readSpatialNumber(matrix, 10);
  result[4] = readSpatialNumber(matrix, 0) * readSpatialNumber(matrix, 10) - readSpatialNumber(matrix, 8) * readSpatialNumber(matrix, 2);
  result[5] = readSpatialNumber(matrix, 4) * readSpatialNumber(matrix, 2) - readSpatialNumber(matrix, 0) * readSpatialNumber(matrix, 6);
  result[6] = readSpatialNumber(matrix, 4) * readSpatialNumber(matrix, 9) - readSpatialNumber(matrix, 8) * readSpatialNumber(matrix, 5);
  result[7] = readSpatialNumber(matrix, 8) * readSpatialNumber(matrix, 1) - readSpatialNumber(matrix, 0) * readSpatialNumber(matrix, 9);
  result[8] = readSpatialNumber(matrix, 0) * readSpatialNumber(matrix, 5) - readSpatialNumber(matrix, 4) * readSpatialNumber(matrix, 1);
  const determinant =
    readSpatialNumber(matrix, 0) * result[0] + readSpatialNumber(matrix, 4) * result[1] + readSpatialNumber(matrix, 8) * result[2];
  result[9] = determinant;
  const sign = Math.sign(determinant);

  for (let index = 0; index < 9; index++) {
    result[index] = readSpatialNumber(result, index) * sign;
  }

  return result;
};

const writeSurfaceNormal = (
  points: Float64Array,
  values: ArrayLike<number> | undefined,
  matrix: Float64Array,
  triangle: SurfaceTriangle,
  out: Float32Array,
  offset: number,
): void => {
  const { a, b, c, u, v, w } = triangle;
  const abx = readSpatialNumber(points, b) - readSpatialNumber(points, a);
  const aby = readSpatialNumber(points, b + 1) - readSpatialNumber(points, a + 1);
  const abz = readSpatialNumber(points, b + 2) - readSpatialNumber(points, a + 2);
  const acx = readSpatialNumber(points, c) - readSpatialNumber(points, a);
  const acy = readSpatialNumber(points, c + 1) - readSpatialNumber(points, a + 1);
  const acz = readSpatialNumber(points, c + 2) - readSpatialNumber(points, a + 2);
  let nx = aby * acz - abz * acy;
  let ny = abz * acx - abx * acz;
  let nz = abx * acy - aby * acx;

  if (values !== undefined && matrix[9] !== 0) {
    const x = u * readSpatialNumber(values, a) + v * readSpatialNumber(values, b) + w * readSpatialNumber(values, c);
    const y = u * readSpatialNumber(values, a + 1) + v * readSpatialNumber(values, b + 1) + w * readSpatialNumber(values, c + 1);
    const z = u * readSpatialNumber(values, a + 2) + v * readSpatialNumber(values, b + 2) + w * readSpatialNumber(values, c + 2);
    const tx = readSpatialNumber(matrix, 0) * x + readSpatialNumber(matrix, 1) * y + readSpatialNumber(matrix, 2) * z;
    const ty = readSpatialNumber(matrix, 3) * x + readSpatialNumber(matrix, 4) * y + readSpatialNumber(matrix, 5) * z;
    const tz = readSpatialNumber(matrix, 6) * x + readSpatialNumber(matrix, 7) * y + readSpatialNumber(matrix, 8) * z;

    if (Math.hypot(tx, ty, tz) > 0) {
      nx = tx;
      ny = ty;
      nz = tz;
    }
  }

  const length = Math.hypot(nx, ny, nz);
  out[offset] = nx / length;
  out[offset + 1] = ny / length;
  out[offset + 2] = nz / length;
};

const surfaceColor = (colors: ArrayLike<number>, triangle: SurfaceTriangle): number => {
  const { u, v, w } = triangle;
  const a = (triangle.a / 3) * 4;
  const b = (triangle.b / 3) * 4;
  const c = (triangle.c / 3) * 4;

  return packSpatialLinearColor(
    u * readSpatialNumber(colors, a) + v * readSpatialNumber(colors, b) + w * readSpatialNumber(colors, c),
    u * readSpatialNumber(colors, a + 1) + v * readSpatialNumber(colors, b + 1) + w * readSpatialNumber(colors, c + 1),
    u * readSpatialNumber(colors, a + 2) + v * readSpatialNumber(colors, b + 2) + w * readSpatialNumber(colors, c + 2),
    u * readSpatialNumber(colors, a + 3) + v * readSpatialNumber(colors, b + 3) + w * readSpatialNumber(colors, c + 3),
  );
};

/** Prepare area in the output coordinate system, then sample uniform triangle barycentrics. */
export const sampleSpatialSurface = (vertices: ArrayLike<number>, options: SpatialSurfaceSamplingOptions): SpatialSampleData => {
  validateSpatialSampleCount(options.count);
  validateSpatialPackedColor(options.color ?? 0xffffffff);
  const random = createSpatialRandom(options.seed);
  const points = transformSpatialSamples(vertices, options.transform);
  const indices = surfaceIndices(vertices, options.indices);
  validateSurfaceAttributes(vertices, options, indices.length / 3);
  const cumulative = surfaceAreaDistribution(points, indices, options.triangleWeights);
  const total = readSpatialNumber(cumulative, cumulative.length - 1);
  const count = total > 0 ? options.count : 0;
  const positions = new Float32Array(count * 3);
  const normals = new Float32Array(count * 3);
  const colors = new Uint32Array(count).fill(options.color ?? 0xffffffff);
  const matrix = surfaceNormalMatrix(options.transform);
  const triangle: SurfaceTriangle = { a: 0, b: 0, c: 0, u: 0, v: 0, w: 0 };

  for (let index = 0; index < count; index++) {
    const sample = random.next(0, total);
    let low = 0;
    let high = cumulative.length - 1;

    while (low < high) {
      const middle = (low + high) >>> 1;

      if (readSpatialNumber(cumulative, middle) <= sample) {
        low = middle + 1;
      } else {
        high = middle;
      }
    }

    triangle.a = readSpatialNumber(indices, low * 3) * 3;
    triangle.b = readSpatialNumber(indices, low * 3 + 1) * 3;
    triangle.c = readSpatialNumber(indices, low * 3 + 2) * 3;
    const root = Math.sqrt(random.next());
    triangle.u = 1 - root;
    triangle.v = root * random.next();
    triangle.w = 1 - triangle.u - triangle.v;
    const offset = index * 3;

    for (let axis = 0; axis < 3; axis++) {
      positions[offset + axis] =
        triangle.u * readSpatialNumber(points, triangle.a + axis) +
        triangle.v * readSpatialNumber(points, triangle.b + axis) +
        triangle.w * readSpatialNumber(points, triangle.c + axis);
    }

    writeSurfaceNormal(points, options.vertexNormals, matrix, triangle, normals, offset);

    if (options.vertexColors !== undefined && options.color === undefined) {
      colors[index] = surfaceColor(options.vertexColors, triangle);
    }
  }

  return { positions, normals, colors };
};

export type SpatialPrimitiveKind = 'box' | 'sphere' | 'cylinder' | 'cone' | 'capsule' | 'disc';
export interface SpatialPrimitiveSamplingOptions {
  readonly count: number;
  readonly seed?: number;
  readonly color?: number;
  readonly mode?: 'surface' | 'volume';
}

interface PrimitiveSample {
  x: number;
  y: number;
  z: number;
  nx: number;
  ny: number;
  nz: number;
}

type PrimitiveSampler = (random: Random, dimensions: readonly [number, number, number], surface: boolean, out: PrimitiveSample) => void;

const sampleBox: PrimitiveSampler = (random, [width, height, depth], surface, out) => {
  out.x = random.next(-0.5, 0.5) * width;
  out.y = random.next(-0.5, 0.5) * height;
  out.z = random.next(-0.5, 0.5) * depth;

  if (surface) {
    const areaX = height * depth;
    const areaY = width * depth;
    const face = random.next(0, areaX + areaY + width * height);
    const sign = random.next() < 0.5 ? -1 : 1;

    if (face < areaX) {
      out.x = sign * width * 0.5;
      out.nx = sign;
    } else if (face < areaX + areaY) {
      out.y = sign * height * 0.5;
      out.ny = sign;
    } else {
      out.z = sign * depth * 0.5;
      out.nz = sign;
    }
  }
};

const sampleSphere: PrimitiveSampler = (random, [radius], surface, out) => {
  out.ny = random.next(-1, 1);
  const horizontal = Math.sqrt(Math.max(0, 1 - out.ny * out.ny));
  const angle = random.next(0, Math.PI * 2);
  out.nx = horizontal * Math.cos(angle);
  out.nz = horizontal * Math.sin(angle);
  const distance = radius * (surface ? 1 : Math.cbrt(random.next()));
  out.x = out.nx * distance;
  out.y = out.ny * distance;
  out.z = out.nz * distance;
};

const sampleDisc: PrimitiveSampler = (random, [radius], _surface, out) => {
  const angle = random.next(0, Math.PI * 2);
  const distance = radius * Math.sqrt(random.next());
  out.x = Math.cos(angle) * distance;
  out.y = 0;
  out.z = Math.sin(angle) * distance;
  out.ny = 1;
};

const sampleCapsule: PrimitiveSampler = (random, [radius, height], surface, out) => {
  const cylinderWeight = surface ? 2 * radius * height : radius * radius * height;
  const capWeight = surface ? 4 * radius * radius : (4 * radius * radius * radius) / 3;
  const cylinder = random.next(0, cylinderWeight + capWeight) < cylinderWeight;
  const angle = random.next(0, Math.PI * 2);

  if (cylinder) {
    out.nx = Math.cos(angle);
    out.nz = Math.sin(angle);
    const distance = radius * (surface ? 1 : Math.sqrt(random.next()));
    out.x = out.nx * distance;
    out.z = out.nz * distance;
    out.y = random.next(-0.5, 0.5) * height;
  } else {
    out.ny = random.next(-1, 1);
    const horizontal = Math.sqrt(Math.max(0, 1 - out.ny * out.ny));
    out.nx = horizontal * Math.cos(angle);
    out.nz = horizontal * Math.sin(angle);
    const distance = radius * (surface ? 1 : Math.cbrt(random.next()));
    out.x = out.nx * distance;
    out.y = out.ny * distance + (out.ny < 0 ? -0.5 : 0.5) * height;
    out.z = out.nz * distance;
  }
};

const sampleCylinder: PrimitiveSampler = (random, [radius, height], surface, out) => {
  const angle = random.next(0, Math.PI * 2);
  const cosine = Math.cos(angle);
  const sine = Math.sin(angle);
  const side = !surface || random.next(0, height + radius) < height;

  if (side) {
    const distance = radius * (surface ? 1 : Math.sqrt(random.next()));
    out.x = cosine * distance;
    out.z = sine * distance;
    out.y = random.next(-0.5, 0.5) * height;
    out.nx = cosine;
    out.nz = sine;
  } else {
    const distance = radius * Math.sqrt(random.next());
    out.x = cosine * distance;
    out.z = sine * distance;
    out.ny = random.next() < 0.5 ? -1 : 1;
    out.y = out.ny * height * 0.5;
  }
};

const sampleCone: PrimitiveSampler = (random, [radius, height], surface, out) => {
  const angle = random.next(0, Math.PI * 2);
  const cosine = Math.cos(angle);
  const sine = Math.sin(angle);
  const slant = Math.hypot(radius, height);
  const side = !surface || random.next(0, slant + radius) < slant;

  if (side) {
    const axial = surface ? Math.sqrt(random.next()) : Math.cbrt(random.next());
    const distance = radius * axial * (surface ? 1 : Math.sqrt(random.next()));
    out.x = cosine * distance;
    out.z = sine * distance;
    out.y = height * (0.5 - axial);
    out.nx = (height * cosine) / slant;
    out.ny = radius / slant;
    out.nz = (height * sine) / slant;
  } else {
    const distance = radius * Math.sqrt(random.next());
    out.x = cosine * distance;
    out.z = sine * distance;
    out.y = -height * 0.5;
    out.ny = -1;
  }
};

const primitiveSamplers: Readonly<Record<SpatialPrimitiveKind, PrimitiveSampler>> = {
  box: sampleBox,
  sphere: sampleSphere,
  cylinder: sampleCylinder,
  cone: sampleCone,
  capsule: sampleCapsule,
  disc: sampleDisc,
};

/** Bounded preparation for centered primitives. Curved primitives use Y as their axis. */
export const sampleSpatialPrimitive = (
  kind: SpatialPrimitiveKind,
  dimensions: readonly [number, number, number],
  options: SpatialPrimitiveSamplingOptions,
): SpatialSampleData => {
  validateSpatialSampleCount(options.count);
  validateSpatialPackedColor(options.color ?? 0xffffffff);

  if (options.mode !== undefined && !['surface', 'volume'].includes(options.mode)) {
    throw new RangeError('Spatial primitive sampling mode must be surface or volume.');
  }

  const random = createSpatialRandom(options.seed);
  const positions = new Float32Array(options.count * 3);
  const surface = options.mode !== 'volume';
  const normals = surface || kind === 'disc' ? new Float32Array(options.count * 3) : undefined;
  const colors = new Uint32Array(options.count).fill(options.color ?? 0xffffffff);
  const sample = primitiveSamplers[kind];
  const point: PrimitiveSample = { x: 0, y: 0, z: 0, nx: 0, ny: 0, nz: 0 };

  for (let index = 0; index < options.count; index++) {
    point.nx = point.ny = point.nz = 0;
    sample(random, dimensions, surface, point);
    const offset = index * 3;
    positions[offset] = point.x;
    positions[offset + 1] = point.y;
    positions[offset + 2] = point.z;

    if (normals !== undefined) {
      normals[offset] = point.nx;
      normals[offset + 1] = point.ny;
      normals[offset + 2] = point.nz;
    }
  }

  return { positions, normals, colors };
};
