import { type PointLike, Vector } from '@codexo/exojs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { type BodyOptions, BoxShape, PhysicsBody, PhysicsWorld } from '../src/index';
import { KinematicSensorBinding, type SensorSegmentSource } from '../src/KinematicSensorBinding';

const worlds: PhysicsWorld[] = [];

afterEach(() => {
  for (const world of worlds.splice(0)) {
    world.destroy();
  }
});

const createBinding = (options: BodyOptions = {}) => {
  const world = new PhysicsWorld();
  worlds.push(world);
  const shape = new BoxShape(10, 2);
  const body = world.add(new PhysicsBody({ type: 'kinematic', colliders: [{ shape, isSensor: true }], ...options }));
  const start = new Vector(2, 4);
  const end = new Vector(12, 4);
  const sample = vi.fn((from: Vector, to: Vector): void => {
    from.copy(start);
    to.copy(end);
  });
  const binding = new KinematicSensorBinding({ body, source: { sample } });

  return { world, body, shape, start, end, sample, binding };
};

const point = (value: Readonly<PointLike>): number[] => [value.x, value.y];
const history = (binding: KinematicSensorBinding): number[][] => [
  point(binding.previousStart),
  point(binding.previousEnd),
  point(binding.currentStart),
  point(binding.currentEnd),
];

describe('KinematicSensorBinding', () => {
  it('places an authored sensor at the world segment midpoint without integrating velocity or resizing it', () => {
    const { binding, body, world, start, end, shape } = createBinding();
    start.set(10, 20);
    end.set(10, 60);

    expect(binding.sync({ advanceHistory: true })).toBe(true);
    expect([body.x, body.y, body.angle]).toEqual([10, 40, Math.PI / 2]);
    expect([body.linearVelocityX, body.linearVelocityY, body.angularVelocity]).toEqual([0, 0, 0]);
    expect(body.colliders[0]!.shape).toBe(shape);
    expect([shape.width, shape.height]).toEqual([10, 2]);
    expect(world.queryPoint({ x: 10, y: 40 })).toContain(body.colliders[0]);
    expect(world.queryPoint({ x: 10, y: 50 })).not.toContain(body.colliders[0]);

    world.step(1 / 60);
    expect([body.x, body.y, body.angle]).toEqual([10, 40, Math.PI / 2]);
    expect([body.previousX, body.previousY, body.previousAngle]).toEqual([10, 40, Math.PI / 2]);
  });

  it.each([true, false])('initializes both histories on the first sample with advanceHistory=%s', advanceHistory => {
    const { binding } = createBinding();

    expect(history(binding)).toEqual([
      [0, 0],
      [0, 0],
      [0, 0],
      [0, 0],
    ]);
    binding.resetHistory();
    expect(binding.sync({ advanceHistory })).toBe(true);
    expect(history(binding)).toEqual([
      [2, 4],
      [12, 4],
      [2, 4],
      [12, 4],
    ]);
  });

  it('advances once before physics and refreshes only current endpoints afterward', () => {
    const { binding, start, end } = createBinding();
    const views = [binding.previousStart, binding.previousEnd, binding.currentStart, binding.currentEnd];
    binding.sync({ advanceHistory: true });
    start.set(4, 6);
    end.set(14, 6);
    binding.sync({ advanceHistory: true });
    start.set(5, 7);
    end.set(15, 7);
    binding.sync({ advanceHistory: false });

    expect(history(binding)).toEqual([
      [2, 4],
      [12, 4],
      [5, 7],
      [15, 7],
    ]);
    expect(binding.previousStart).toBe(views[0]);
    expect(binding.previousEnd).toBe(views[1]);
    expect(binding.currentStart).toBe(views[2]);
    expect(binding.currentEnd).toBe(views[3]);

    start.set(7, 9);
    end.set(17, 9);
    binding.sync({ advanceHistory: true });
    expect(history(binding)).toEqual([
      [5, 7],
      [15, 7],
      [7, 9],
      [17, 9],
    ]);
  });

  it('explicitly resets history after a teleport without resampling the source', () => {
    const { binding, start, end, body, sample } = createBinding();
    binding.sync({ advanceHistory: true });
    start.set(500, -100);
    end.set(510, -100);
    binding.sync({ advanceHistory: false });
    const calls = sample.mock.calls.length;
    binding.resetHistory();

    expect(history(binding)).toEqual([
      [500, -100],
      [510, -100],
      [500, -100],
      [510, -100],
    ]);
    expect([body.previousX, body.previousY]).toEqual([body.x, body.y]);
    expect(sample).toHaveBeenCalledTimes(calls);
  });

  it('keeps the body angle for a zero-length segment, including the first sample', () => {
    const { binding, body, start, end } = createBinding({ angle: 0.75 });
    end.copy(start);
    binding.sync({ advanceHistory: true });
    expect([body.x, body.y, body.angle]).toEqual([2, 4, 0.75]);
    end.set(2, 14);
    binding.sync({ advanceHistory: true });
    start.set(-20, -30);
    end.copy(start);
    binding.sync({ advanceHistory: true });
    expect([body.x, body.y, body.angle]).toEqual([-20, -30, Math.PI / 2]);
  });

  it('keeps the segment direction when subtracting finite endpoints would overflow', () => {
    const { binding, body, start, end } = createBinding();
    start.set(-1e308, -1.5e308);
    end.set(1e308, 1.5e308);

    binding.sync({ advanceHistory: true });
    expect([body.x, body.y]).toEqual([0, 0]);
    expect(body.angle).toBeCloseTo(Math.atan2(1.5, 1), 12);
  });

  it('preserves native velocity-driven motion outside the teleport-driven binding', () => {
    const { world, body, binding, sample } = createBinding();
    body.linearVelocityX = 60;
    body.setTransform({ x: 7, y: 4 });
    world.step(1 / 60);

    // setTransform does not clear velocity: integration would move this sensor
    // a second time after sampling. The binding rejects, rather than clears, it.
    expect(body.x).toBeCloseTo(8, 9);
    expect(body.linearVelocityX).toBe(60);
    expect(() => binding.sync({ advanceHistory: true })).toThrow(/velocity/);
    expect(sample).not.toHaveBeenCalled();
    expect(body.x).toBeCloseTo(8, 9);
    expect(body.linearVelocityX).toBe(60);
  });

  it.each([
    {
      name: 'nonfinite start',
      sample: (start: Vector, end: Vector) => {
        start.set(NaN, 0);
        end.set(1, 1);
      },
    },
    {
      name: 'nonfinite end',
      sample: (start: Vector, end: Vector) => {
        start.set(0, 0);
        end.set(1, Infinity);
      },
    },
    {
      name: 'partial output',
      sample: (start: Vector) => {
        start.set(0, 0);
      },
    },
  ])('rejects $name before publishing pose or history, and can recover', ({ sample }) => {
    const run = createBinding();
    run.binding.sync({ advanceHistory: true });
    const before = history(run.binding);
    const samplePose = run.sample.getMockImplementation()!;
    run.sample.mockImplementation(sample);

    expect(() => run.binding.sync({ advanceHistory: true })).toThrow(RangeError);
    expect([run.body.x, run.body.y, run.body.angle]).toEqual([7, 4, 0]);
    expect(history(run.binding)).toEqual(before);

    run.sample.mockImplementation(samplePose);
    run.start.set(20, 30);
    run.end.set(30, 30);
    expect(run.binding.sync({ advanceHistory: true })).toBe(true);
    expect(history(run.binding)).toEqual([
      [2, 4],
      [12, 4],
      [20, 30],
      [30, 30],
    ]);
  });

  it('propagates a source failure without committing partially sampled endpoints', () => {
    const { binding, sample, body } = createBinding();
    binding.sync({ advanceHistory: true });
    const before = history(binding);
    const failure = new Error('pose unavailable');
    sample.mockImplementation(start => {
      start.set(90, 50);

      throw failure;
    });

    expect(() => binding.sync({ advanceHistory: true })).toThrow(failure);
    expect(history(binding)).toEqual(before);
    expect([body.x, body.y]).toEqual([7, 4]);
  });

  it.each(['sync', 'resetHistory'] as const)('rejects recursive %s from a source callback without publishing', operation => {
    const { binding, sample, body } = createBinding();
    binding.sync({ advanceHistory: true });
    const before = history(binding);
    sample.mockImplementation((start, end) => {
      start.set(80, 40);
      end.set(90, 40);

      if (operation === 'sync') {
        binding.sync({ advanceHistory: false });
      } else {
        binding.resetHistory();
      }
    });

    expect(() => binding.sync({ advanceHistory: true })).toThrow(/sampling/);
    expect(history(binding)).toEqual(before);
    expect([body.x, body.y]).toEqual([7, 4]);
  });

  it('rejects an untyped asynchronous source even if it fills both outputs before returning', async () => {
    const { binding, sample, body } = createBinding();
    sample.mockImplementation(((start: Vector, end: Vector) => {
      start.set(80, 40);
      end.set(90, 40);

      return Promise.reject(new Error('abandoned async sample'));
    }) as unknown as SensorSegmentSource['sample']);

    expect(() => binding.sync({ advanceHistory: true })).toThrow(/synchronous/);
    expect(history(binding)).toEqual([
      [0, 0],
      [0, 0],
      [0, 0],
      [0, 0],
    ]);
    expect([body.x, body.y]).toEqual([0, 0]);
    await Promise.resolve();
  });

  it('requires an explicit boolean history choice before calling the source', () => {
    const { binding, sample } = createBinding();

    // @ts-expect-error Both JavaScript and typed callers must choose the phase.
    expect(() => binding.sync({})).toThrow(TypeError);
    expect(sample).not.toHaveBeenCalled();
  });

  it.each(['static', 'dynamic'] as const)('rejects a %s body', type => {
    const body = new PhysicsBody({ type, colliders: [{ shape: new BoxShape(10, 2), isSensor: true }] });
    expect(() => new KinematicSensorBinding({ body, source: { sample() {} } })).toThrow(/kinematic/);
  });

  it.each([false, true])('rejects a body without exclusively sensor colliders (empty=%s)', empty => {
    const body = new PhysicsBody({ type: 'kinematic', colliders: empty ? [] : [{ shape: new BoxShape(10, 2) }] });
    expect(() => new KinematicSensorBinding({ body, source: { sample() {} } })).toThrow(/sensor/);
  });

  it.each(['linearVelocityX', 'linearVelocityY', 'angularVelocity'] as const)('rejects another %s driver before sampling', field => {
    const { binding, body, sample } = createBinding();
    body[field] = 1;
    expect(() => binding.sync({ advanceHistory: true })).toThrow(/velocity/);
    expect(sample).not.toHaveBeenCalled();
    expect(body[field]).toBe(1);
    expect(() => new KinematicSensorBinding({ body, source: { sample } })).toThrow(/velocity/);
  });

  it('revalidates collider configuration both before and after sampling', () => {
    const { binding, body, sample } = createBinding();
    binding.sync({ advanceHistory: true });
    const before = history(binding);
    const collider = body.colliders[0]!;
    collider.isSensor = false;
    expect(() => binding.sync({ advanceHistory: true })).toThrow(/sensor/);
    expect(sample).toHaveBeenCalledTimes(1);
    collider.isSensor = true;
    sample.mockImplementation((start, end) => {
      start.set(80, 40);
      end.set(90, 40);
      collider.isSensor = false;
    });
    expect(() => binding.sync({ advanceHistory: true })).toThrow(/sensor/);
    expect(history(binding)).toEqual(before);
    expect([body.x, body.y]).toEqual([7, 4]);
  });

  it('waits for attachment and preserves history while a borrowed body is out of the world', () => {
    const { world, body, sample } = createBinding();
    world.remove(body);
    const binding = new KinematicSensorBinding({ body, source: { sample } });

    expect(binding.sync({ advanceHistory: true })).toBe(false);
    expect(sample).not.toHaveBeenCalled();
    world.add(body);
    expect(binding.sync({ advanceHistory: true })).toBe(true);
    const before = history(binding);
    world.remove(body);
    expect(binding.sync({ advanceHistory: true })).toBe(false);
    expect(history(binding)).toEqual(before);
    expect(sample).toHaveBeenCalledTimes(1);
  });

  it.each(['before', 'during'] as const)('stops after borrowed body destruction %s sampling', timing => {
    const { world, body, binding, sample } = createBinding();
    binding.sync({ advanceHistory: true });
    const before = history(binding);

    if (timing === 'before') {
      world.destroyBody(body);
    } else {
      sample.mockImplementation(() => {
        world.destroyBody(body);
      });
    }

    expect(binding.sync({ advanceHistory: true })).toBe(false);
    expect(history(binding)).toEqual(before);
    expect(() => new KinematicSensorBinding({ body, source: { sample } })).toThrow(/destroyed/);
  });

  it('does not publish when its source removes the body during sampling', () => {
    const { world, body, binding, sample } = createBinding();
    sample.mockImplementation((start, end) => {
      start.set(80, 40);
      end.set(90, 40);
      world.remove(body);
    });
    expect(binding.sync({ advanceHistory: true })).toBe(false);
    expect(history(binding)).toEqual([
      [0, 0],
      [0, 0],
      [0, 0],
      [0, 0],
    ]);
    expect([body.x, body.y]).toEqual([0, 0]);
  });

  it.each(['before', 'during'] as const)('ends idempotently %s sampling without destroying borrowed resources', timing => {
    const { body, binding, sample } = createBinding();
    binding.sync({ advanceHistory: true });
    const before = history(binding);

    if (timing === 'before') {
      binding.destroy();
    } else {
      sample.mockImplementation(() => {
        binding.destroy();
      });
    }

    expect(binding.sync({ advanceHistory: true })).toBe(false);
    binding.destroy();
    binding.resetHistory();
    expect(binding.sync({ advanceHistory: true })).toBe(false);
    expect(history(binding)).toEqual(before);
    expect(body.destroyed).toBe(false);
    expect(body.attached).toBe(true);
    expect(body.colliders[0]!.destroyed).toBe(false);
  });
});
