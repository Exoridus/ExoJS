import { SystemRegistry, Time } from '@codexo/exojs';
import { Vector3 } from '@codexo/exojs/math';
import { PhysicsBinding3D, PhysicsBody3D, PhysicsWorld3D } from '@codexo/exojs/physics/3d';
import { Node3D } from '@codexo/exojs/rendering/3d';
import { describe, expect, it } from 'vitest';

import { box, sphere, turnZ, v } from './fixtures';

describe('PhysicsBinding3D', () => {
  it('keeps world authority through nested rotations, detachment and interpolation', () => {
    const world = new PhysicsWorld3D({ gravity: v() });
    const root = new Node3D(),
      parent = new Node3D(),
      node = new Node3D();
    root.position.set(1, 2, -3);
    root.rotation.copy(turnZ(Math.PI / 2));
    parent.position.set(0, 4, 0);
    parent.rotation.setFromAxisAngle(v(1), Math.PI / 2);
    root.addChild(parent);
    parent.addChild(node);
    const b = world.add(
      new PhysicsBody3D({ shape: box(), position: v(7), linearVelocity: v(0, 0, 60), angularVelocity: v(0, 0, Math.PI * 30) }),
    );
    const binding = new PhysicsBinding3D(b, node);
    world.step(1 / 60);
    binding.sync(0.5);
    const matrix = node.getWorldMatrix();
    const p = matrix.transformPoint(v(1), new Vector3());
    expect(p.x).toBeCloseTo(7 + Math.SQRT1_2, 8);
    expect(p.y).toBeCloseTo(Math.SQRT1_2, 8);
    expect(p.z).toBeCloseTo(0.5, 8);
    node.removeFromParent();
    binding.sync();
    expect(node.position.z).toBeCloseTo(1, 8);
    expect(() => binding.syncToPhysics()).toThrow();
    b.teleport(v(3), turnZ(0.2));
    binding.sync(0.1);
    const version = node.transform.revision;
    binding.sync(0.9);
    expect(node.transform.revision).toBe(version);
    expect(node.position.x).toBe(3);
    binding.destroy();
    expect(() => binding.sync()).toThrow();
    expect(node.destroyed || b.destroyed).toBe(false);
    world.destroy();
    root.destroy();
    node.destroy();
  });
  it.each(['kinematic', 'static'] as const)('maps parent-space authoring into a %s world pose', type => {
    const parent = new Node3D(),
      node = new Node3D();
    parent.addChild(node);
    parent.position.set(2, 0, 0);
    parent.rotation.copy(turnZ(Math.PI / 2));
    node.position.set(0, 3, 0);
    const world = new PhysicsWorld3D();
    const b = world.add(new PhysicsBody3D({ type, shape: box() }));
    const binding = new PhysicsBinding3D(b, node);
    binding.syncToPhysics();
    expect(b.position.x).toBeCloseTo(type === 'static' ? -1 : 0, 8);
    world.step(1 / 60);
    expect(b.position.x).toBeCloseTo(-1, 8);
    expect(b.rotation.z).toBeCloseTo(Math.SQRT1_2, 8);
    parent.scale.set(2, 1, 1);
    expect(() => binding.syncToPhysics()).toThrow();
    expect(() => binding.sync()).toThrow();
    parent.scale.set(1, 1, 1);
    node.transform.origin.x = 1;
    expect(() => binding.sync()).toThrow();
    parent.destroy();
    expect(() => binding.sync()).toThrow();
    world.destroy();
  });
  it('follows registry attachment, removal and shutdown without catching up missed time', () => {
    const registry = new SystemRegistry();
    const world = registry.add(new PhysicsWorld3D({ gravity: v() }));
    const b = world.add(new PhysicsBody3D({ shape: sphere(), linearVelocity: v(60) }));

    const tick = (seconds = 1 / 60) => {
      registry._beginFrame();
      registry._fixedUpdate(Time.seconds(seconds));
      registry._endFrame();
    };

    tick();
    expect(b.position.x).toBeCloseTo(1, 8);
    expect(() => world.step(1 / 30)).toThrow();
    registry.remove(world);
    expect(b.previousPosition.x).toBe(b.position.x);
    tick();
    expect(b.position.x).toBeCloseTo(1, 8);
    world.step(1 / 120);
    expect(b.position.x).toBeCloseTo(1.5, 8);
    registry.add(world);
    expect(b.previousPosition.x).toBe(b.position.x);
    tick(1 / 30);
    expect(b.position.x).toBeCloseTo(3.5, 8);
    registry.destroy();
    expect(world.destroyed && b.destroyed).toBe(true);
  });
  it('validates the interval before consuming a force or changing the snapshot', () => {
    const world = new PhysicsWorld3D({ gravity: v() });
    const body = world.add(new PhysicsBody3D({ shape: sphere(), mass: 2 }));
    body.applyForce(v(8));

    for (const bad of [NaN, Infinity, -1, 0, 1e-8, 2]) {
      expect(() => world.step(bad)).toThrow(RangeError);
    }

    expect(body.position.x).toBe(0);
    expect(() => world.fixedUpdate(Time.seconds(1 / 60))).toThrow();
    world.step(0.25);
    expect(body.linearVelocity.x).toBeCloseTo(1, 12);
    const x = body.position.x;
    expect(body.previousPosition.x).toBe(0);
    world.resetInterpolation();
    expect(body.previousPosition.x).toBe(x);
    expect(body.position.x).toBe(x);
    expect(body.linearVelocity.x).toBeCloseTo(1, 12);
    world.destroy();
  });

  it('unregisters a destroyed system and refuses reattachment', () => {
    const registry = new SystemRegistry();
    const world = registry.add(new PhysicsWorld3D());
    world.destroy();
    expect(registry.has(world)).toBe(false);
    expect(() => registry.add(world)).toThrow();
    registry.destroy();
  });

  it('refuses identity exhaustion instead of reusing a handle', () => {
    const world = new PhysicsWorld3D();
    const b = world.add(new PhysicsBody3D({ shape: sphere() }));
    Reflect.set(world, '_id', Number.MAX_SAFE_INTEGER - 1);
    const last = world.add(new PhysicsBody3D({ shape: sphere() }));
    expect(last.id).toBe(Number.MAX_SAFE_INTEGER);
    expect(() => world.add(new PhysicsBody3D({ shape: sphere() }))).toThrow();
    expect(world.bodies).toEqual([b, last]);
    world.destroy();
  });
});
