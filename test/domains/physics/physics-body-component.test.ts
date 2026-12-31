import { Scene, SceneDirector, SystemOrder, Time } from '@codexo/exojs';
import { Container } from '@codexo/exojs/rendering';
import { describe, expect, expectTypeOf, it, vi } from 'vitest';

import {
  BoxShape,
  CircleShape,
  DistanceJoint,
  MouseJoint,
  PhysicsBody,
  PhysicsBodyComponent,
  PhysicsWorld,
} from '../../../src/physics/2d/index';
import { createAppStub } from './sceneHarness';

const DT = Time.seconds(1 / 60);

class WorldScene extends Scene {
  public readonly world = new PhysicsWorld();

  public override init(): void {
    this.systems.add(this.world, { order: SystemOrder.Physics });
  }
}

class OtherScene extends Scene {}

const box = (options: ConstructorParameters<typeof PhysicsBody>[0] = {}) => ({ colliders: [{ shape: new BoxShape(10, 10) }], ...options });

/** A director with WorldScene active. */
const worldScene = async () => {
  const { app, errors } = createAppStub();
  const director = new SceneDirector(app, { world: WorldScene, other: OtherScene });

  await director.change(WorldScene);

  return { director, errors, scene: director.currentScene as WorldScene };
};

describe('PhysicsBodyComponent', () => {
  it('creates its body at construction, outside any world', () => {
    const world = new PhysicsWorld();
    const physics = new PhysicsBodyComponent(world, box());

    expect(physics.world).toBe(world);
    expect(physics.body).toBeInstanceOf(PhysicsBody);
    expect(physics.body.attached).toBe(false);
    expectTypeOf(new Container().addComponent(physics)).toEqualTypeOf<PhysicsBodyComponent>();
    expectTypeOf(physics.body).toEqualTypeOf<PhysicsBody>();
  });

  it('joins the world and drives the node while active', async () => {
    const { scene } = await worldScene();
    const node = new Container();
    const physics = node.addComponent(new PhysicsBodyComponent(scene.world, box({ type: 'kinematic' })));

    scene.addChild(node);
    expect(physics.active).toBe(true);
    expect(scene.world.bodies).toContain(physics.body);

    physics.body.setTransform({ x: 40, y: 50 });
    scene.world.fixedUpdate(DT);
    expect([node.x, node.y]).toEqual([40, 50]);
    expect(node.getComponent(PhysicsBodyComponent)).toBe(physics);
    expect(scene.query(PhysicsBodyComponent).size).toBe(1);
  });

  it('samples a node-authoritative sensor before detection and leaves its presentation alone', async () => {
    const { scene } = await worldScene();
    const world = scene.world;
    world.interpolation = true;
    const node = new Container().setPosition(-30, 0);
    const physics = node.addComponent(
      new PhysicsBodyComponent({
        authority: 'node',
        type: 'kinematic',
        colliders: [{ shape: new CircleShape(4), isSensor: true }],
      }),
    );
    world.add(new PhysicsBody({ type: 'static', colliders: [{ shape: new CircleShape(4) }] }));
    const enter = vi.fn();
    world.onSensorEnter.add(enter);
    scene.addChild(node);
    world.fixedUpdate(DT);
    expect(enter).not.toHaveBeenCalled();

    node.setPosition(0, 0);
    world.fixedUpdate(DT);
    expect(enter).toHaveBeenCalledTimes(1);
    expect(physics.body.x).toBe(0);
    node.setPosition(30, 0);
    world.update(DT);
    expect(node.x).toBe(30);
    expect(physics.body.x).toBe(0);

    physics.enabled = false;
    expect(physics.body.attached).toBe(false);
    physics.enabled = true;
    expect(physics.body.x).toBe(30);
  });

  it('places the body at the node on first activation unless a position is given', async () => {
    const { scene } = await worldScene();
    const adopted = new Container();
    const explicit = new Container();

    adopted.setPosition(30, 40);
    explicit.setPosition(30, 40);

    const fromNode = adopted.addComponent(new PhysicsBodyComponent(scene.world, box()));
    const fromOptions = explicit.addComponent(new PhysicsBodyComponent(scene.world, box({ position: { x: 5, y: 6 } })));

    scene.addChild(adopted);
    scene.addChild(explicit);

    expect([fromNode.body.x, fromNode.body.y]).toEqual([30, 40]);
    expect([fromOptions.body.x, fromOptions.body.y]).toEqual([5, 6]);
    expect([explicit.x, explicit.y]).toEqual([5, 6]);
  });

  it('adopts the node rotation on first activation unless an angle is given', async () => {
    const { scene } = await worldScene();
    const adopted = new Container();
    const explicit = new Container();

    adopted.setRotation(30);
    explicit.setRotation(30);

    const fromNode = adopted.addComponent(new PhysicsBodyComponent(scene.world, box()));
    const fromOptions = explicit.addComponent(new PhysicsBodyComponent(scene.world, box({ angle: 0.25 })));

    scene.addChild(adopted);
    scene.addChild(explicit);

    // Node rotation is counter-clockwise degrees, body angle clockwise radians.
    expect(fromNode.body.angle).toBeCloseTo(-Math.PI / 6, 6);
    expect(fromOptions.body.angle).toBe(0.25);
  });

  it('destroys its body with the node', async () => {
    const { scene } = await worldScene();
    const node = new Container();
    const physics = node.addComponent(new PhysicsBodyComponent(scene.world, box()));

    scene.addChild(node);
    node.destroy();

    expect(physics.body.destroyed).toBe(true);
    expect(scene.world.bodies).not.toContain(physics.body);
  });

  it('leaves the world on disable and returns with its state on enable', async () => {
    const { scene } = await worldScene();
    const node = new Container();
    const physics = node.addComponent(new PhysicsBodyComponent(scene.world, box()));

    scene.addChild(node);
    physics.body.linearVelocityX = 120;
    physics.enabled = false;

    expect(physics.body.attached).toBe(false);
    expect(physics.body.destroyed).toBe(false);
    expect(scene.world.bodies).not.toContain(physics.body);

    physics.enabled = true;

    expect(scene.world.bodies).toContain(physics.body);
    expect(physics.body.linearVelocityX).toBe(120);
    expect(physics.body.isSleeping).toBe(false);
  });

  it('keeps its velocity when the node is reparented within the scene', async () => {
    const { scene } = await worldScene();
    const from = new Container();
    const to = new Container();
    const node = new Container();
    const physics = node.addComponent(new PhysicsBodyComponent(scene.world, box()));

    scene.addChild(from);
    scene.addChild(to);
    from.addChild(node);
    physics.body.linearVelocityY = -75;

    const body = physics.body;
    const colliders = [...body.colliders];
    const add = vi.spyOn(scene.world, 'add');
    const remove = vi.spyOn(scene.world, 'remove');
    const bind = vi.spyOn(scene.world, 'bind');

    to.addChild(node);

    expect(node.parent).toBe(to);
    expect(physics.active).toBe(true);
    expect(physics.body).toBe(body);
    expect([...body.colliders]).toEqual(colliders);
    expect(body.attached).toBe(true);
    expect(body.linearVelocityY).toBe(-75);
    expect(add).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
    expect(bind).not.toHaveBeenCalled();

    scene.world.fixedUpdate(DT);
    expect(node.y).toBe(body.y);
  });

  it('leaves the world while its scene is retained and returns on restore', async () => {
    const { director, scene } = await worldScene();
    const node = new Container();
    const physics = node.addComponent(new PhysicsBodyComponent(scene.world, box()));

    scene.addChild(node);
    await director.change(OtherScene, { suspendCurrent: true });

    expect(physics.body.attached).toBe(false);
    expect(physics.body.destroyed).toBe(false);

    await director.restore(WorldScene);

    expect(physics.body.attached).toBe(true);
    expect(scene.world.bodies).toContain(physics.body);
  });

  it('stays in the world while its scene is paused', async () => {
    const { director, scene } = await worldScene();
    const node = new Container();
    const physics = node.addComponent(new PhysicsBodyComponent(scene.world, box()));
    const remove = vi.spyOn(scene.world, 'remove');

    scene.addChild(node);
    director.pause();

    expect(physics.active).toBe(true);
    expect(physics.body.attached).toBe(true);
    expect(remove).not.toHaveBeenCalled();
  });

  it('ends cleanly with a scene that owns the world', async () => {
    const { director, errors, scene } = await worldScene();
    const node = new Container();
    const physics = node.addComponent(new PhysicsBodyComponent(scene.world, box()));

    scene.addChild(node);
    await director.change(OtherScene);

    expect(errors).toEqual([]);
    expect(physics.body.destroyed).toBe(true);
  });

  it('ends cleanly with a scene while a shared world keeps running without the body', async () => {
    const shared = new PhysicsWorld();
    let releaseUnload!: () => void;
    let unloading = false;

    class SlowScene extends Scene {
      public override unload(): Promise<void> {
        unloading = true;

        return new Promise<void>(resolve => {
          releaseUnload = resolve;
        });
      }
    }

    const { app, errors } = createAppStub();
    const director = new SceneDirector(app, { slow: SlowScene, other: OtherScene });

    await director.change(SlowScene);

    const node = new Container();
    const physics = node.addComponent(new PhysicsBodyComponent(shared, box({ type: 'kinematic', position: { x: 10, y: 10 } })));

    director.currentScene!.addChild(node);

    const switching = director.change(OtherScene);

    await vi.waitFor(() => expect(unloading).toBe(true));

    // The scene is still unloading: the body must already be out of the shared world.
    expect(shared.bodies).not.toContain(physics.body);
    expect(shared.queryPoint({ x: 10, y: 10 })).toEqual([]);
    physics.body.setTransform({ x: 99, y: 99 });
    shared.step(DT);
    expect([node.x, node.y]).toEqual([10, 10]);

    releaseUnload();
    await switching;

    expect(errors).toEqual([]);
    expect(physics.body.destroyed).toBe(true);
    expect(() => shared.step(DT)).not.toThrow();
  });

  it('survives its world being destroyed first', async () => {
    const { scene } = await worldScene();
    const node = new Container();
    const physics = node.addComponent(new PhysicsBodyComponent(scene.world, box()));

    scene.addChild(node);
    scene.world.destroy();

    expect(physics.body.destroyed).toBe(true);
    expect(() => node.destroy()).not.toThrow();
  });

  it('destroys a body that never joined a world', () => {
    const world = new PhysicsWorld();
    const add = vi.spyOn(world, 'add');
    const physics = new Container().addComponent(new PhysicsBodyComponent(world, box()));

    physics.destroy();

    expect(physics.body.destroyed).toBe(true);
    expect(physics.body.colliders[0]!.destroyed).toBe(true);
    expect(add).not.toHaveBeenCalled();
  });

  it('does not stay in the world when binding its node fails', async () => {
    const { scene } = await worldScene();
    const node = new Container();
    const physics = node.addComponent(new PhysicsBodyComponent(scene.world, box()));

    node.shearX = 10;

    try {
      scene.addChild(node);
    } catch {
      // The enable failure may be thrown or reported; either way the body must be out.
    }

    expect(physics.active).toBe(false);
    expect(physics.body.attached).toBe(false);
    expect(scene.world.bodies).not.toContain(physics.body);
  });

  it('adopts the node transform on the first activation that succeeds', async () => {
    const { scene } = await worldScene();
    const node = new Container();
    const physics = node.addComponent(new PhysicsBodyComponent(scene.world, box()));

    node.setPosition(10, 10);
    node.shearX = 10;

    try {
      scene.addChild(node);
    } catch {
      // A failed first enable; see the test above.
    }

    node.shearX = 0;
    node.setPosition(50, 60);
    node.setRotation(30);
    physics.enabled = false;
    physics.enabled = true;

    expect(physics.active).toBe(true);
    expect([physics.body.x, physics.body.y]).toEqual([50, 60]);
    expect(physics.body.angle).toBeCloseTo(-Math.PI / 6, 6);
  });

  it('registers joints only while active and releases them on disable', async () => {
    const { scene } = await worldScene();
    const world = scene.world;
    const node = new Container();
    const physics = node.addComponent(new PhysicsBodyComponent(world, box()));
    const other = world.add(new PhysicsBody({ colliders: [{ shape: new CircleShape(5) }] }));
    const distance = new DistanceJoint({ bodyA: physics.body, bodyB: other });
    const mouse = new MouseJoint({ body: physics.body, target: { x: 0, y: 0 } });

    expect(() => world.addJoint(distance)).toThrow(/registered/);
    expect(() => world.addJoint(mouse)).toThrow(/registered/);
    scene.addChild(node);
    world.addJoint(distance);
    world.addJoint(mouse);
    expect(world.joints).toEqual([distance, mouse]);
    physics.enabled = false;
    expect(world.joints).toHaveLength(0);
    physics.enabled = true;
    world.addJoint(distance);
    expect(world.joints).toEqual([distance]);
    node.destroy();
    expect(world.joints).toHaveLength(0);
  });
});
