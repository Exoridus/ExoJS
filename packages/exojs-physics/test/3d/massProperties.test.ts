import { createConvexHull3D, PhysicsBody3D, PhysicsWorld3D } from '@codexo/exojs/physics/3d';
import type { Vector3Like } from '@codexo/exojs/spatial';
import { describe, expect, it } from 'vitest';

import { box, sphere, step, turnZ, v } from './fixtures';

const expectVector = (actual: Vector3Like, expected: Vector3Like, digits = 8): void => {
  expect(actual.x).toBeCloseTo(expected.x, digits);
  expect(actual.y).toBeCloseTo(expected.y, digits);
  expect(actual.z).toBeCloseTo(expected.z, digits);
};

describe('compound mass and ownership', () => {
  it('accumulates products of inertia about the weighted center in a rotated body', () => {
    const world = new PhysicsWorld3D({ gravity: v() });
    const body = world.add(new PhysicsBody3D({ shape: sphere(), mass: 1, position: v(10), rotation: turnZ(Math.PI / 2) }));
    const offset = v(4, 4);
    body.addCollider({ shape: sphere(), mass: 3, offset });
    offset.x = 1234;
    expect(body.mass).toBe(4);
    expectVector(body.centerOfMass, v(7, 3));
    expectVector(body.colliderPosition, v(10));
    // World separation (-4,4,0) and reduced mass 3/4 add 12 on XX, YY and XY and 24 on ZZ.
    // The two solid spheres contribute 0.4 on each diagonal.
    body.applyAngularImpulse(v(36.8, 36.4, 73.2));
    expectVector(body.angularVelocity, v(2, 1, 3));
    body.applyImpulse(v(8), v(7, 3));
    expectVector(body.angularVelocity, v(2, 1, 3));
    expectVector(body.linearVelocity, v(2));
    step(world, 30);
    expectVector(body.centerOfMass, v(8, 3), 6);
  });

  it('rotates the child tensor before applying the parallel-axis shift', () => {
    const body = new PhysicsWorld3D().add(new PhysicsBody3D({ shape: sphere() }));
    const child = body.addCollider({ shape: box(1, 2, 3), mass: 3, offset: v(4), localRotation: turnZ(Math.PI / 2) });
    // Rotating the box exchanges 13 and 10. Translation adds 12 to the two transverse moments.
    body.applyAngularImpulse(v(10.1, 25.1, 17.1));
    expectVector(body.angularVelocity, v(1, 1, 1));
    expectVector(body.centerOfMass, v(3));
    expectVector(body.bounds.max, v(6, 1, 3));
    expectVector(body.bounds.min, v(-0.5, -1, -3));
    child.destroy();
    expect(body.mass).toBe(1);
    expectVector(body.centerOfMass, v());
    expectVector(body.bounds.max, v(0.5, 0.5, 0.5));
    body.applyAngularImpulse(v(-0.1, -0.1, -0.1));
    expectVector(body.angularVelocity, v());
  });

  it('combines an off-axis hull tensor with a sphere without inventing self contacts', () => {
    const world = new PhysicsWorld3D({ gravity: v() });
    const hull = createConvexHull3D([v(), v(2), v(0, 4), v(0, 0, 6)]);
    const body = world.add(new PhysicsBody3D({ shape: sphere() }));
    const collider = body.addCollider({ shape: hull, mass: 20, localRotation: { x: 0.5, y: 0.5, z: 0.5, w: 0.5 } });
    expect(collider.shape).toBe(hull);
    // The translated simplex integral in hullMass plus 0.1 times the identity from the sphere.
    body.applyAngularImpulse(v(48.4, 84.2, -62.3));
    expectVector(body.angularVelocity, v(4, 2, -3));
    const events: string[] = [];
    world.onEvent(e => events.push(e.type));
    world.step(1 / 60);
    expect(events).toHaveLength(0);
  });

  it('preserves the velocity field on edits and rejects invalid additions before waking', () => {
    const world = new PhysicsWorld3D({ gravity: v() });
    const body = world.add(new PhysicsBody3D({ shape: sphere(), offset: v(-1), linearVelocity: v(3), angularVelocity: v(0, 0, 2) }));
    const child = body.addCollider({ shape: sphere(), offset: v(1) });
    expectVector(body.centerOfMass, v());
    expectVector(body.linearVelocity, v(3, 2));
    expectVector(body.position, v());
    child.destroy();
    expectVector(body.linearVelocity, v(3));
    body.setVelocity(v(), v());
    step(world, 60);
    expect(body.sleeping).toBe(true);
    expect(() => body.addCollider({ shape: box(), mass: -2 })).toThrow();
    expect(() => body.addCollider({ shape: box(), offset: v(Infinity) })).toThrow();
    expect(body.sleeping).toBe(true);
    expect(body.colliders).toHaveLength(1);
    const next = body.addCollider({ shape: box(), offset: v(1) });
    expect(next.id).not.toBe(child.id);
    expect(next.body).toBe(body);
    expect(body.sleeping).toBe(false);
    child.destroy();
    expect(next.destroyed).toBe(false);
    world.destroy();
    expect(next.destroyed).toBe(true);
    expect(() => body.addCollider({ shape: box() })).toThrow();
  });

  it('keeps independent sensor identities and defers callback removal exits', () => {
    const world = new PhysicsWorld3D({ gravity: v() });
    const body = world.add(new PhysicsBody3D({ shape: sphere() }));
    const first = body.addCollider({ shape: sphere(), offset: v(4), sensor: true, layer: 8 });
    const second = body.addCollider({ shape: sphere(), offset: v(4), sensor: true, layer: 8 });
    body.addCollider({ shape: sphere(), offset: v(4), sensor: true, layer: 4 });
    expect(body.mass).toBe(1);
    expectVector(body.centerOfMass, v());
    const other = world.add(new PhysicsBody3D({ shape: sphere(), position: v(4), type: 'static', mask: 8 }));
    const entered: number[] = [],
      exited: number[] = [];
    world.onEvent(event => {
      expect(event.a).toBe(body);
      expect(event.b).toBe(other);
      expect(event.colliderB).toBe(other.collider);

      if (event.type === 'triggerenter') {
        entered.push(event.colliderA.id);

        if (event.colliderA === first) {
          first.destroy();
        }
      } else {
        expect(event.type).toBe('triggerexit');
        exited.push(event.colliderA.id);
      }
    });
    world.step(1 / 60);
    expect(entered.sort()).toEqual([first.id, second.id].sort());
    expect(exited).toHaveLength(0);
    step(world, 90);
    expect(body.sleeping).toBe(true);
    expect(entered).toHaveLength(2);
    expect(exited).toEqual([first.id]);
    second.destroy();
    world.step(1 / 60);
    expect(exited).toEqual([first.id, second.id]);
  });
});

it.each([0, 2])('uses the composite center as the contact arm origin when striking the sphere at y = %i', y => {
  const world = new PhysicsWorld3D({ gravity: v(), substeps: 1 });
  const body = world.add(new PhysicsBody3D({ shape: sphere(), friction: 0, restitution: 1, linearVelocity: v(21 / 11) }));
  body.addCollider({ shape: sphere(), offset: v(0, 2) });
  world.add(new PhysicsBody3D({ type: 'static', shape: box(), friction: 0, restitution: 1, position: v(1, y) }));
  world.step(1 / 60);
  // Izz = 2.2, lever = +/-1, effective inverse mass = 1/2 + 1/2.2 = 21/22.
  // Normal impulse 4 N s reduces translation by 2 m/s.
  expectVector(body.linearVelocity, v(-1 / 11));
  expectVector(body.angularVelocity, v(0, 0, ((y - 1) * 20) / 11));
});

it('wakes resting passengers when a secondary static support is removed', () => {
  const world = new PhysicsWorld3D();
  const floor = world.add(new PhysicsBody3D({ type: 'static', shape: box(), position: v(-10, -0.5) }));
  const support = floor.addCollider({ shape: box(3, 0.5, 3), offset: v(10) });
  const passenger = world.add(new PhysicsBody3D({ shape: box(), position: v(0, 0.5) }));
  step(world, 180);
  expect(passenger.sleeping).toBe(true);
  support.destroy();
  expect(passenger.sleeping).toBe(false);
  step(world, 30);
  expect(passenger.position.y).toBeLessThan(-0.65);
});

it('preserves the assembly when removing its only transverse support would make the inertia singular', () => {
  const world = new PhysicsWorld3D();
  const body = world.add(new PhysicsBody3D({ shape: sphere() }));
  const transverse = body.addCollider({ shape: sphere(), offset: v(0, 1e4) });
  const distant = body.addCollider({ shape: sphere(), offset: v(1e7) });
  expect(() => transverse.destroy()).toThrow();
  expect(transverse.destroyed).toBe(false);
  expect(body.colliders).toHaveLength(3);
  expect(body.mass).toBe(3);
  expectVector(body.centerOfMass, v(1e7 / 3, 1e4 / 3), 6);
  distant.destroy();
  transverse.destroy();
  expect(body.colliders).toEqual([body.collider]);
});

it('refuses child identity exhaustion without disturbing the last valid collider', () => {
  const world = new PhysicsWorld3D();
  const body = world.add(new PhysicsBody3D({ shape: sphere() }));
  Reflect.set(world, '_childId', Number.MIN_SAFE_INTEGER + 1);
  const last = body.addCollider({ shape: sphere(), offset: v(2), layer: 2 });
  expect(last.id).toBe(Number.MIN_SAFE_INTEGER);
  expect(() => body.addCollider({ shape: sphere() })).toThrow();
  expect(body.colliders).toHaveLength(2);
  expect(world.raycast(v(), v(1), 4, { mask: 2 })?.collider).toBe(last);
});
