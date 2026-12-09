/**
 * Independent float64 oracle of one particle/fluid exchange step. It follows the documented contract
 * (bilinear stencil per face set, renormalized over open faces, exponential pairwise relaxation, adjoint
 * scatter scaled by 1 / (density * cell area)) with no quantization and no shader code.
 */
export interface ExchangeGrid {
  readonly width: number;
  readonly height: number;
  readonly extentX: number;
  readonly extentY: number;
  /** One value per cell, top-left order; nonzero is solid. */
  readonly solids?: ArrayLike<number>;
}

export interface ExchangeParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  /** Carried amounts: density, temperature. */
  carried: [number, number];
}

export interface ExchangeParams {
  readonly mass: number;
  readonly density: number;
  readonly dragRate: number;
  readonly release?: readonly [number, number];
}

export interface ExchangeFluid {
  /** Right-face and bottom-face velocity of each cell. */
  readonly u: Float64Array;
  readonly v: Float64Array;
  /** Concentration of the two carried scalars. */
  readonly scalars: readonly [Float64Array, Float64Array];
}

const solidAt = (grid: ExchangeGrid, x: number, y: number): boolean =>
  x < 0 || y < 0 || x >= grid.width || y >= grid.height || Boolean(grid.solids?.[y * grid.width + x]);

const faceOpen = (grid: ExchangeGrid, x: number, y: number, axis: 0 | 1): boolean =>
  !solidAt(grid, x, y) && !solidAt(grid, x + (axis === 0 ? 1 : 0), y + (axis === 1 ? 1 : 0));

/** Total fluid momentum per axis: density * cell area * sum of face velocities. */
export const fluidMomentum = (grid: ExchangeGrid, fluid: ExchangeFluid, density: number): [number, number] => {
  const area = (grid.extentX * grid.extentY) / (grid.width * grid.height);
  const sum = (values: Float64Array): number => values.reduce((total, value) => total + value, 0);

  return [density * area * sum(fluid.u), density * area * sum(fluid.v)];
};

/** Advance one exchange step in place: relaxation toward the fluid, then the scalar release. */
export const referenceExchange = (
  grid: ExchangeGrid,
  fluid: ExchangeFluid,
  particles: readonly ExchangeParticle[],
  params: ExchangeParams,
  dt: number,
): void => {
  const { width, height } = grid;
  const area = (grid.extentX * grid.extentY) / (width * height);
  const cell = params.density * area;
  // Every particle samples the same published fluid; increments are applied to the live arrays.
  const published = { u: fluid.u.slice(), v: fluid.v.slice() };

  for (const particle of particles) {
    const gx = (particle.x / grid.extentX) * width;
    const gy = (particle.y / grid.extentY) * height;

    if (gx < 0 || gy < 0 || gx >= width || gy >= height) {
      continue;
    }

    for (const axis of [0, 1] as const) {
      const qx = gx - (axis === 0 ? 1 : 0.5);
      const qy = gy - (axis === 0 ? 0.5 : 1);
      const bx = Math.floor(qx);
      const by = Math.floor(qy);
      const tx = qx - bx;
      const ty = qy - by;
      const entries: Array<{ index: number; weight: number }> = [];

      for (let k = 0; k < 4; k++) {
        const x = bx + (k & 1);
        const y = by + (k >> 1);

        if (faceOpen(grid, x, y, axis)) {
          entries.push({ index: y * width + x, weight: (k & 1 ? tx : 1 - tx) * (k >> 1 ? ty : 1 - ty) });
        }
      }

      const total = entries.reduce((sum, entry) => sum + entry.weight, 0);

      if (total < 1e-6) {
        continue;
      }

      const faces = axis === 0 ? fluid.u : fluid.v;
      const source = axis === 0 ? published.u : published.v;
      const velocity = axis === 0 ? particle.vx : particle.vy;
      const sampled = entries.reduce((sum, entry) => sum + entry.weight * source[entry.index]!, 0) / total;
      const squares = entries.reduce((sum, entry) => sum + entry.weight * entry.weight, 0) / (total * total);
      const beta = (1 - Math.exp(-params.dragRate * dt)) / (1 + (params.mass * squares) / cell);
      const impulse = params.mass * beta * (sampled - velocity);

      for (const entry of entries) {
        faces[entry.index]! -= (impulse * entry.weight) / total / cell;
      }

      if (axis === 0) {
        particle.vx += impulse / params.mass;
      } else {
        particle.vy += impulse / params.mass;
      }
    }

    for (const channel of [0, 1] as const) {
      const rate = params.release?.[channel] ?? 1;
      const amount = particle.carried[channel] * (1 - Math.exp(-rate * dt));
      const qx = gx - 0.5;
      const qy = gy - 0.5;
      const bx = Math.floor(qx);
      const by = Math.floor(qy);
      const entries: Array<{ index: number; weight: number }> = [];

      for (let k = 0; k < 4; k++) {
        const x = bx + (k & 1);
        const y = by + (k >> 1);

        if (!solidAt(grid, x, y)) {
          entries.push({ index: y * width + x, weight: (k & 1 ? qx - bx : 1 - (qx - bx)) * (k >> 1 ? qy - by : 1 - (qy - by)) });
        }
      }

      const total = entries.reduce((sum, entry) => sum + entry.weight, 0);

      if (total < 1e-6 || amount <= 0) {
        continue;
      }

      for (const entry of entries) {
        fluid.scalars[channel]![entry.index]! += (amount * entry.weight) / total / area;
      }

      particle.carried[channel] -= amount;
    }

    particle.x += particle.vx * dt;
    particle.y += particle.vy * dt;
  }
};
