import { CurlNoise } from '../../../src/vfx/particles/modules/CurlNoise';
import { Turbulence } from '../../../src/vfx/particles/modules/Turbulence';
import type { ParticleUpdateModule } from '../../../src/vfx/particles/modules/ParticleUpdateModule';
import type { ParticleBatch } from '../../../src/vfx/particles/ParticleStorage';

const side = 41;
const spacing = 0.37;

/** Velocity change of each particle on a regular lattice after one module step from rest. */
const field = (module: ParticleUpdateModule, dt: number): { vx: Float32Array; vy: Float32Array } => {
  const count = side * side;
  const x = new Float32Array(count);
  const y = new Float32Array(count);
  const vx = new Float32Array(count);
  const vy = new Float32Array(count);

  for (let row = 0; row < side; row++) {
    for (let column = 0; column < side; column++) {
      x[row * side + column] = 3.1 + column * spacing;
      y[row * side + column] = -2.7 + row * spacing;
    }
  }

  const batch = {
    count,
    capacity: count,
    position: { x, y },
    velocity: { x: vx, y: vy },
  } as unknown as ParticleBatch;

  module.apply!(batch, dt);

  return { vx, vy };
};

/** Root-mean-square central-difference divergence over interior lattice points, relative to the RMS field magnitude. */
const relativeDivergence = (vx: Float32Array, vy: Float32Array): number => {
  let divergence = 0;
  let magnitude = 0;
  let samples = 0;

  for (let row = 1; row < side - 1; row++) {
    for (let column = 1; column < side - 1; column++) {
      const index = row * side + column;
      const value = (vx[index + 1]! - vx[index - 1]!) / (2 * spacing) + (vy[index + side]! - vy[index - side]!) / (2 * spacing);
      divergence += value * value;
      magnitude += vx[index]! ** 2 + vy[index]! ** 2;
      samples++;
    }
  }

  return Math.sqrt(divergence / samples) / Math.sqrt(magnitude / samples);
};

describe('CurlNoise', () => {
  test('produces a divergence-free acceleration field, unlike Turbulence', () => {
    // Independent property oracle: finite-difference divergence of the sampled field. A curl field
    // leaves only second-order discretization error; independent noise components do not.
    const curl = field(new CurlNoise(10, 0.4, 0), 0.1);
    const turbulence = field(new Turbulence(10, 0.4, 0), 0.1);

    expect(relativeDivergence(curl.vx, curl.vy)).toBeLessThan(0.05);
    expect(relativeDivergence(turbulence.vx, turbulence.vy)).toBeGreaterThan(0.3);
  });

  test('bounds each acceleration component by the declared strength', () => {
    const { vx, vy } = field(new CurlNoise(10, 0.4, 0), 0.5);
    const peak = Math.max(...Array.from(vx, Math.abs), ...Array.from(vy, Math.abs));

    expect(peak).toBeLessThanOrEqual(10 * 0.5 * 1.0001);
    expect(peak).toBeGreaterThan(10 * 0.5 * 0.2);
  });

  test('drifts the potential over time and stays deterministic for equal inputs', () => {
    const first = field(new CurlNoise(10, 0.4, 1), 0.25);
    const repeated = field(new CurlNoise(10, 0.4, 1), 0.25);
    const frozen = field(new CurlNoise(10, 0.4, 0), 0.25);

    expect(Array.from(repeated.vx)).toEqual(Array.from(first.vx));
    expect(Array.from(frozen.vx)).not.toEqual(Array.from(first.vx));
  });
});
