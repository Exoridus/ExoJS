import { CircleShape, PhysicsBody, PhysicsWorld } from '@codexo/exojs/physics';
import { Skeleton, SkeletonData } from '@codexo/exojs/skeleton';

import { AnimationClip, AnimationController, AnimationSystem } from '#animation/index';
import type { Application } from '#core/Application';
import { FixedTimestep } from '#core/FixedTimestep';
import { Scene } from '#core/scene/Scene';
import { SceneScope } from '#core/scene/SceneScope';
import { Signal } from '#core/Signal';
import { SystemOrder } from '#core/SystemOrder';
import { SystemRegistry } from '#core/SystemRegistry';
import { seconds } from '#core/units';

const step = seconds(1 / 60);

const run = async (rate: number, clock: 'frame' | 'fixed') => {
  const animations = new AnimationSystem();
  const systems = new SystemRegistry();
  const app = {
    animations,
    loader: { _releaseScope: vi.fn() },
    interaction: { attachRoot: vi.fn(), detachRoot: vi.fn(), attachUIRoot: vi.fn(), detachUIRoot: vi.fn() },
    onError: new Signal<[Error]>(),
  } as unknown as Application;
  const scene = new Scene();
  const scope = new SceneScope<void>(app, scene);
  const data = new SkeletonData({ bones: [{ name: 'head' }, { name: 'tip', parent: 'head', x: 10 }] });
  const skeleton = new Skeleton(data, { clock });
  const socket = skeleton.attach('tip');
  const attack = new AnimationClip({
    duration: 1,
    tracks: {
      'head/rotation': [
        [0, 0],
        [1, 60],
      ],
    },
    events: [{ time: 0.025, name: 'hit' }],
  });
  const controller = skeleton.animate({ states: { attack } });
  const world = new PhysicsWorld({ fixedDelta: step });
  const body = world.add(new PhysicsBody({ type: 'kinematic', colliders: [{ shape: new CircleShape(1), isSensor: true }] }));
  const samples: Array<{ rotation: number; x: number; y: number }> = [];
  const events: Array<{ tick: number; rotation: number }> = [];
  let poses = 0;

  skeleton.onPose.add(() => {
    poses++;
  });
  controller.onEvent.add(() => {
    events.push({ tick: samples.length, rotation: skeleton.bone('head').rotation });
  });
  scene.root.addChild(skeleton);
  systems._addCoreSystem(animations, { order: SystemOrder.CoreAnimation });
  scope.systems.add({
    fixedUpdate: () => {
      body.setTransform({ x: socket.x, y: socket.y });
    },
  });
  scope.systems.add(world, { order: SystemOrder.Physics });
  scope.systems.add(
    {
      fixedUpdate: () => {
        samples.push({ rotation: skeleton.bone('head').rotation, x: body.x, y: body.y });
      },
    },
    { order: SystemOrder.Physics + 1 },
  );
  await scope.prepare(undefined);
  scope.activate();
  const accumulator = new FixedTimestep(1000 / 60, 6);

  for (let frame = 0; frame < rate / 10; frame++) {
    systems._beginFrame();
    scope._beginFrame();
    systems._preFrame(seconds(1 / rate));
    scope.preFrame(seconds(1 / rate));
    const steps = accumulator.advance(1000 / rate);

    for (let i = 0; i < steps; i++) {
      systems._fixedUpdate(step);
      scope.fixedUpdate(step);
    }

    scope._endFrame();
    systems._endFrame();
  }

  skeleton.destroy();
  animations.destroy();
  world.destroy();

  return { samples, events, poses };
};

describe('fixed-clock animation', () => {
  test.each([30, 60, 120])('evaluates once per simulation step at %s Hz rendering before physics', async rate => {
    const { samples, events, poses } = await run(rate, 'fixed');

    expect(samples).toHaveLength(6);
    expect(poses).toBe(6);
    expect(events).toHaveLength(1);
    expect(events[0]!.tick).toBe(1);
    expect(events[0]!.rotation).toBeCloseTo(2);
    samples.forEach((sample, index) => {
      const rotation = index + 1;

      expect(sample.rotation).toBeCloseTo(rotation);
      expect(sample.x).toBeCloseTo(10 * Math.cos((rotation * Math.PI) / 180));
      expect(sample.y).toBeCloseTo(-10 * Math.sin((rotation * Math.PI) / 180));
    });
  });

  test('the frame clock remains unchanged by default', async () => {
    const { samples, poses } = await run(30, 'frame');

    expect(poses).toBe(3);
    expect(samples.map(sample => Math.round(sample.rotation))).toEqual([2, 2, 4, 4, 6, 6]);
  });

  test('rejects a controller clock that disagrees with its skeleton finalizer', () => {
    const skeleton = new Skeleton(new SkeletonData({ bones: [{ name: 'root' }] }), { clock: 'fixed' });
    const controller = new AnimationController({ target: skeleton, clock: 'frame', states: { idle: new AnimationClip({}) } });

    expect(() => controller.evaluate()).toThrow(/clock must match/);
    skeleton.destroy();
  });
});
