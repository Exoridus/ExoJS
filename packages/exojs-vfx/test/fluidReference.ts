/**
 * Independent finite-volume oracle. It builds an explicit cell/face incidence
 * matrix and solves its dense normal equation by pivoted elimination. No
 * Jacobi iteration or production shader implementation is used here.
 */
export interface ReferenceDomain {
  readonly width: number;
  readonly height: number;
  readonly extentX?: number;
  readonly extentY?: number;
  /** One value per cell; nonzero marks a stationary solid. */
  readonly solids?: ArrayLike<number>;
}

interface Face {
  readonly left: number;
  readonly right: number;
  readonly channel: number;
  readonly coefficient: number;
}

const facesOf = (domain: ReferenceDomain): Face[] => {
  const { width, height, solids } = domain;
  const faces: Face[] = [];

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const cell = y * width + x;

      if (solids?.[cell]) {
        continue;
      }

      if (x + 1 < width && !solids?.[cell + 1]) {
        faces.push({ left: cell, right: cell + 1, channel: cell * 4, coefficient: width / (domain.extentX ?? width) });
      }

      if (y + 1 < height && !solids?.[cell + width]) {
        faces.push({ left: cell, right: cell + width, channel: cell * 4 + 1, coefficient: height / (domain.extentY ?? height) });
      }
    }
  }

  return faces;
};

/** Closed static-boundary divergence from oriented face fluxes. Input/output order is top-left. */
export const referenceDivergence = (domain: ReferenceDomain, velocity: ArrayLike<number>): Float64Array => {
  const result = new Float64Array(domain.width * domain.height);

  for (const face of facesOf(domain)) {
    const flux = velocity[face.channel]! * face.coefficient;

    result[face.left]! += flux;
    result[face.right]! -= flux;
  }

  return result;
};

/** Orthogonal MAC projection using the explicit incidence normal equation. Intended for tiny grids. */
export const referenceProject = (domain: ReferenceDomain, input: ArrayLike<number>): Float64Array => {
  const cells = domain.width * domain.height;

  if (cells > 1024) {
    throw new RangeError('Dense qualification reference is limited to 1024 cells.');
  }

  const faces = facesOf(domain);
  const matrix = Array.from({ length: cells }, () => new Float64Array(cells));
  const rhs = referenceDivergence(domain, input);
  const adjacency = Array.from({ length: cells }, () => [] as number[]);

  for (const face of faces) {
    const square = face.coefficient ** 2;

    matrix[face.left]![face.left]! += square;
    matrix[face.right]![face.right]! += square;
    matrix[face.left]![face.right]! -= square;
    matrix[face.right]![face.left]! -= square;
    adjacency[face.left]!.push(face.right);
    adjacency[face.right]!.push(face.left);
  }

  // Every disconnected fluid component has its own constant-pressure gauge.
  const seen = new Uint8Array(cells);

  for (let cell = 0; cell < cells; cell++) {
    if (seen[cell]) {
      continue;
    }

    const pending = [cell];

    seen[cell] = 1;

    while (pending.length > 0) {
      const current = pending.pop()!;

      for (const neighbor of adjacency[current]!) {
        if (!seen[neighbor]) {
          seen[neighbor] = 1;
          pending.push(neighbor);
        }
      }
    }

    matrix[cell]!.fill(0);
    matrix[cell]![cell] = 1;
    rhs[cell] = 0;

    for (let row = 0; row < cells; row++) {
      if (row !== cell) {
        matrix[row]![cell] = 0;
      }
    }
  }

  const potential = solveDense(matrix, rhs);
  const result = new Float64Array(cells * 4);

  for (const face of faces) {
    result[face.channel] = input[face.channel]! - (potential[face.left]! - potential[face.right]!) * face.coefficient;
  }

  return result;
};

/** Partial-pivoting elimination; this reference intentionally favors clarity over speed. */
const solveDense = (matrix: Float64Array[], rhs: Float64Array): Float64Array => {
  const count = rhs.length;

  for (let column = 0; column < count; column++) {
    let pivot = column;

    for (let row = column + 1; row < count; row++) {
      if (Math.abs(matrix[row]![column]!) > Math.abs(matrix[pivot]![column]!)) {
        pivot = row;
      }
    }

    if (Math.abs(matrix[pivot]![column]!) < 1e-14) {
      throw new Error('Singular reference pressure system.');
    }

    [matrix[column], matrix[pivot]] = [matrix[pivot]!, matrix[column]!];
    [rhs[column], rhs[pivot]] = [rhs[pivot]!, rhs[column]!];

    for (let row = column + 1; row < count; row++) {
      const ratio = matrix[row]![column]! / matrix[column]![column]!;

      for (let k = column; k < count; k++) {
        matrix[row]![k]! -= ratio * matrix[column]![k]!;
      }

      rhs[row]! -= ratio * rhs[column]!;
    }
  }

  const output = new Float64Array(count);

  for (let row = count - 1; row >= 0; row--) {
    let value = rhs[row]!;

    for (let k = row + 1; k < count; k++) {
      value -= matrix[row]![k]! * output[k]!;
    }

    output[row] = value / matrix[row]![row]!;
  }

  return output;
};

/** L2 norm, useful for pressure residual ratios and matched error measurements. */
export const referenceNorm = (values: Iterable<number>): number => {
  let sum = 0;

  for (const value of values) {
    sum += value ** 2;
  }

  return Math.sqrt(sum);
};

/** Manufactured smooth pressure gradient with homogeneous Neumann walls. */
export const referenceGradientMode = (domain: ReferenceDomain, kx = 1, ky = 1): Float64Array => {
  const pressure = new Float64Array(domain.width * domain.height);

  for (let y = 0; y < domain.height; y++) {
    for (let x = 0; x < domain.width; x++) {
      pressure[y * domain.width + x] =
        Math.cos((Math.PI * kx * (x + 0.5)) / domain.width) * Math.cos((Math.PI * ky * (y + 0.5)) / domain.height);
    }
  }

  const velocity = new Float64Array(domain.width * domain.height * 4);

  for (const face of facesOf(domain)) {
    velocity[face.channel] = (pressure[face.right]! - pressure[face.left]!) * face.coefficient;
  }

  return velocity;
};
