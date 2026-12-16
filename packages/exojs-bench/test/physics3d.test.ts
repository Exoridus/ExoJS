// @vitest-environment node

import { extent, type Factory, prismPoints } from '../src/physics3d/contract';
import { prepare } from '../src/physics3d/workload';

describe('3D physics measurement controls', () => {
  test('projects support radii onto the vertical axis after rotation', () => {
    const half = Math.PI / 8;
    expect(extent('box', Math.sin(half), 0, 0, Math.cos(half))).toBeCloseTo(Math.SQRT1_2, 10);
    expect(extent('capsule', Math.SQRT1_2, 0, 0, Math.SQRT1_2)).toBeCloseTo(0.25, 10);
    expect(extent('ball', 0, 0, 0, 1)).toBe(0.5);
  });

  test.each([9.5, -1, 10])('checks every closest ray distance (%s) and excludes stepping from measured queries', async distance => {
    const step = vi.fn();
    const ray = vi.fn(() => distance);
    const factory: Factory = async () => ({
      add: () => ({
        read: () => {
          throw new Error('Static pose read');
        },
        target: vi.fn(),
        remove: vi.fn(),
      }),
      step,
      ray,
      destroy: vi.fn(),
    });
    const trial = await prepare(factory, 'queries', false);
    trial.measure(3, 1);
    expect(step).toHaveBeenCalledTimes(1);
    expect(ray).toHaveBeenCalledTimes(384);
    expect(trial.inspect().accepted).toBe(distance === 9.5);
    trial.destroy();
  });
  test('rejects a fast no-op simulation and a collapsed stack', async () => {
    const factory: Factory = async () => ({
      add: (_kind, _shape, x, y, z) => ({
        read: () => ({ x, y: Math.min(y, 3), z, extent: 0.5, sleeping: false }),
        target: vi.fn(),
        remove: vi.fn(),
      }),
      step: vi.fn(),
      ray: () => -1,
      destroy: vi.fn(),
    });

    for (const scenario of ['sparse100', 'stack'] as const) {
      const trial = await prepare(factory, scenario, false);
      trial.warmup(60);
      expect(trial.inspect().accepted).toBe(false);
      trial.destroy();
    }
  });
});

describe('advanced 3D physics admission', () => {
  test('uses the signed lower support of the prism, including vertical edges', () => {
    const points = prismPoints();
    expect(points).toHaveLength(10);

    for (const p of points) {
      expect(Math.abs(p.y)).toBe(0.5);
      expect(p.x * p.x + p.z * p.z).toBeCloseTo(0.25, 12);
    }

    const q = Math.SQRT1_2;
    expect(extent('convex', 0, 0, q, q)).toBeCloseTo((1 + Math.sqrt(5)) / 8, 10);
    expect(extent('convex', 0, 0, -q, q)).toBeCloseTo(0.5, 10);
    expect(extent('compound', 0, 0, Math.sin(Math.PI / 8), Math.cos(Math.PI / 8))).toBeCloseTo(q, 10);
  });

  test.each(['convex', 'compound'] as const)('rejects a missing side, a solid proxy and an unstepped %s scene', async scenario => {
    let mode = 'exact';
    let tick = 0;
    const ray = vi.fn((x: number, z: number) => {
      const dx = x - 2 * Math.round(x / 2);
      const dz = z - 2 * Math.round(z / 2);

      if (mode === 'proxy') {
        return 8;
      }

      if (mode === 'missing' && dx > 0.3) {
        return 10;
      }

      const outside = scenario === 'compound' ? Math.abs(dx) < 0.15 : dx * dx + dz * dz > 0.25;

      return outside ? 10 : 8;
    });

    const factory: Factory = async gravity => {
      expect(gravity).toBe(-9.81);

      return {
        add(kind, shape, x, y, z, vx, sleep) {
          if (kind === 'dynamic') {
            expect(shape).toBe(scenario);
            expect(vx).toBe(0);
            expect(sleep).toBe(false);
          }

          return {
            read: () => ({ x, y: tick > 0 ? Math.round(y - 0.5) + 0.5 : y, z, extent: 0.5, sleeping: false }),
            target: vi.fn(),
            remove: vi.fn(),
          };
        },
        ray,
        step: () => {
          tick++;
        },
        destroy: vi.fn(),
      };
    };

    const trial = await prepare(factory, scenario, false);
    expect(trial.inspect().accepted).toBe(false);
    ray.mockClear();
    trial.measure(3, 1);
    expect(ray).not.toHaveBeenCalled();
    expect(trial.inspect().accepted).toBe(true);
    expect(ray).toHaveBeenCalledTimes(75);
    mode = 'proxy';
    expect(trial.inspect().accepted).toBe(false);
    mode = 'missing';
    expect(trial.inspect().accepted).toBe(false);
    mode = 'exact';
    expect(trial.settling()?.maxTravel).toBe(0);
    expect(tick).toBe(63);
    trial.destroy();
  });
});
