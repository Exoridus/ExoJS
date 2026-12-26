import { BoxShape, Fracture2D, PhysicsBody, PhysicsWorld } from '@codexo/exojs/physics';
import { BoxShape3D, Fracture3D, PhysicsBody3D, PhysicsWorld3D } from '@codexo/exojs/physics/3d';
import { describe, expect, it } from 'vitest';

import { turnZ, v } from './3d/fixtures';

const cut = { point: v(), normal: v(1) };

describe('representable fragments', () => {
  it.each([
    { width: 10, density: 1e-310, x: 0, speed: 0, spin: 0, reason: 'inverse mass overflows' },
    { width: 0.1, density: 1e-303, x: 0, speed: 0, spin: 0, reason: 'inverse inertia overflows' },
    { width: 2, density: 1, x: 1.5 * 2 ** 52, speed: 0, spin: 1, reason: 'centers collapse' },
    { width: 2 ** -12, height: 2 ** 14, density: 1, x: 1.5 * 2 ** 39, speed: 0, spin: 1, reason: 'thin centers collapse' },
    { width: 2, density: 1, x: 1.5 * 2 ** 25, speed: 2 ** 26, spin: 1, cutX: 0.2, reason: 'translation amplifies centroid drift' },
    { width: 2, density: 1, x: 1.5 * 2 ** 25, speed: 1, spin: 1e-8, cutX: 0.2, reason: 'drift distorts slow spin' },
    { width: 2, density: 1, x: 1.5 * 2 ** 25, speed: 2 ** 26, spin: 0, cutX: 0.2, reason: 'pure translation creates spin' },
    { width: 2, density: 1, x: 0, speed: 1e12, spin: 1e-6, reason: 'orbital velocity rounds away' },
  ])('preserves the planar world when $reason', ({ width, height = width, density, x, speed, spin, cutX = 0 }) => {
    const world = new PhysicsWorld({ gravity: v() });
    const shape = new BoxShape(width, height);
    const parent = world.add(new PhysicsBody({ position: v(x), colliders: [{ shape, density }] }));
    parent.angularVelocity = spin;
    parent.linearVelocityY = speed;
    expect(Number.isFinite(parent.invMass)).toBe(true);
    expect(Number.isFinite(parent.invInertia)).toBe(true);
    const asset = new Fracture2D(shape, [{ ...cut, point: v(cutX) }]);
    expect(() => asset.activate(world, parent)).toThrow(RangeError);
    expect(world.bodies).toEqual([parent]);
    expect(parent.destroyed).toBe(false);
    expect(parent.attached).toBe(true);
    expect(parent.angularVelocity).toBe(spin);
    expect(parent.linearVelocityY).toBe(speed);
    expect(parent.x).toBe(x);
    const next = world.add(new PhysicsBody({ position: v(10), colliders: [{ shape }] }));
    expect(next.id).toBe(parent.id + 1);
    expect(next.colliders[0].id).toBe(parent.colliders[0].id + 1);
    world.step(1 / 60);
    expect(Number.isFinite(parent.angle)).toBe(true);
    world.destroy();
  });

  it.each([
    { extent: 2 ** -13, x: 1.5 * 2 ** 39, mass: 1, speed: 0, spin: 1, reason: 'centers collapse' },
    { extent: 2 ** -13, side: 2 ** 13, x: 1.5 * 2 ** 39, mass: 1, speed: 0, spin: 1, reason: 'thin centers collapse' },
    { extent: 1, x: 1.5 * 2 ** 25, mass: 4, speed: 2 ** 26, spin: 1, cutX: 0.2, reason: 'translation amplifies centroid drift' },
    { extent: 1, x: 1.5 * 2 ** 25, mass: 4, speed: 1, spin: 1e-8, cutX: 0.2, reason: 'drift distorts slow spin' },
    { extent: 1, x: 1.5 * 2 ** 25, mass: 4, speed: 2 ** 26, spin: 0, cutX: 0.2, reason: 'pure translation creates spin' },
    { extent: 1, x: 0, mass: 1e-9, speed: 0, spin: 0, reason: 'mass drops below the body minimum' },
    { extent: 1, x: 0, mass: 1, speed: 1e12, spin: 1e-6, reason: 'orbital velocity rounds away' },
  ])('preserves the spatial world when $reason', ({ extent, side = extent, x, mass, speed, spin, cutX = 0 }) => {
    const world = new PhysicsWorld3D({ gravity: v() });
    const shape = new BoxShape3D(v(extent, side, side));
    const parent = world.add(
      new PhysicsBody3D({ shape, position: v(x), mass, angularVelocity: v(0, 0, spin), linearVelocity: v(0, speed) }),
    );
    const asset = new Fracture3D(shape, [{ ...cut, point: v(cutX) }]);
    expect(() => asset.activate(world, parent)).toThrow(RangeError);
    expect(world.bodies).toEqual([parent]);
    expect(world.activeCount).toBe(1);
    expect(parent.destroyed).toBe(false);
    expect(parent.attached).toBe(true);
    expect(parent.position.x).toBe(x);
    expect(parent.angularVelocity.z).toBe(spin);
    expect(parent.linearVelocity.y).toBe(speed);
    const next = world.add(new PhysicsBody3D({ shape, position: v(10) }));
    expect(next.id).toBe(parent.id + 1);
    expect(next.collider.id).toBe(parent.collider.id + 1);
    world.step(1 / 60);
    expect(Number.isFinite(parent.rotation.w)).toBe(true);
    world.destroy();
  });

  it('allows off-center cuts during ordinary translation without spin', () => {
    const cuts = [{ ...cut, point: v(0.2) }];
    const world = new PhysicsWorld();
    const shape = new BoxShape(2, 2);
    const parent = world.add(new PhysicsBody({ position: v(1e4), colliders: [{ shape }] }));
    parent.linearVelocityY = 4;
    const planar = new Fracture2D(shape, cuts).activate(world, parent);
    expect(planar.bodies.map(b => b.linearVelocityY)).toEqual([4, 4]);
    world.destroy();

    const space = new PhysicsWorld3D();
    const cube = new BoxShape3D(v(1, 1, 1));
    const solid = space.add(new PhysicsBody3D({ shape: cube, position: v(1e4), linearVelocity: v(0, 4) }));
    const spatial = new Fracture3D(cube, cuts).activate(space, solid);
    expect(spatial.bodies.map(b => b.linearVelocity.y)).toEqual([4, 4]);
    space.destroy();
  });

  it.each([
    { cutX: 0.1, x: 0, impulse: 1, spin: 0 },
    { cutX: 0.1, x: 1e4, impulse: 1e-4, spin: 0 },
    { cutX: 0.1, x: 1e6, impulse: 1e-4, spin: 0 },
    { cutX: 0.1, x: 1e4, impulse: 0, spin: 1e-5 },
    { cutX: 0.08, x: 1e4, impulse: 1e-4, spin: 0 },
  ])('preserves motion at $x with impulse $impulse, spin $spin and cut $cutX', ({ cutX, x, impulse, spin }) => {
    const cuts = [{ ...cut, point: v(cutX) }];
    const impact = impulse ? { fragment: 1, point: v(x + 0.8), impulse: v(impulse) } : undefined;
    const world = new PhysicsWorld();
    const shape = new BoxShape(2, 2);
    const parent = world.add(new PhysicsBody({ position: v(x), colliders: [{ shape }] }));
    parent.linearVelocityY = 4;
    parent.angularVelocity = spin;
    const planar = new Fracture2D(shape, cuts).activate(world, parent, impact);
    const space = new PhysicsWorld3D();
    const cube = new BoxShape3D(v(1, 1, 1));
    const solid = space.add(
      new PhysicsBody3D({ shape: cube, mass: 4, position: v(x), linearVelocity: v(0, 4), angularVelocity: v(0, 0, spin) }),
    );
    const spatial = new Fracture3D(cube, cuts).activate(space, solid, impact);

    // The radial impulse changes only the right fragment's X momentum.
    for (const [index, offset] of [(cutX - 1) / 2, (cutX + 1) / 2].entries()) {
      const expectedX = index === 1 ? impulse / (2 * (1 - cutX)) : 0;
      const expectedY = 4 + offset * spin;
      const a = planar.bodies[index];
      const b = spatial.bodies[index];
      expect(a.linearVelocityX).toBeCloseTo(expectedX, 12);
      expect(b.linearVelocity.x).toBeCloseTo(expectedX, 12);
      expect(a.linearVelocityY).toBeCloseTo(expectedY, 12);
      expect(b.linearVelocity.y).toBeCloseTo(expectedY, 12);
      expect(a.angularVelocity).toBeCloseTo(spin, 12);
      expect(b.angularVelocity.z).toBeCloseTo(spin, 12);
    }

    world.destroy();
    space.destroy();
  });

  it('rejects an unrepresentable impact without consuming registrations', () => {
    const world = new PhysicsWorld();
    const shape = new BoxShape(1, 1);
    const parent = world.add(new PhysicsBody({ colliders: [{ shape }] }));
    const asset = new Fracture2D(shape, [cut]);
    expect(() => asset.activate(world, parent, { fragment: 1, point: v(), impulse: v(1e12) })).toThrow(RangeError);
    expect(world.bodies).toEqual([parent]);
    const next = world.add(new PhysicsBody({ position: v(3), colliders: [{ shape }] }));
    expect(next.id).toBe(parent.id + 1);
    expect(next.colliders[0].id).toBe(parent.colliders[0].id + 1);
    world.destroy();
  });

  it('accepts a planar split when both half-unit offsets are representable', () => {
    const world = new PhysicsWorld();
    const shape = new BoxShape(2, 2);
    const x = 1.5 * 2 ** 51;
    const parent = world.add(new PhysicsBody({ position: v(x), colliders: [{ shape }] }));
    parent.angularVelocity = 1;
    const group = new Fracture2D(shape, [cut]).activate(world, parent);
    expect(group.bodies.map(b => b.worldCenterOfMassX - x)).toEqual([-0.5, 0.5]);
    expect(group.bodies.map(b => b.linearVelocityY)).toEqual([-0.5, 0.5]);
    world.destroy();
  });

  it('preserves axial spin on a rotated solid with negligible orbital velocity', () => {
    const world = new PhysicsWorld3D({ gravity: v() });
    const angle = 0.3;
    const shape = new BoxShape3D(v(1, 1, 1));
    const angularVelocity = v(Math.cos(angle), Math.sin(angle));
    const parent = world.add(new PhysicsBody3D({ shape, rotation: turnZ(angle), position: v(1e4, 12, 3), mass: 6, angularVelocity }));
    const group = new Fracture3D(shape, [{ ...cut, point: v(0.2) }]).activate(world, parent);

    for (const body of group.bodies) {
      expect(body.angularVelocity.x).toBe(angularVelocity.x);
      expect(body.angularVelocity.y).toBe(angularVelocity.y);
      expect(body.linearVelocity.z).toBeCloseTo(0, 10);
    }

    world.destroy();
  });

  it('allows a radial impulse with zero net torque on a rotated solid', () => {
    const world = new PhysicsWorld3D({ gravity: v() });
    const angle = 0.3;
    const shape = new BoxShape3D(v(1, 1, 1));
    const parent = world.add(new PhysicsBody3D({ shape, rotation: turnZ(angle), mass: 6 }));
    const impulse = v(Math.cos(angle), Math.sin(angle));
    const group = new Fracture3D(shape, [cut]).activate(world, parent, { fragment: 0, point: v(), impulse });
    const struck = group.bodies[0];
    expect(struck.linearVelocity.x).toBeCloseTo(impulse.x / 3, 12);
    expect(struck.linearVelocity.y).toBeCloseTo(impulse.y / 3, 12);
    expect(struck.angularVelocity.z).toBeCloseTo(0, 12);
    world.destroy();
  });

  it('keeps small representable spatial fragments dynamic after a step', () => {
    const world = new PhysicsWorld3D({ gravity: v() });
    const size = 2 ** -13;
    const shape = new BoxShape3D(v(size, size, size));
    const parent = world.add(new PhysicsBody3D({ shape, mass: 4e-9, angularVelocity: v(0, 0, 1), position: v(1.5 * 2 ** 38) }));
    const group = new Fracture3D(shape, [cut]).activate(world, parent);
    expect(group.bodies[1].position.x - group.bodies[0].position.x).toBe(size);
    world.step(1 / 60);

    for (const body of group.bodies) {
      expect(body.mass).toBeCloseTo(2e-9, 18);
      expect(Number.isFinite(body.rotation.w)).toBe(true);
      expect(Number.isFinite(body.angularVelocity.z)).toBe(true);
    }

    world.destroy();
  });
});
