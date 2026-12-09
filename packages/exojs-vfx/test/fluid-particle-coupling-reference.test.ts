import { describe, expect, it } from 'vitest';

import { type ExchangeGrid, type ExchangeParticle, fluidMomentum, referenceExchange } from './fluidCouplingReference';

const make = (width: number, height: number, extent: number, solids?: ArrayLike<number>) => {
  const grid: ExchangeGrid = { width, height, extentX: extent, extentY: extent, ...(solids ? { solids } : {}) };
  const cells = width * height;
  const fluid = {
    u: Float64Array.from({ length: cells }, (_, index) => Math.sin(index * 0.7) * 5),
    v: Float64Array.from({ length: cells }, (_, index) => Math.cos(index * 1.3) * 5),
    scalars: [new Float64Array(cells), new Float64Array(cells)] as const,
  };

  return { grid, fluid };
};

const swarm = (extent: number, count: number): ExchangeParticle[] =>
  Array.from({ length: count }, (_, index) => ({
    x: ((index * 7.31) % (extent - 2)) + 1,
    y: ((index * 3.77) % (extent - 2)) + 1,
    vx: ((index * 13) % 17) - 8,
    vy: ((index * 5) % 11) - 5,
    carried: [1, 2],
  }));

const particleMomentum = (particles: readonly ExchangeParticle[], mass: number): [number, number] => [
  mass * particles.reduce((sum, particle) => sum + particle.vx, 0),
  mass * particles.reduce((sum, particle) => sum + particle.vy, 0),
];

describe('particle/fluid exchange contract', () => {
  it('conserves total momentum and carried amounts in an open box', () => {
    const { grid, fluid } = make(16, 16, 16);
    const particles = swarm(16, 300);
    const params = { mass: 0.05, density: 1, dragRate: 20, release: [2, 3] as const };
    const before = [...fluidMomentum(grid, fluid, 1), ...particleMomentum(particles, params.mass)];
    const carried = particles.reduce((sum, particle) => sum + particle.carried[0] + particle.carried[1], 0);

    for (let step = 0; step < 10; step++) {
      referenceExchange(grid, fluid, particles, params, 1 / 30);
    }

    const after = [...fluidMomentum(grid, fluid, 1), ...particleMomentum(particles, params.mass)];

    expect(after[0]! + after[2]!).toBeCloseTo(before[0]! + before[2]!, 9);
    expect(after[1]! + after[3]!).toBeCloseTo(before[1]! + before[3]!, 9);
    const deposited = fluid.scalars[0].reduce((sum, value) => sum + value, 0) + fluid.scalars[1].reduce((sum, value) => sum + value, 0);
    const remaining = particles.reduce((sum, particle) => sum + particle.carried[0] + particle.carried[1], 0);

    expect(deposited + remaining).toBeCloseTo(carried, 9);
    expect(deposited).toBeGreaterThan(1);
  });

  it('never exchanges with solid faces and drops the solid share of the stencil', () => {
    const solids = new Uint8Array(16 * 16);

    for (let y = 4; y < 9; y++) {
      for (let x = 6; x < 10; x++) {
        solids[y * 16 + x] = 1;
      }
    }

    const { grid, fluid } = make(16, 16, 16, solids);
    const before = { u: fluid.u.slice(), v: fluid.v.slice() };
    const particles = swarm(16, 200);
    const params = { mass: 0.05, density: 1, dragRate: 30 };
    const momentum = [...fluidMomentum(grid, fluid, 1), ...particleMomentum(particles, params.mass)];

    referenceExchange(grid, fluid, particles, params, 1 / 30);

    for (let y = 0; y < 16; y++) {
      for (let x = 0; x < 16; x++) {
        const cell = y * 16 + x;
        const solidFace = (a: number, b: number): boolean => Boolean(solids[a] ?? 1) || Boolean(solids[b] ?? 1);

        if (solidFace(cell, x + 1 < 16 ? cell + 1 : -1)) {
          expect(fluid.u[cell]).toBe(before.u[cell]);
        }

        if (solidFace(cell, y + 1 < 16 ? cell + 16 : -1)) {
          expect(fluid.v[cell]).toBe(before.v[cell]);
        }
      }
    }

    const after = [...fluidMomentum(grid, fluid, 1), ...particleMomentum(particles, params.mass)];

    expect(after[0]! + after[2]!).toBeCloseTo(momentum[0]! + momentum[2]!, 9);
    expect(after[1]! + after[3]!).toBeCloseTo(momentum[1]! + momentum[3]!, 9);
  });

  it('follows the closed-form exponential relaxation for any step size and resolution', () => {
    const rate = 6;
    const horizon = 0.24;
    const mass = 0.3;
    const U = 4;
    const v0 = -2;

    for (const resolution of [8, 16, 32]) {
      const cells = resolution * resolution;
      const gx = (8.3 / 16) * resolution - 1;
      const gy = (7.9 / 16) * resolution - 0.5;
      const tx = gx - Math.floor(gx);
      const ty = gy - Math.floor(gy);
      const squares = ((1 - tx) ** 2 + tx ** 2) * ((1 - ty) ** 2 + ty ** 2);
      const mu = (mass * squares) / (256 / cells);
      // Momentum conservation fixes the final particle velocity once the relative velocity has decayed by exp(-k t).
      const expected = v0 + ((1 - Math.exp(-rate * horizon)) * (U - v0)) / (1 + mu);

      for (const steps of [1, 4, 24]) {
        const { grid } = make(resolution, resolution, 16);
        const fluid = {
          u: new Float64Array(cells).fill(U),
          v: new Float64Array(cells),
          scalars: [new Float64Array(cells), new Float64Array(cells)] as const,
        };
        const particle: ExchangeParticle = { x: 8.3, y: 7.9, vx: v0, vy: 0, carried: [0, 0] };

        for (let step = 0; step < steps; step++) {
          const { x, y } = particle;

          referenceExchange(grid, fluid, [particle], { mass, density: 1, dragRate: rate }, horizon / steps);
          // A stationary particle keeps its stencil fixed, which the closed form assumes.
          particle.x = x;
          particle.y = y;
        }

        expect(particle.vx).toBeCloseTo(expected, 10);
      }
    }
  });
});
