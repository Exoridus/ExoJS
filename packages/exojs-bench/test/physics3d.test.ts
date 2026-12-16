// @vitest-environment node

import { extent, type Factory, prismPoints, upperArm } from '../src/physics3d/contract';
import { prepare } from '../src/physics3d/workload';

describe('3D physics measurement controls', () => {
  test('keeps 200 bodies awake across the 10,000-body sleeping diagnostic', async () => {
    const add = vi.fn<Awaited<ReturnType<Factory>>['add']>((_kind, _shape, x, y, z, _vx, sleeping) => ({
      read: () => ({ x, y, z, extent: 0.5, speed: 0, sleeping }),
      target: vi.fn(),
      remove: vi.fn(),
    }));
    const trial = await prepare(async () => ({ add, step: vi.fn(), ray: () => -1, destroy: vi.fn() }), 'awake200', false);
    expect(add).toHaveBeenCalledTimes(10_000);
    expect(trial.inspect()).toMatchObject({ accepted: true, sleeping: 9799 });
    const awake = add.mock.calls.filter(([kind, , , , , , sleeping]) => kind === 'dynamic' && !sleeping);
    expect(new Set(awake.map(([, , x]) => x)).size).toBe(100);
    expect(new Set(awake.map(([, , , , z]) => z)).size).toBe(100);
    trial.destroy();
  });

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
        read: () => ({ x, y: Math.min(y, 3), z, extent: 0.5, speed: 0, sleeping: false }),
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
            read: () => ({ x, y: tick > 0 ? Math.round(y - 0.5) + 0.5 : y, z, extent: 0.5, speed: 0, sleeping: false }),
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

describe('surface and sweep controls', () => {
  test.each(['mesh', 'heightfield'] as const)('visits every %s cell and rejects one missing hit', async scenario => {
    let samples: Float32Array;
    const visited = new Set<number>();
    let miss = false;
    const step = vi.fn();
    const factory: Factory = async () => ({
      add: vi.fn(),
      step,
      destroy: vi.fn(),
      mesh(vertices, indices) {
        expect(indices.length).toBe(8192 * 3);
        expect([...indices.slice(0, 6)]).toEqual([0, 65, 1, 1, 65, 66]);
        samples = vertices.filter((_, i) => i % 3 === 1);
      },
      heightfield(size, heights) {
        expect(size).toBe(65);
        samples = heights;
      },
      ray(x, z) {
        const c = Math.floor(x),
          r = Math.floor(z),
          i = r * 65 + c;
        visited.add(r * 64 + c);

        if (miss) {
          return -1;
        }

        // Independent bilinear interpolation over the actual float32 samples.
        const left = (samples[i]! + samples[i + 65]!) / 2;
        const right = (samples[i + 1]! + samples[i + 66]!) / 2;

        return 10 - ((c + 1 - x) * left + (x - c) * right);
      },
    });
    const trial = await prepare(factory, scenario, false);
    trial.measure(32, 1);
    expect(step).toHaveBeenCalledTimes(1);
    expect(visited.size).toBe(4096);
    expect(trial.inspect().accepted).toBe(true);
    miss = true;
    trial.measure(1, 1);
    expect(trial.inspect().accepted).toBe(false);
    trial.destroy();
  });
  test('checks swept distances including rounded edges and misses', async () => {
    let proxy = false;
    const sweep = vi.fn((x: number) => {
      const dx = Math.max(0, Math.abs(x - 2 * Math.round(x / 2)) - 0.5);

      if (dx > 0.25) {
        return -1;
      }

      return proxy ? 9.25 : 9.5 - Math.sqrt(0.25 ** 2 - dx ** 2);
    });
    const factory: Factory = async () => ({ add: vi.fn(), step: vi.fn(), ray: vi.fn(), destroy: vi.fn(), createSweep: () => sweep });
    const trial = await prepare(factory, 'sweeps', false);
    trial.measure(1, 1);
    expect(sweep).toHaveBeenCalledTimes(128);
    expect(trial.inspect().accepted).toBe(true);
    proxy = true;
    trial.measure(1, 1);
    expect(trial.inspect().accepted).toBe(false);
    trial.destroy();
  });
});

test('CCD controls reject tunneling, speed clamping and movement after a stop', async () => {
  let mode = 'exact';
  let launches = 0;
  let step = 0;

  const factory: Factory = async gravity => {
    expect(gravity).toBe(0);

    return {
      add(kind, shape, x, y, z) {
        if (kind === 'dynamic') {
          expect(shape).toBe('shot');
          expect(y).toBe(0.2);
        } else {
          expect(shape).toBe('slab');
          expect(y).toBe(-0.01);
        }

        return {
          launch() {
            launches++;
            step = 0;
          },
          read() {
            const hit = x < 55 && mode !== 'tunnel';
            const speed = mode === 'clamped' ? 80 : 90;
            const contact = mode === 'drift' && step > 1 ? 0.12 : 0.1;

            return { x, y: hit ? contact : y - (step * speed) / 60, z, extent: 0.1, speed: 0, sleeping: false };
          },
          target: vi.fn(),
          remove: vi.fn(),
        };
      },
      step() {
        step++;
      },
      ray: vi.fn(),
      destroy: vi.fn(),
    };
  };

  const trial = await prepare(factory, 'ccd', false);
  trial.measure(2, 1);
  expect(launches).toBe(64);
  expect(trial.inspect().accepted).toBe(true);

  for (mode of ['tunnel', 'clamped']) {
    expect(trial.inspect().accepted).toBe(false);
  }

  mode = 'drift';
  expect(trial.settling()?.final.accepted).toBe(false);
  expect(launches).toBe(64);
  expect(step).toBe(3);
  trial.destroy();
});

test('checks every moving chain, rotated anchors and broken links outside timing', async () => {
  const q = Math.SQRT1_2;
  expect(upperArm('link', q, 0, 0, q)!.z).toBeCloseTo(0.7);
  expect(upperArm('link', 0, 0, q, q)!.x).toBeCloseTo(-0.7);
  let frozen = false,
    stretch = 0,
    pins = 0,
    reads = 0;

  const factory: Factory = async gravity => {
    expect(gravity).toBe(-9.81);

    return {
      add(kind, shape, x, y, z, vx, sleep) {
        expect(shape).toBe('link');
        expect(sleep).toBe(false);

        if (kind === 'static') {
          pins++;
          expect(vx).toBe(0);
        } else {
          expect(vx).toBeGreaterThan(0);
        }

        return {
          read() {
            reads++;
            const angle = frozen && z === 3 ? 0 : 0.12;
            const d = 10.5 - y;
            const offset = z === 6 && y === 0 ? stretch : 0;

            return {
              x: x + d * Math.sin(angle),
              y: 10.5 - d * Math.cos(angle) + offset,
              z,
              arm: { x: -0.7 * Math.sin(angle), y: 0.7 * Math.cos(angle), z: 0 },
              extent: 0.5,
              speed: 0,
              sleeping: false,
            };
          },
          target: vi.fn(),
          remove: vi.fn(),
        };
      },
      step: vi.fn(),
      ray: vi.fn(),
      destroy: vi.fn(),
    };
  };

  const trial = await prepare(factory, 'chain', false);
  trial.measure(60, 1);
  expect(pins).toBe(8);
  expect(reads).toBe(0);
  expect(trial.inspect().accepted).toBe(true);
  expect(reads).toBe(64);
  frozen = true;
  expect(trial.inspect().accepted).toBe(false);
  frozen = false;
  stretch = 0.006;
  expect(trial.inspect().accepted).toBe(false);
  trial.destroy();
});
