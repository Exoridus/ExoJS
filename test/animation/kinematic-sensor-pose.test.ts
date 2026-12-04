import { BoxShape, CircleShape, KinematicMovementComponent, PhysicsBody, PhysicsBodyComponent, PhysicsWorld } from '@codexo/exojs/physics';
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
  world.bind(sourceBody, actor);
  const group = new Container()
    .setPosition(5, 7)
    .setRotation(90)
    .setScale(mirror * 2, 3);
  actor.addChild(group);
  const skeleton = new Skeleton(new SkeletonData({ bones: [{ name: 'root' }] }), { clock: 'fixed' });
  skeleton.setPosition(3, 4);
  group.addChild(skeleton);
  const socket = skeleton.attach('root', null, { x: 5 });
  const shape = new BoxShape(10, 2);
  const physics = socket.addComponent(
    new PhysicsBodyComponent({ authority: 'node', type: 'kinematic', colliders: [{ shape, isSensor: true, filter: { mask: 0 } }] }),
  );
  const target = world.add(new PhysicsBody({ type: 'static', colliders: [{ shape: new CircleShape(1000), filter: { category: 2 } }] }));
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
  const sensor = physics.body;
  const trace: string[] = [];
  const poses: Array<{ tick: number; before: Pose; sensor: Pose }> = [];
  let before: Pose = [0, 0, 0];
  let interpolationObserved = false;

  skeleton.onPose.add(() => {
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
        before = [sourceBody.x, sourceBody.y, sourceBody.angle];
        interpolationObserved ||= Math.abs(actor.x - sourceBody.x) > 0.5;
        trace.push(`pre:${run.tick}`);
      },
    },
    { before: [world] },
  );
  run.scope.systems.add(
    {
      fixedUpdate(): void {
        poses.push({ tick: run.tick, before, sensor: [sensor.x, sensor.y, sensor.angle] });
        trace.push(`post:${run.tick}`);
      },
    },
    { after: [world] },
  );
  await run.activate();

  return {
    ...run,
    world,
    sensor,
    shape,
    physics,
    socket,
    poses,
    trace,
    collisions,
    get interpolationObserved() {
      return interpolationObserved;
    },
  };
};

// Independent transform reference: bone, translated skeleton, scaled and
// rotated parent, current simulated actor pose.
const expectedEndpoints = (tick: number, source: Pose, mirror: number): [Point, Point] => {
  const angle = (tick * Math.PI) / 180;
  const place = (x: number, y: number): Point => [
    source[0] + Math.cos(source[2]) * x - Math.sin(source[2]) * y,
    source[1] + Math.sin(source[2]) * x + Math.cos(source[2]) * y,
  ];

  return [place(23, 7 - mirror * 2 * (tick + 3)), place(23 - 30 * Math.sin(angle), 7 - mirror * 2 * (tick + 3 + 10 * Math.cos(angle)))];
};

describe('kinematic sensor poses from fixed-clock skeletons', () => {
  test.each([
    { mirror: -1, rate: 10, interpolation: true },
    { mirror: -1, rate: 30, interpolation: true },
    { mirror: -1, rate: 60, interpolation: true },
    { mirror: -1, rate: 120, interpolation: true },
    { mirror: 1, rate: 60, interpolation: true },
    { mirror: -1, rate: 60, interpolation: false },
  ])(
    'samples the final socket against the simulated ancestor at $rate Hz (mirror=$mirror, interpolation=$interpolation)',
    async ({ mirror, rate, interpolation }) => {
      const run = await createRig(mirror, interpolation);

      try {
        for (let index = 0; index < rate / 10; index++) {
          run.frame(1 / rate);
        }

        expect(run.poses.map(pose => pose.tick)).toEqual([1, 2, 3, 4, 5, 6]);

        for (const { tick, before, sensor } of run.poses) {
          expect(before[0]).toBeCloseTo(100 + (tick - 1) * 2, 8);
          const [start, end] = expectedEndpoints(tick, before, mirror);
          expect(sensor[0]).toBeCloseTo((start[0] + end[0]) / 2, 8);
          expect(sensor[1]).toBeCloseTo((start[1] + end[1]) / 2, 8);
          expect(sensor[2]).toBeCloseTo(Math.atan2(end[1] - start[1], end[0] - start[0]), 8);
        }

        expect(run.trace.filter(value => /^(open|close|enter|exit):/.test(value))).toEqual(['open:2', 'enter:2', 'close:3', 'exit:3']);
        expect(run.trace.slice(3, 8)).toEqual(['pose:2', 'open:2', 'pre:2', 'enter:2', 'post:2']);
        expect(run.frame(0)).toBe(0);
        expect(run.poses).toHaveLength(6);
        expect([run.sensor.linearVelocityX, run.sensor.linearVelocityY, run.sensor.angularVelocity]).toEqual([0, 0, 0]);
        expect([run.shape.width, run.shape.height]).toEqual([10, 2]);

        if (interpolation && rate !== 10) {
          expect(run.interpolationObserved).toBe(true);
        }

        expect(run.collisions).not.toHaveBeenCalled();
        expect(run.errors).toEqual([]);
      } finally {
        await run.dispose();
      }

      expect(run.sensor.destroyed).toBe(true);
    },
  );

  test('follows scene pause and retention without losing component ownership', async () => {
    const run = await createRig(1);

    try {
      run.frame(1 / 60);
      run.scope.pause();
      run.frame(1 / 60);
      expect(run.poses).toHaveLength(1);
      expect(run.sensor.attached).toBe(true);
      run.scope.resume();
      run.scope.suspend();
      expect(run.sensor.attached).toBe(false);
      run.frame(1 / 60);
      expect(run.poses).toHaveLength(1);
      run.scope.restore();
      expect(run.sensor.attached).toBe(true);
      run.frame(1 / 60);
      expect(run.poses).toHaveLength(2);
      expect(run.errors).toEqual([]);
    } finally {
      await run.dispose();
    }

    expect(run.sensor.destroyed).toBe(true);
  });

  test('rejects native movement ownership while the node owns the body pose', async () => {
    const run = await createRig(1);

    try {
      const movement = run.socket.addComponent(new KinematicMovementComponent(run.physics, { maxSpeed: 60 }));
      expect(movement.active).toBe(false);
      expect(run.errors.map(error => error.message)).toEqual([expect.stringContaining('the node already owns the body pose')]);
      expect(run.frame(1 / 60)).toBe(1);
      expect(run.poses).toHaveLength(1);
    } finally {
      await run.dispose();
    }
  });
});
