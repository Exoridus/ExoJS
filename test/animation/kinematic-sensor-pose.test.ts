import {
  BoxShape,
  CircleShape,
  KinematicMovementComponent,
  KinematicSensorBinding,
  PhysicsBody,
  PhysicsBodyComponent,
  PhysicsWorld,
} from '@codexo/exojs/physics';
import { Skeleton, SkeletonData } from '@codexo/exojs/skeleton';

import { AnimationClip, AnimationSystem } from '#animation/index';
import type { Application } from '#core/Application';
import { FixedTimestep } from '#core/FixedTimestep';
import { Scene } from '#core/scene/Scene';
import { SceneScope } from '#core/scene/SceneScope';
import { Signal } from '#core/Signal';
import { SystemOrder } from '#core/SystemOrder';
import { SystemRegistry } from '#core/SystemRegistry';
import { seconds } from '#core/units';
import { Vector } from '#math/Vector';
import { Container } from '#rendering/Container';

const step = seconds(1 / 60);
type Point = [x: number, y: number];
type Pose = [x: number, y: number, angle: number];

const createScope = () => {
  const animations = new AnimationSystem();
  const systems = new SystemRegistry();
  const errors: Error[] = [];
  const onError = new Signal<[Error]>();
  onError.add(error => errors.push(error));
  const app = {
    animations,
    loader: { _releaseScope: vi.fn() },
    interaction: { attachRoot: vi.fn(), detachRoot: vi.fn(), attachUIRoot: vi.fn(), detachUIRoot: vi.fn() },
    onError,
  } as unknown as Application;
  const scope = new SceneScope<void>(app, new Scene());
  systems._addCoreSystem(animations, { order: SystemOrder.CoreAnimation });
  const accumulator = new FixedTimestep(1000 / 60, 6);
  let tick = 0;

  const frame = (delta: number): number => {
    systems._beginFrame();
    scope._beginFrame();

    try {
      systems._preFrame(seconds(delta));
      scope.preFrame(seconds(delta));
      const count = accumulator.advance(delta * 1000);

      for (let index = 0; index < count; index++) {
        tick++;
        systems._fixedUpdate(step);
        scope.fixedUpdate(step);
      }

      systems._update(seconds(delta));
      scope.update(seconds(delta));

      return count;
    } finally {
      scope._endFrame();
      systems._endFrame();
    }
  };

  const activate = async (): Promise<void> => {
    await scope.prepare(undefined);
    scope.activate();
  };

  const dispose = async (): Promise<void> => {
    await scope.destroy();
    systems.destroy();
  };

  return {
    scope,
    animations,
    accumulator,
    errors,
    frame,
    activate,
    dispose,
    get tick() {
      return tick;
    },
  };
};

interface Sample {
  phase: 'pre' | 'post';
  tick: number;
  source: Pose;
  sensor: Pose;
  previousStart: Point;
  previousEnd: Point;
  currentStart: Point;
  currentEnd: Point;
}

const createRig = async (mirror: number, interpolation = true) => {
  const run = createScope();
  const world = run.scope.systems.add(
    new PhysicsWorld({ fixedDelta: step, interpolation, frameAlphaSource: () => run.accumulator.alpha }),
    { order: SystemOrder.Physics },
  );
  const sourceBody = world.add(
    new PhysicsBody({
      type: 'kinematic',
      position: { x: 100, y: 80 },
      angle: Math.PI / 6,
      colliders: [{ shape: new BoxShape(4, 4), filter: { mask: 0 } }],
    }),
  );
  sourceBody.linearVelocityX = 120;
  sourceBody.linearVelocityY = 60;
  sourceBody.angularVelocity = 0.6;
  const actor = new Container();
  run.scope.scene.addChild(actor);
  const actorPresentation = world.bind(sourceBody, actor);
  const group = new Container()
    .setPosition(5, 7)
    .setRotation(90)
    .setScale(mirror * 2, 3);
  actor.addChild(group);
  const skeleton = new Skeleton(new SkeletonData({ bones: [{ name: 'root' }, { name: 'tip', parent: 'root', x: 10 }] }), {
    clock: 'fixed',
  });
  skeleton.setPosition(3, 4);
  group.addChild(skeleton);
  const hand = skeleton.attach('root');
  const tip = skeleton.attach('tip');
  const controller = skeleton.animate({
    states: {
      swing: new AnimationClip({
        duration: 1,
        tracks: {
          'root/x': [
            [0, 0],
            [1, 60],
          ],
          'root/rotation': [
            [0, 0],
            [1, 60],
          ],
        },
        events: [
          { time: 0.025, name: 'open' },
          { time: 0.045, name: 'close' },
        ],
      }),
    },
  });
  const shape = new BoxShape(10, 2);
  const sensor = world.add(new PhysicsBody({ type: 'kinematic', colliders: [{ shape, isSensor: true, filter: { mask: 0 } }] }));
  const sensorParent = new Container().setPosition(-40, 25).setRotation(-30);
  const sensorNode = new Container();
  run.scope.scene.addChild(sensorParent);
  sensorParent.addChild(sensorNode);
  const sensorPresentation = world.bind(sensor, sensorNode);
  const target = world.add(new PhysicsBody({ type: 'static', colliders: [{ shape: new CircleShape(1000), filter: { category: 2 } }] }));
  const sample = vi.fn((start: Vector, end: Vector): void => {
    start.set(0, 0).transform(hand.getWorldTransform());
    end.set(0, 0).transform(tip.getWorldTransform());
  });
  const binding = run.scope.scene.track(new KinematicSensorBinding({ body: sensor, source: { sample } }));
  const samples: Sample[] = [];
  const trace: string[] = [];
  const staleDisplayPoses: Array<[displayX: number, simulationX: number]> = [];
  let poses = 0;

  const record = (phase: Sample['phase']): void => {
    samples.push({
      phase,
      tick: run.tick,
      source: [sourceBody.x, sourceBody.y, sourceBody.angle],
      sensor: [sensor.x, sensor.y, sensor.angle],
      previousStart: [binding.previousStart.x, binding.previousStart.y],
      previousEnd: [binding.previousEnd.x, binding.previousEnd.y],
      currentStart: [binding.currentStart.x, binding.currentStart.y],
      currentEnd: [binding.currentEnd.x, binding.currentEnd.y],
    });
  };

  skeleton.onPose.add(() => {
    poses++;
    skeleton.bone('root').y = 2;
    trace.push(`pose:${run.tick}`);
  });
  controller.onEvent.add(event => {
    trace.push(`${event.name}:${run.tick}`);
    sensor.colliders[0]!.filter.mask = event.name === 'open' ? 2 : 0;
  });
  world.onSensorEnter.add(event => {
    expect(event.sensor).toBe(sensor.colliders[0]);
    expect(event.other).toBe(target.colliders[0]);
    trace.push(`enter:${run.tick}`);
  });
  world.onSensorExit.add(() => {
    trace.push(`exit:${run.tick}`);
  });
  const collisions = vi.fn();
  world.onCollisionStart.add(collisions);
  run.scope.systems.add(
    {
      fixedUpdate(): void {
        staleDisplayPoses.push([actor.x, sourceBody.x]);
        // Restore the existing binding's authoritative simulation pose before
        // sampling children. Render interpolation must not drive sensor motion.
        actorPresentation.sync();
        binding.sync({ advanceHistory: true });
        trace.push(`pre:${run.tick}`);
        record('pre');
      },
    },
    { before: [world] },
  );
  run.scope.systems.add(
    {
      fixedUpdate(): void {
        actorPresentation.sync();
        binding.sync({ advanceHistory: false });
        sensorPresentation.sync();
        trace.push(`post:${run.tick}`);
        record('post');
      },
    },
    { after: [world] },
  );
  await run.activate();

  return {
    ...run,
    world,
    actor,
    sourceBody,
    skeleton,
    controller,
    sensor,
    sensorNode,
    shape,
    binding,
    sample,
    samples,
    trace,
    staleDisplayPoses,
    collisions,
    get poses() {
      return poses;
    },
  };
};

// Independent analytic world placement: bone -> translated skeleton ->
// reflected/nonuniformly scaled, 90-degree parent -> simulated actor pose.
const expectedEndpoints = (tick: number, source: Pose, mirror: number): [Point, Point] => {
  const angle = (tick * Math.PI) / 180;
  const place = (x: number, y: number): Point => [
    source[0] + Math.cos(source[2]) * x - Math.sin(source[2]) * y,
    source[1] + Math.sin(source[2]) * x + Math.cos(source[2]) * y,
  ];

  return [place(23, 7 - mirror * 2 * (tick + 3)), place(23 - 30 * Math.sin(angle), 7 - mirror * 2 * (tick + 3 + 10 * Math.cos(angle)))];
};

const closePoint = (actual: Point, expected: Point): void => {
  expect(actual[0]).toBeCloseTo(expected[0], 8);
  expect(actual[1]).toBeCloseTo(expected[1], 8);
};

describe('kinematic sensor poses from fixed-clock skeletons', () => {
  test.each([
    { mirror: -1, rate: 30, interpolation: true },
    { mirror: -1, rate: 60, interpolation: true },
    { mirror: -1, rate: 120, interpolation: true },
    { mirror: 1, rate: 60, interpolation: true },
    { mirror: -1, rate: 60, interpolation: false },
  ])(
    'preserves final world poses and two-phase history at $rate Hz (mirror=$mirror, interpolation=$interpolation)',
    async ({ mirror, rate, interpolation }) => {
      const run = await createRig(mirror, interpolation);

      try {
        for (let index = 0; index < rate / 10; index++) {
          run.frame(1 / rate);
        }

        expect(run.poses).toBe(6);
        expect(run.sample).toHaveBeenCalledTimes(12);
        expect(run.samples).toHaveLength(12);

        for (let index = 0; index < 6; index++) {
          const pre = run.samples[index * 2]!;
          const post = run.samples[index * 2 + 1]!;
          const expectedPre = expectedEndpoints(index + 1, pre.source, mirror);
          const expectedPost = expectedEndpoints(index + 1, post.source, mirror);
          closePoint(pre.currentStart, expectedPre[0]);
          closePoint(pre.currentEnd, expectedPre[1]);
          closePoint(post.currentStart, expectedPost[0]);
          closePoint(post.currentEnd, expectedPost[1]);
          closePoint(
            [post.sensor[0], post.sensor[1]],
            [(expectedPost[0][0] + expectedPost[1][0]) / 2, (expectedPost[0][1] + expectedPost[1][1]) / 2],
          );
          expect(post.sensor[2]).toBeCloseTo(
            Math.atan2(expectedPost[1][1] - expectedPost[0][1], expectedPost[1][0] - expectedPost[0][0]),
            8,
          );
          closePoint(pre.previousStart, index === 0 ? pre.currentStart : run.samples[index * 2 - 1]!.currentStart);
          closePoint(pre.previousEnd, index === 0 ? pre.currentEnd : run.samples[index * 2 - 1]!.currentEnd);
          closePoint(post.previousStart, pre.previousStart);
          closePoint(post.previousEnd, pre.previousEnd);
          expect(pre.source[0]).toBeCloseTo(100 + index * 2, 8);
          expect(post.source[0]).toBeCloseTo(102 + index * 2, 8);
        }

        expect(run.trace.filter(value => /^(open|close|enter|exit):/.test(value))).toEqual(['open:2', 'enter:2', 'close:3', 'exit:3']);
        expect(run.trace.slice(3, 8)).toEqual(['pose:2', 'open:2', 'pre:2', 'enter:2', 'post:2']);
        expect([run.sensor.linearVelocityX, run.sensor.linearVelocityY, run.sensor.angularVelocity]).toEqual([0, 0, 0]);
        expect([run.shape.width, run.shape.height]).toEqual([10, 2]);
        const displayedSensor = run.sensorNode.getWorldTransform();
        closePoint([displayedSensor.x, displayedSensor.y], [run.sensor.x, run.sensor.y]);
        expect(run.skeleton.bone('root').rotation).toBeCloseTo(6, 8);

        if (interpolation) {
          expect(run.staleDisplayPoses.some(([display, simulation]) => Math.abs(display - simulation) > 0.5)).toBe(true);
        }

        expect(run.collisions).not.toHaveBeenCalled();
        expect(run.errors).toEqual([]);
      } finally {
        await run.dispose();
      }

      expect(run.sensor.destroyed).toBe(true);
      expect(run.binding.sync({ advanceHistory: true })).toBe(false);
    },
  );

  test('advances history once for each fixed step in a six-step hitch', async () => {
    const run = await createRig(-1);

    try {
      expect(run.frame(0.1)).toBe(6);
      expect(run.poses).toBe(6);
      expect(run.samples.filter(sample => sample.phase === 'pre').map(sample => sample.tick)).toEqual([1, 2, 3, 4, 5, 6]);

      for (let index = 1; index < 6; index++) {
        closePoint(run.samples[index * 2 + 1]!.previousEnd, run.samples[index * 2 - 1]!.currentEnd);
      }

      const count = run.sample.mock.calls.length;
      expect(run.frame(0)).toBe(0);
      expect(run.sample).toHaveBeenCalledTimes(count);
      expect(run.errors).toEqual([]);
    } finally {
      await run.dispose();
    }
  });
});

const createComponent = async () => {
  const run = createScope();
  const world = run.scope.systems.add(new PhysicsWorld({ fixedDelta: step }), { order: SystemOrder.Physics });
  const node = new Container();
  const physics = node.addComponent(
    new PhysicsBodyComponent(world, { type: 'kinematic', colliders: [{ shape: new BoxShape(10, 2), isSensor: true }] }),
  );
  run.scope.scene.addChild(node);
  const start = new Vector(10, 20);
  const end = new Vector(20, 20);
  const sample = vi.fn((from: Vector, to: Vector): void => {
    from.copy(start);
    to.copy(end);
  });
  const binding = run.scope.scene.track(new KinematicSensorBinding({ body: physics.body, source: { sample } }));
  run.scope.systems.add(
    {
      fixedUpdate(): void {
        binding.sync({ advanceHistory: true });
      },
    },
    { before: [world] },
  );
  await run.activate();

  return { ...run, world, node, physics, start, end, sample, binding };
};

describe('kinematic sensor binding ownership', () => {
  test('skips an actually disabled component and permits explicit history reset after reactivation', async () => {
    const run = await createComponent();

    try {
      run.frame(1 / 60);
      expect(run.physics.body.attached).toBe(true);
      run.physics.enabled = false;
      run.start.set(100, 200);
      run.end.set(110, 200);
      run.frame(1 / 60);
      expect(run.physics.body.attached).toBe(false);
      expect(run.sample).toHaveBeenCalledTimes(1);
      closePoint([run.binding.currentEnd.x, run.binding.currentEnd.y], [20, 20]);
      run.physics.enabled = true;
      expect(run.binding.sync({ advanceHistory: false })).toBe(true);
      run.binding.resetHistory();
      run.frame(1 / 60);
      closePoint([run.binding.previousEnd.x, run.binding.previousEnd.y], [110, 200]);
      expect(run.errors).toEqual([]);
    } finally {
      await run.dispose();
    }

    expect(run.physics.body.destroyed).toBe(true);
    expect(run.binding.sync({ advanceHistory: true })).toBe(false);
  });

  test('retains a component-owned sensor with its scene, freezes while paused and releases it at teardown', async () => {
    const run = await createComponent();

    try {
      run.frame(1 / 60);
      run.scope.pause();
      run.frame(1 / 60);
      expect(run.sample).toHaveBeenCalledTimes(1);
      expect(run.physics.body.attached).toBe(true);
      run.scope.resume();
      run.scope.suspend();
      expect(run.physics.body.attached).toBe(false);
      expect(run.binding.sync({ advanceHistory: true })).toBe(false);
      run.frame(1 / 60);
      expect(run.sample).toHaveBeenCalledTimes(1);
      run.scope.restore();
      expect(run.physics.body.attached).toBe(true);
      run.binding.sync({ advanceHistory: false });
      run.binding.resetHistory();
      run.frame(1 / 60);
      expect(run.sample).toHaveBeenCalledTimes(3);
      expect(run.errors).toEqual([]);
    } finally {
      await run.dispose();
    }

    const count = run.sample.mock.calls.length;
    expect(run.physics.body.destroyed).toBe(true);
    expect(run.binding.sync({ advanceHistory: true })).toBe(false);
    expect(run.sample).toHaveBeenCalledTimes(count);
  });

  test('refuses a concurrently active native movement component and resumes when it is disabled', async () => {
    const run = await createComponent();

    try {
      const movement = run.node.addComponent(new KinematicMovementComponent(run.physics, { maxSpeed: 60 }));
      expect(movement.active).toBe(true);
      expect(() => run.binding.sync({ advanceHistory: true })).toThrow(/KinematicMovementComponent/);
      expect(run.sample).not.toHaveBeenCalled();
      movement.enabled = false;
      expect(run.binding.sync({ advanceHistory: true })).toBe(true);
      expect(run.errors).toEqual([]);
    } finally {
      await run.dispose();
    }
  });
});
