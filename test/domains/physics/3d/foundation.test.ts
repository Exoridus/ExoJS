import { BodyType } from '@codexo/exojs/physics';
import { PhysicsBody } from '@codexo/exojs/physics/2d';
import { BoxShape3D, Collider3D, PhysicsBody3D, PhysicsWorld3D, SphereShape3D, SphericalJoint3D } from '@codexo/exojs/physics/3d';
import { expect, it } from 'vitest';

import { v } from './fixtures';

const shape = new SphereShape3D(1);

it("transfers settled bodies without writing another world's interpolation history", () => {
  const first = new PhysicsWorld3D({ gravity: v(), sleepTime: 0 });
  const next = new PhysicsWorld3D({ gravity: v() });
  const b = first.add(new PhysicsBody3D({ shape }));
  first.step(1 / 60);
  expect(b.sleeping).toBe(true);
  first.remove(b);
  expect(b.attached).toBe(false);
  b.setVelocity(v(1));
  next.add(b);
  next.step(1 / 60);
  first.step(1 / 60);
  expect(b.previousPosition.x).toBe(0);
  expect(b.position.x).toBeGreaterThan(0);
});

it('owns colliders atomically and preserves handles through re-registration', () => {
  const box = new BoxShape3D(v(1, 2, 3));
  const a = new Collider3D({ shape: box });
  const b = new Collider3D({ shape, offset: v(6) });
  expect(() => new PhysicsBody3D({ colliders: [a, a] })).toThrow();
  expect(a.attached).toBe(false);
  const body = new PhysicsBody3D({ colliders: [a, b] });
  expect(body.shape).toBe(box);
  expect(body.colliders[1]).toBe(b);
  expect(() => body.addCollider(a)).toThrow();
  const world = new PhysicsWorld3D();
  world.add(body);
  expect(world.raycast(v(10), v(-1), 20)?.collider).toBe(b);
  const id = b.id;
  world.remove(body);
  world.add(body);
  expect(b.id).not.toBe(id);
  expect(body.collider).toBe(a);
  b.destroy();
  expect(body.colliders).toHaveLength(1);
  body.destroy();
  expect(a.destroyed).toBe(true);
  expect(() => world.add(body)).toThrow();
});

it('detaches incident joints for explicit reuse and rejects stale endpoints', () => {
  const world = new PhysicsWorld3D(),
    other = new PhysicsWorld3D();
  const a = new PhysicsBody3D({ shape, type: BodyType.Static });
  const b = new PhysicsBody3D({ shape });
  const j = new SphericalJoint3D({ a, b });
  world.add(a);
  other.add(b);
  expect(() => world.addJoint(j)).toThrow();
  expect(() => world.add(b)).toThrow();
  other.remove(b);
  world.add(b);
  world.addJoint(j);
  expect(() => world.addJoint(j)).toThrow();
  world.remove(b);
  expect(j.attached).toBe(false);
  expect(j.destroyed).toBe(false);
  world.add(b);
  world.addJoint(j);
  world.removeJoint(j);
  j.destroy();
  expect(() => world.addJoint(j)).toThrow();
  world.destroy();
  expect(b.destroyed).toBe(true);
  expect(() => b.wake()).toThrow();
});

it('rejects dimension mismatches', () => {
  const world = new PhysicsWorld3D();
  // @ts-expect-error A planar body cannot enter a spatial world.
  expect(() => world.add(new PhysicsBody())).toThrow();
});
