// @vitest-environment node

import { extent, type Factory } from '../src/physics3d/contract';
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
