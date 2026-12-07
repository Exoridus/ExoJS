import { CircleShape, PhysicsBody, PhysicsBodyComponent, PhysicsWorld } from '@codexo/exojs/physics';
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

const createHitWindow = async () => {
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
  const world = scope.systems.add(new PhysicsWorld({ fixedDelta: step }), { order: SystemOrder.Physics });
  const target = world.add(
    new PhysicsBody({ type: 'static', position: { x: 156, y: 42 }, colliders: [{ shape: new CircleShape(20), filter: { category: 2 } }] }),
  );
  const parent = new Container();
  parent.setPosition(120, 80).setRotation(90).setScale(2, 3);
  scope.scene.root.addChild(parent);
  const skeleton = new Skeleton(new SkeletonData({ bones: [{ name: 'root' }, { name: 'tip', parent: 'root', x: 10, y: 4 }] }), {
    clock: 'fixed',
  });
  skeleton.setPosition(5, 7);
  parent.addChild(skeleton);
  const socket = skeleton.attach('tip', null, { x: 2, y: 1 });
  const controller = skeleton.animate({
    states: {
      attack: {
        loop: false,
        clip: new AnimationClip({
          duration: 0.1,
          tracks: {
            'root/x': [
              [0, 0],
              [0.1, 6],
            ],
          },
          events: [
            { time: 0.025, name: 'open' },
            { time: 0.045, name: 'close' },
          ],
        }),
      },
    },
  });

  // The body drives a separate node, through a rigid parent; it never competes with the bone socket for a transform.
  const sensorParent = new Container();
  sensorParent.setPosition(-40, 25).setRotation(-30);
  scope.scene.root.addChild(sensorParent);
  const sensorNode = new Container();
  const sensor = sensorNode.addComponent(
    new PhysicsBodyComponent(world, {
      type: 'kinematic',
      position: { x: 0, y: 0 },
      colliders: [{ shape: new CircleShape(0.25), isSensor: true, filter: { mask: 0 } }],
    }),
  );
  sensorParent.addChild(sensorNode);
  const collider = sensor.body.colliders[0]!;

  let tick = 0;
  let poses = 0;
  const trace: string[] = [];
  const samples: Array<{ tick: number; open: boolean; socket: number[]; body: number[]; node: number[] }> = [];
  const events: Array<{ name: string; tick: number; x: number; y: number }> = [];
  const contacts: Array<{ kind: string; tick: number; sensor: unknown; other: unknown }> = [];
  const collisions = vi.fn();
  skeleton.onPose.add(() => {
    poses++;
  });
  controller.onEvent.add(event => {
    const pose = socket.getWorldTransform();
    trace.push(`${event.name}:${tick}`);
    events.push({ name: event.name, tick, x: pose.x, y: pose.y });
    collider.filter.mask = event.name === 'open' ? 2 : 0;
  });
  world.onSensorEnter.add(event => {
    trace.push(`enter:${tick}`);
    contacts.push({ kind: 'enter', tick, sensor: event.sensor, other: event.other });
  });
  world.onSensorExit.add(event => {
    trace.push(`exit:${tick}`);
    contacts.push({ kind: 'exit', tick, sensor: event.sensor, other: event.other });
  });
  world.onCollisionStart.add(collisions);
  systems._addCoreSystem(animations, { order: SystemOrder.CoreAnimation });
  scope.systems.add(
    {
      fixedUpdate: () => {
        trace.push(`prepare:${tick}`);

        if (sensor.active) {
          const pose = socket.getWorldTransform();
          sensor.body.setTransform(pose, Math.atan2(pose.c, pose.a));
        }
      },
    },
    { before: [world] },
  );
  scope.systems.add(
    {
      fixedUpdate: () => {
        trace.push(`step:${tick}`);
        const pose = socket.getWorldTransform();
        const node = sensorNode.getWorldTransform();
        samples.push({
          tick,
          open: collider.filter.mask !== 0,
          socket: [pose.x, pose.y],
          body: [sensor.body.x, sensor.body.y, sensor.body.angle],
          node: [node.x, node.y],
        });
      },
    },
    { after: [world] },
  );
  await scope.prepare(undefined);
  scope.activate();
  const accumulator = new FixedTimestep(1000 / 60, 6);

  const frame = (delta: number): number => {
    systems._beginFrame();
    scope._beginFrame();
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
    scope._endFrame();
    systems._endFrame();

    return count;
  };

  const dispose = async (): Promise<void> => {
    await scope.destroy();
    systems.destroy();
  };

  return {
    animations,
    scope,
    world,
    skeleton,
    controller,
    sensor,
    target,
    samples,
    events,
    contacts,
    trace,
    collisions,
    errors,
    frame,
    dispose,
    get poses() {
      return poses;
    },
  };
};

describe('fixed-clock skeleton hit windows', () => {
  test.each([
    { rate: 30, steps: [2, 2, 2] },
    { rate: 60, steps: [1, 1, 1, 1, 1, 1] },
    { rate: 120, steps: [0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1] },
  ])('preserves world-space sensor contacts and same-step event order at $rate Hz rendering', async ({ rate, steps }) => {
    const run = await createHitWindow();

    try {
      const counts = Array.from({ length: rate / 10 }, () => run.frame(1 / rate));
      expect(counts).toEqual(steps);
      expect(run.poses).toBe(6);
      expect(run.samples).toHaveLength(6);
      expect(run.samples.map(sample => sample.open)).toEqual([false, true, false, false, false, false]);
      run.samples.forEach((sample, index) => {
        expect(sample.socket[0]).toBeCloseTo(156);
        expect(sample.socket[1]).toBeCloseTo(44 - index * 2);
        expect(sample.body[0]).toBeCloseTo(sample.socket[0]!);
        expect(sample.body[1]).toBeCloseTo(sample.socket[1]!);
        expect(sample.body[2]).toBeCloseTo(-Math.PI / 2);
        expect(sample.node[0]).toBeCloseTo(sample.socket[0]!);
        expect(sample.node[1]).toBeCloseTo(sample.socket[1]!);
      });
      expect(run.sensor.activeWorld).toBe(run.world);
      expect(run.events).toEqual([
        { name: 'open', tick: 2, x: expect.closeTo(156), y: expect.closeTo(42) },
        { name: 'close', tick: 3, x: expect.closeTo(156), y: expect.closeTo(40) },
      ]);
      expect(run.contacts).toEqual(
        ['enter', 'exit'].map((kind, index) => ({
          kind,
          tick: index + 2,
          sensor: run.sensor.body.colliders[0],
          other: run.target.colliders[0],
        })),
      );
      expect(run.trace).toEqual([
        'prepare:1',
        'step:1',
        'open:2',
        'prepare:2',
        'enter:2',
        'step:2',
        'close:3',
        'prepare:3',
        'exit:3',
        'step:3',
        'prepare:4',
        'step:4',
        'prepare:5',
        'step:5',
        'prepare:6',
        'step:6',
      ]);
      expect(run.collisions).not.toHaveBeenCalled();
      expect(run.errors).toEqual([]);
    } finally {
      await run.dispose();
    }
  });

  test('delivers both edges of a short window inside one six-step hitch frame', async () => {
    const run = await createHitWindow();

    try {
      expect(run.frame(0.1)).toBe(6);
      expect(run.poses).toBe(6);
      expect(run.events.map(event => [event.name, event.tick])).toEqual([
        ['open', 2],
        ['close', 3],
      ]);
      expect(run.contacts.map(contact => [contact.kind, contact.tick])).toEqual([
        ['enter', 2],
        ['exit', 3],
      ]);
      expect(run.samples.map(sample => sample.open)).toEqual([false, true, false, false, false, false]);
      expect(run.trace.slice(2, 10)).toEqual(['open:2', 'prepare:2', 'enter:2', 'step:2', 'close:3', 'prepare:3', 'exit:3', 'step:3']);
      expect(run.errors).toEqual([]);
    } finally {
      await run.dispose();
    }
  });

  test('drops excess hitch backlog without replaying animation or contacts in later frames', async () => {
    const run = await createHitWindow();

    try {
      // Fifteen whole steps plus a partial step exceed the application's six-step catch-up cap.
      expect(run.frame(0.255)).toBe(6);
      expect(run.poses).toBe(6);
      expect(run.samples).toHaveLength(6);
      expect(run.events.map(event => [event.name, event.tick])).toEqual([
        ['open', 2],
        ['close', 3],
      ]);
      expect(run.contacts.map(contact => [contact.kind, contact.tick])).toEqual([
        ['enter', 2],
        ['exit', 3],
      ]);
      const trace = [...run.trace];

      expect(run.frame(0.005)).toBe(0);
      expect(run.trace).toEqual(trace);
      expect(run.poses).toBe(6);
      expect(run.frame(step)).toBe(1);
      expect(run.poses).toBe(7);
      expect(run.samples).toHaveLength(7);
      expect(run.samples[6]!.body).toEqual(run.samples[5]!.body);
      expect(run.samples[6]!.open).toBe(false);
      expect(run.events).toHaveLength(2);
      expect(run.contacts).toHaveLength(2);
      expect(run.errors).toEqual([]);
    } finally {
      await run.dispose();
    }
  });

  test('keeps an open hit window and its contacts frozen during scene pause, then closes on the next simulation step', async () => {
    const run = await createHitWindow();

    try {
      run.frame(2 * step);
      expect(run.contacts.map(contact => contact.kind)).toEqual(['enter']);
      expect(run.sensor.active).toBe(true);
      run.scope.pause();
      const trace = [...run.trace];
      expect(run.frame(step / 2)).toBe(0);
      expect(run.frame(step * 1.5)).toBe(2);
      expect(run.trace).toEqual(trace);
      expect(run.poses).toBe(2);
      expect(run.sensor.activeWorld).toBe(run.world);
      expect(run.sensor.body.y).toBeCloseTo(42);

      run.scope.resume();
      run.frame(step);
      expect(run.events.map(event => [event.name, event.tick])).toEqual([
        ['open', 2],
        ['close', 5],
      ]);
      expect(run.contacts.map(contact => [contact.kind, contact.tick])).toEqual([
        ['enter', 2],
        ['exit', 5],
      ]);
      expect(run.sensor.activeWorld).toBe(run.world);
      expect(run.sensor.body.colliders[0]!.filter.mask).toBe(0);
      expect(run.poses).toBe(3);
      expect(run.errors).toEqual([]);
    } finally {
      await run.dispose();
    }
  });

  test('tears down an open window without delivering later animation or contact callbacks', async () => {
    const run = await createHitWindow();

    try {
      run.frame(2 * step);
      expect(run.sensor.activeWorld).toBe(run.world);
      expect(run.contacts.map(contact => contact.kind)).toEqual(['enter']);
      const trace = [...run.trace];

      await run.scope.destroy();
      expect(run.sensor.body.destroyed).toBe(true);
      expect(run.world.destroyed).toBe(true);
      expect(run.skeleton.destroyed).toBe(true);
      expect(run.controller.destroyed).toBe(true);
      expect(run.animations.size).toBe(0);
      run.frame(2 * step);
      expect(run.trace).toEqual(trace);
      expect(run.poses).toBe(2);
      expect(run.errors).toEqual([]);
    } finally {
      await run.dispose();
    }
  });
});
