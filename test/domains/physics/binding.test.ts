import { logger, type SceneNode } from '@codexo/exojs';
import { Vector } from '@codexo/exojs/math';
import { Container, Drawable } from '@codexo/exojs/rendering';
import { describe, expect, it, vi } from 'vitest';

import { NativePhysicsBackend } from '../../../src/physics/2d/backend/NativePhysicsBackend';
import { BindingRegistry } from '../../../src/physics/2d/binding/BindingRegistry';
import { Collider } from '../../../src/physics/2d/Collider';
import { BoxShape, PhysicsBody, PhysicsWorld } from '../../../src/physics/2d/index';

interface FakeNode {
  shearX: number;
  shearY: number;
  x: number;
  y: number;
  rotation: number;
  setPosition(x: number, y: number): FakeNode;
  setRotation(degrees: number): FakeNode;
}

const fakeNode = (shearX = 0, shearY = 0): FakeNode => ({
  shearX,
  shearY,
  x: 0,
  y: 0,
  rotation: 0,
  setPosition(x: number, y: number) {
    this.x = x;
    this.y = y;

    return this;
  },
  setRotation(degrees: number) {
    this.rotation = degrees;

    return this;
  },
});

describe('SceneNode binding', () => {
  it('initializes a node-driven sensor against its simulated ancestor before the first step', () => {
    const world = new PhysicsWorld({ interpolation: true });
    const actor = new Container();
    const sensor = new Container().setPosition(5, 0);
    actor.addChild(sensor);
    const parentBody = world.add(new PhysicsBody({ type: 'kinematic' }));
    world.bind(parentBody, actor);
    parentBody.linearVelocityX = 120;
    world.step(1 / 60);
    world.interpolate(0);
    expect(actor.x).toBe(0);
    expect(parentBody.x).toBeCloseTo(2);
    const sensorBody = world.add(new PhysicsBody({ type: 'kinematic', colliders: [{ shape: new BoxShape(10, 10), isSensor: true }] }));

    world.bind(sensorBody, sensor, { authority: 'node' });
    expect(sensorBody.x).toBeCloseTo(7);
  });

  it('refuses to advance the world recursively while reading a node pose', () => {
    const world = new PhysicsWorld();
    let onRead: (() => void) | undefined;

    class SensorNode extends Container {
      public override getWorldTransform() {
        const callback = onRead;
        onRead = undefined;
        callback?.();

        return super.getWorldTransform();
      }
    }

    const node = new SensorNode();
    const body = world.add(new PhysicsBody({ type: 'kinematic', colliders: [{ shape: new BoxShape(10, 10), isSensor: true }] }));
    world.bind(body, node, { authority: 'node' });
    onRead = () => world.step(1 / 60);

    expect(() => world.step(1 / 60)).toThrow(/node pose/);
    node.setPosition(10, 10);
    world.step(1 / 60);
    expect(body.x).toBe(10);
  });

  it('ends a replaced node-authoritative link even when the caller holds its handle', () => {
    const world = new PhysicsWorld();
    const source = new Container().setPosition(5, 0);
    const replacement = new Container().setPosition(10, 0);
    const sensorBody = world.add(new PhysicsBody({ type: 'kinematic', colliders: [{ shape: new BoxShape(10, 10), isSensor: true }] }));
    const link = world.bind(sensorBody, source, { authority: 'node' });
    world.bind(sensorBody, replacement, { authority: 'node' });

    source.setPosition(30, 0);
    link.sync();
    expect(sensorBody.x).toBe(10);
  });

  it('does not publish an invalidated node pose after the origin getter', () => {
    const world = new PhysicsWorld();
    let onOriginRead: (() => void) | undefined;

    class SensorNode extends Container {
      private _originReady = false;

      public override getWorldTransform() {
        const transform = super.getWorldTransform();
        this._originReady = onOriginRead !== undefined;

        return transform;
      }

      public override get origin() {
        if (this._originReady) {
          this._originReady = false;
          const callback = onOriginRead;
          onOriginRead = undefined;
          callback?.();
        }

        return super.origin;
      }
    }

    const node = new SensorNode();
    const replacement = new Container().setPosition(10, 0);
    const body = world.add(new PhysicsBody({ type: 'kinematic', colliders: [{ shape: new BoxShape(10, 10), isSensor: true }] }));
    const link = world.bind(body, node, { authority: 'node' });
    node.setPosition(5, 0);
    onOriginRead = () => world.bind(body, replacement, { authority: 'node' });

    link.sync();
    expect(body.x).toBe(10);
  });

  it('writes the body position onto the node on bind and after each step', () => {
    const world = new PhysicsWorld();
    const body = world.add(
      new PhysicsBody({ type: 'kinematic', position: { x: 10, y: 20 }, colliders: [{ shape: new BoxShape(10, 10) }] }),
    );
    const node = fakeNode();

    world.bind(body, node as unknown as SceneNode);
    expect(node.x).toBe(10);
    expect(node.y).toBe(20);

    body.setTransform({ x: 33, y: 44 });
    world.step(1 / 60);
    expect(node.x).toBe(33);
    expect(node.y).toBe(44);
  });

  it('writes the body rotation as the counter-rotating degrees a SceneNode expects', () => {
    const world = new PhysicsWorld();
    const body = world.add(
      new PhysicsBody({ type: 'kinematic', position: { x: 0, y: 0 }, angle: Math.PI / 2, colliders: [{ shape: new BoxShape(10, 10) }] }),
    );
    const node = fakeNode();

    world.bind(body, node as unknown as SceneNode);

    expect(node.rotation).toBeCloseTo(-90, 6);

    body.setTransform({ x: 0, y: 0 }, Math.PI);
    world.step(1 / 60);

    expect(node.rotation).toBeCloseTo(-180, 6);
  });

  it("renders the bound node where the body's colliders are", () => {
    const world = new PhysicsWorld();
    const angle = Math.PI / 6;
    const body = world.add(
      new PhysicsBody({ type: 'kinematic', position: { x: 50, y: 20 }, angle, colliders: [{ shape: new BoxShape(10, 10) }] }),
    );
    const node = new Drawable();

    world.bind(body, node);

    const rendered = new Vector(100, 0).transform(node.getGlobalTransform());

    expect(rendered.x).toBeCloseTo(50 + Math.cos(angle) * 100, 4);
    expect(rendered.y).toBeCloseTo(20 + Math.sin(angle) * 100, 4);

    node.destroy();
  });

  it('rejects binding a node with non-zero shear', () => {
    const world = new PhysicsWorld();
    const body = world.add(new PhysicsBody({ type: 'kinematic', position: { x: 0, y: 0 }, colliders: [{ shape: new BoxShape(10, 10) }] }));

    expect(() => world.bind(body, fakeNode(15, 0) as unknown as SceneNode)).toThrow();
  });

  it('stops tracking after unbind', () => {
    const world = new PhysicsWorld();
    const body = world.add(new PhysicsBody({ type: 'kinematic', position: { x: 0, y: 0 }, colliders: [{ shape: new BoxShape(10, 10) }] }));
    const node = fakeNode();

    world.bind(body, node as unknown as SceneNode);
    world.unbind(body);

    body.setTransform({ x: 99, y: 99 });
    world.step(1 / 60);
    expect(node.x).toBe(0);
    expect(node.y).toBe(0);
  });
});

describe('SceneNode binding: parent transforms', () => {
  const makeBody = (): PhysicsBody =>
    new PhysicsBody({ type: 'kinematic', position: { x: 7, y: 9 }, colliders: [{ shape: new BoxShape(10, 10) }] });

  it('rejects a non-rigid parent without installing a binding', () => {
    const registry = new BindingRegistry();
    const parent = new Container();
    const node = new Drawable();
    parent.setScale(2, 1);
    parent.addChild(node);

    expect(() => registry.bind(makeBody(), node)).toThrow(/rigid/);
    expect(registry.size).toBe(0);
    parent.destroy();
  });

  it('skips presentation while the parent transform is unsupported and recovers when it is repaired', () => {
    const registry = new BindingRegistry();
    const parent = new Container();
    const node = new Drawable();
    parent.addChild(node);
    const body = makeBody();
    registry.bind(body, node);

    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    parent.setScale(-1, 1);
    body.setTransform({ x: 20, y: 30 });
    registry.sync();
    registry.sync();
    expect(warn).toHaveBeenCalledTimes(1);
    expect([node.x, node.y]).toEqual([7, 9]);
    parent.setScale(1);
    registry.sync();
    expect([node.x, node.y]).toEqual([20, 30]);
    warn.mockRestore();
    parent.destroy();
  });

  it.each([false, true])('syncs a bound ancestor first (interpolation: %s)', interpolation => {
    const world = new PhysicsWorld({ interpolation });
    const parent = new Container();
    const middle = new Container();
    const child = new Drawable();
    parent.addChild(middle);
    middle.addChild(child);
    const childBody = world.attach(child, { type: 'kinematic', shape: new BoxShape(10, 10), position: { x: 100, y: 0 } });
    const parentBody = world.attach(parent, { type: 'kinematic', shape: new BoxShape(10, 10) });
    parentBody.linearVelocityX = 600;

    world.step(1 / 60);

    if (interpolation) {
      world.interpolate(0.5);
    }

    expect(parent.x).toBeCloseTo(interpolation ? 5 : 10);
    expect(child.getWorldTransform().x).toBeCloseTo(100);
    expect(() => world.bind(parentBody, child)).toThrow(/already bound/);
    expect(childBody.x).toBeCloseTo(100);
    world.destroy();
    parent.destroy();
  });

  it.each(['destroy', 'unbind'] as const)('skips a child invalidated by its ancestor setter (%s)', action => {
    const registry = new BindingRegistry();
    const parent = new Container();
    const child = new Drawable();
    const childBody = makeBody();
    parent.addChild(child);
    registry.bind(childBody, child);
    registry.bind(makeBody(), parent);

    const writeChild = vi.spyOn(child, 'setPosition');
    const setParentPosition = parent.setPosition.bind(parent);
    vi.spyOn(parent, 'setPosition').mockImplementationOnce((x, y) => {
      setParentPosition(x, y);

      if (action === 'destroy') {
        parent.destroy();
      } else {
        registry.unbind(childBody);
      }

      return parent;
    });

    registry.sync();

    expect(writeChild).not.toHaveBeenCalled();
    expect(registry.size).toBe(action === 'destroy' ? 0 : 1);
    parent.destroy();
  });

  it('reserves the node before a reentrant setter tries to bind another body', () => {
    const registry = new BindingRegistry();
    const node = new Drawable();
    const outer = makeBody();
    const inner = makeBody();
    const setPosition = node.setPosition.bind(node);
    vi.spyOn(node, 'setPosition').mockImplementationOnce((x, y) => {
      setPosition(x, y);
      expect(() => registry.bind(inner, node)).toThrow(/already bound/);

      return node;
    });

    registry.bind(outer, node);
    expect(registry.size).toBe(1);
    outer.setTransform({ x: 25, y: 30 });
    registry.sync();
    expect([node.x, node.y]).toEqual([25, 30]);
    node.destroy();
  });

  it('lets reentrant teardown clear a binding during its first sync', () => {
    const registry = new BindingRegistry();
    const node = new Drawable();
    const setPosition = node.setPosition.bind(node);
    vi.spyOn(node, 'setPosition').mockImplementationOnce((x, y) => {
      setPosition(x, y);
      registry.clear();

      return node;
    });

    registry.bind(makeBody(), node);
    expect(registry.size).toBe(0);
    node.destroy();
  });

  it.each([false, true])('preserves a replacement pose from an observable position listener (during initial bind: %s)', initial => {
    const registry = new BindingRegistry();
    const node = new Drawable();
    const outer = makeBody();
    const inner = makeBody();
    inner.setTransform({ x: 14, y: 18 }, Math.PI / 2);

    if (!initial) {
      registry.bind(outer, node);
      outer.setTransform({ x: 21, y: 27 }, Math.PI);
    }

    const setRotation = vi.spyOn(node, 'setRotation');
    const unsubscribe = node.position.subscribe(() => {
      unsubscribe();
      registry.unbind(outer);
      registry.bind(inner, node);
    });

    if (initial) {
      registry.bind(outer, node);
    } else {
      registry.sync();
    }

    expect(registry.size).toBe(1);
    expect([node.x, node.y]).toEqual([14, 18]);
    expect((node.rotation + 360) % 360).toBe(270);
    expect(setRotation).toHaveBeenCalledWith(-90);
    expect(setRotation.mock.calls.every(([degrees]) => degrees === -90)).toBe(true);
    node.destroy();
  });

  it('keeps the previous link when writing the new node pose throws', () => {
    const registry = new BindingRegistry();
    const body = makeBody();
    const previous = new Drawable();
    const replacement = new Drawable();
    registry.bind(body, previous);
    vi.spyOn(replacement, 'setPosition').mockImplementationOnce(() => {
      throw new Error('pose write failed');
    });

    expect(() => registry.bind(body, replacement)).toThrow('pose write failed');
    expect(registry.size).toBe(1);
    body.setTransform({ x: 25, y: 30 });
    registry.sync();
    expect([previous.x, previous.y]).toEqual([25, 30]);
    previous.destroy();
    replacement.destroy();
  });
});

describe('BindingRegistry', () => {
  it('tracks the number of active bindings via size', () => {
    const registry = new BindingRegistry();
    const bodyA = new PhysicsBody({ type: 'kinematic', position: { x: 0, y: 0 }, colliders: [{ shape: new BoxShape(10, 10) }] });
    const bodyB = new PhysicsBody({ type: 'kinematic', position: { x: 0, y: 0 }, colliders: [{ shape: new BoxShape(10, 10) }] });

    expect(registry.size).toBe(0);

    registry.bind(bodyA, fakeNode() as unknown as SceneNode);
    expect(registry.size).toBe(1);

    registry.bind(bodyB, fakeNode() as unknown as SceneNode);
    expect(registry.size).toBe(2);

    registry.unbind(bodyA);
    expect(registry.size).toBe(1);

    registry.clear();
    expect(registry.size).toBe(0);
  });

  it('drops a binding whose node was destroyed instead of writing into its released transform', () => {
    const registry = new BindingRegistry();
    const body = new PhysicsBody({ type: 'kinematic', position: { x: 1, y: 2 }, colliders: [{ shape: new BoxShape(10, 10) }] });
    const node = new Drawable();

    registry.bind(body, node);
    expect(registry.size).toBe(1);

    const setPosition = vi.spyOn(node, 'setPosition');
    const setRotation = vi.spyOn(node, 'setRotation');

    node.destroy();
    registry.sync();

    expect(setPosition).not.toHaveBeenCalled();
    expect(setRotation).not.toHaveBeenCalled();
    expect(registry.size).toBe(0);
  });

  it('keeps syncing the surviving bindings when one node is destroyed', () => {
    const registry = new BindingRegistry();
    const deadBody = new PhysicsBody({ type: 'kinematic', position: { x: 0, y: 0 }, colliders: [{ shape: new BoxShape(10, 10) }] });
    const liveBody = new PhysicsBody({ type: 'kinematic', position: { x: 5, y: 6 }, colliders: [{ shape: new BoxShape(10, 10) }] });
    const deadNode = new Drawable();
    const liveNode = fakeNode();

    registry.bind(deadBody, deadNode);
    registry.bind(liveBody, liveNode as unknown as SceneNode);

    deadNode.destroy();
    liveBody.setTransform({ x: 40, y: 50 });
    registry.sync();

    expect(registry.size).toBe(1);
    expect(liveNode.x).toBe(40);
    expect(liveNode.y).toBe(50);
  });

  it('rejects binding a node that is already destroyed', () => {
    const registry = new BindingRegistry();
    const body = new PhysicsBody({ type: 'kinematic', position: { x: 0, y: 0 }, colliders: [{ shape: new BoxShape(10, 10) }] });
    const node = new Drawable();

    node.destroy();

    expect(() => registry.bind(body, node)).toThrow(/destroyed node/);
    expect(registry.size).toBe(0);
  });

  it('a world step stops writing into a destroyed bound node', () => {
    const world = new PhysicsWorld();
    const body = world.add(new PhysicsBody({ type: 'kinematic', position: { x: 0, y: 0 }, colliders: [{ shape: new BoxShape(10, 10) }] }));
    const node = new Drawable();

    world.bind(body, node);
    node.destroy();

    const setPosition = vi.spyOn(node, 'setPosition');

    body.setTransform({ x: 77, y: 88 });
    world.step(1 / 60);

    expect(setPosition).not.toHaveBeenCalled();
  });
});

describe('NativePhysicsBackend', () => {
  it('exposes the latest broad-phase candidate pairs', () => {
    // A real PhysicsWorld is used only to attach + synchronize the colliders (assign
    // ids, compute their AABBs) - the backend under test is a fresh, standalone instance,
    // not the world's own backend.
    const world = new PhysicsWorld();
    const colliderA = new Collider({ shape: new BoxShape(10, 10) });
    const colliderB = new Collider({ shape: new BoxShape(10, 10) });

    world.add(new PhysicsBody({ type: 'static', position: { x: 0, y: 0 }, colliders: [colliderA] }));
    world.add(new PhysicsBody({ type: 'static', position: { x: 5, y: 0 }, colliders: [colliderB] }));

    const backend = new NativePhysicsBackend();

    expect(backend.candidatePairs.length).toBe(0);

    backend.detect([colliderA, colliderB]);

    expect(backend.candidatePairs.length).toBe(1);
    expect(backend.candidatePairs[0]?.a).toBe(colliderA);
    expect(backend.candidatePairs[0]?.b).toBe(colliderB);
  });
});
