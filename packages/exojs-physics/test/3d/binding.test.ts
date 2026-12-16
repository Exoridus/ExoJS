import { SystemRegistry, Time } from '@codexo/exojs';
import { PhysicsBinding3D, PhysicsWorld3D } from '@codexo/exojs/physics/3d';
import { Node3D, Vector3 } from '@codexo/exojs/spatial';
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
    const b = world.createBody({ shape: box(), position: v(7), linearVelocity: v(0, 0, 60), angularVelocity: v(0, 0, Math.PI * 30) });
    const binding = new PhysicsBinding3D(b, node);
    world.step();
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
    const b = world.createBody({ type, shape: box() });
    const binding = new PhysicsBinding3D(b, node);
    binding.syncToPhysics();
    expect(b.position.x).toBeCloseTo(type === 'static' ? -1 : 0, 8);
    world.step();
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
    const b = world.createBody({ shape: sphere(), linearVelocity: v(60) });

    const tick = () => {
      registry._beginFrame();
      registry._fixedUpdate(Time.seconds(1 / 60));
      registry._endFrame();
    };

    tick();
    expect(b.position.x).toBeCloseTo(1, 8);
    expect(() => world.fixedUpdate(1 / 30)).toThrow();
    registry.remove(world);
    tick();
    expect(b.position.x).toBeCloseTo(1, 8);
    registry.add(world);
    tick();
    expect(b.position.x).toBeCloseTo(2, 8);
    registry.destroy();
    expect(world.destroyed && b.destroyed).toBe(true);
  });
  it('refuses identity exhaustion instead of reusing a handle', () => {
    const world = new PhysicsWorld3D();
    const b = world.createBody({ shape: sphere() });
    Reflect.set(world, '_id', Number.MAX_SAFE_INTEGER - 1);
    const last = world.createBody({ shape: sphere() });
    expect(last.id).toBe(Number.MAX_SAFE_INTEGER);
    expect(() => world.createBody({ shape: sphere() })).toThrow();
    expect(world.bodies).toEqual([b, last]);
    world.destroy();
  });
});
