import { BoxShape, Fracture2D, PhysicsBody, PhysicsWorld } from '@codexo/exojs/physics/2d';
import { BoxShape3D, Fracture3D, PhysicsBody3D, PhysicsWorld3D } from '@codexo/exojs/physics/3d';
import { describe, expect, it } from 'vitest';

import { turnZ, v } from './3d/fixtures';

const cut = { point: v(), normal: v(1) };

interface MotionCase {
  reason: string;
  x: number;
  y?: number;
  vx?: number;
  speed: number;
  spin: number;
  cutX?: number;
  normal?: typeof cut.normal;
  impact?: Parameters<Fracture3D['activate']>[2];
}

describe('representable fragments', () => {
  const far = 1.5 * 2 ** 25;
  const drift = { x: 0, speed: 1e11, spin: 0, cutX: -0.36 };
  const translations = [
    { reason: 'subtracting the parent position hides first moment drift', x: 0.1, speed: 2 ** 39, spin: 0 },
    { ...drift, reason: 'world momentum drifts without an impact' },
    { ...drift, reason: 'world momentum drifts with zero impulse', impact: { fragment: 1, point: v(), impulse: v() } },
    // Both ordinary product orders round to zero even though the represented first moment is nonzero.
    { ...drift, reason: 'mass times offset hides drift at a power-of-two speed', speed: 2 ** 39 },
    {
      ...drift,
      reason: 'a radial impulse hides first moment roundoff',
      speed: 2 ** 39,
      impact: { fragment: 1, point: v(), impulse: v(1) },
    },
  ];
  // For cut -3/32, mass 6, the rounded m * (vy - 4) equals the impulse.
  // Its lost 13 / 2**21 contributes more angular momentum than the allowed residual.
  const transverse = (cutX: number, impulse = 2 ** 36) => ({
    reason: `rounding fragment momentum hides torque at cut ${cutX}`,
    x: 0,
    speed: 4,
    spin: 0,
    cutX,
    impact: { fragment: 1, point: v(), impulse: v(0, impulse) },
  });
  const diagonal = {
    x: 0,
    speed: 0,
    spin: 0,
    cutX: -5 / 8,
    normal: v(1, 1),
    impact: { fragment: 1, point: v(7 / 8, 7 / 8), impulse: v(2 ** 36, 2 ** 36) },
  };
  const impacts = [
    // Rounding 7/8 - y to 7/8 hides a torque of magnitude 2**-18 about the parent.
    ...[2 ** -54, -(2 ** -54)].map(y => ({ ...diagonal, y, reason: `the impact arm loses the parent offset ${y}` })),
    transverse(-0.25),
    // Unit fragment mass leaves only the multiplication by its 3/4 lever arm inexact.
    transverse(0.5, 2 ** 36 + 2 ** -16),
    {
      reason: 'an off-center split loses world momentum in the mass-weighted velocity',
      x: 0,
      speed: 4,
      spin: 0,
      cutX: -0.2,
      impact: { fragment: 1, point: v(), impulse: v(0, 2 ** 36) },
    },
    ...[1e-6, 4.000001, 10004.000001].map(speed => ({
      reason: `a zero-torque impact rounds away part of speed ${speed}`,
      x: 0,
      speed,
      spin: 0,
      impact: { fragment: 1, point: v(), impulse: v(0, 1e11) },
    })),
    ...[0, 1000].map(vx => ({
      reason: `a zero-torque impact erases slow spin at X velocity ${vx}`,
      x: 0,
      vx,
      speed: 0,
      spin: 1e-8,
      impact: { fragment: 1, point: v(0, 0.8), impulse: v(0, 1e11) },
    })),
    {
      reason: 'a diagonal radial impulse masks lost orbital motion',
      x: 0,
      vx: 2 ** 39,
      speed: 2 ** 39,
      spin: 1e-6,
      normal: v(1, 1),
      impact: { fragment: 1, point: v(0.8, 0.8), impulse: v(1024, 1024) },
    },
    {
      reason: 'a radial impulse masks centroid drift',
      x: far,
      speed: 2 ** 26,
      spin: 1,
      cutX: 0.2,
      impact: { fragment: 1, point: v(far + 0.8), impulse: v(1e8) },
    },
    {
      reason: 'a transverse impulse erases spin during application',
      x: 0,
      speed: 0,
      spin: 1e-6,
      impact: { fragment: 1, point: v(), impulse: v(0, 1e11) },
    },
    {
      reason: 'orbital velocity masks a lost impulse',
      x: 0,
      speed: 0,
      spin: 2 ** 39,
      impact: { fragment: 1, point: v(0.5), impulse: v(0, 1e-6) },
    },
  ];

  it.each<MotionCase & { width: number; height?: number; density: number }>([
    { width: 2, density: 1.5, ...transverse(-3 / 32) },
    { width: 2, density: 0.75, ...transverse(-0.05, 1e9) },
    ...translations.map(test => ({ width: 2, density: 1.5, ...test })),
    ...impacts.map(test => ({ width: 2, density: 1, ...test })),
    { width: 10, density: 1e-310, x: 0, speed: 0, spin: 0, reason: 'inverse mass overflows' },
    { width: 0.1, density: 1e-303, x: 0, speed: 0, spin: 0, reason: 'inverse inertia overflows' },
    { width: 2, density: 1, x: 1.5 * 2 ** 52, speed: 0, spin: 1, reason: 'centers collapse' },
    { width: 2 ** -12, height: 2 ** 14, density: 1, x: 1.5 * 2 ** 39, speed: 0, spin: 1, reason: 'thin centers collapse' },
    { width: 2, density: 1, x: 1.5 * 2 ** 25, speed: 2 ** 26, spin: 1, cutX: 0.2, reason: 'translation amplifies centroid drift' },
    { width: 2, density: 1, x: 1.5 * 2 ** 25, speed: 1, spin: 1e-8, cutX: 0.2, reason: 'drift distorts slow spin' },
    { width: 2, density: 1, x: 1.5 * 2 ** 25, speed: 2 ** 26, spin: 0, cutX: 0.2, reason: 'pure translation creates spin' },
    { width: 2, density: 1, x: 0, speed: 1e12, spin: 1e-6, reason: 'orbital velocity rounds away' },
  ])('preserves the planar world when $reason', test => {
    const { width, height = width, density, x, y = 0, speed, spin, cutX = 0, vx = 0, normal = cut.normal, impact } = test;
    const world = new PhysicsWorld({ gravity: v() });
    const shape = new BoxShape(width, height);
    const parent = world.add(new PhysicsBody({ position: v(x, y), colliders: [{ shape, density }] }));
    parent.linearVelocityX = vx;
    parent.angularVelocity = spin;
    parent.linearVelocityY = speed;
    expect(Number.isFinite(parent.invMass)).toBe(true);
    expect(Number.isFinite(parent.invInertia)).toBe(true);
    const asset = new Fracture2D(shape, [{ normal, point: v(cutX) }]);
    expect(() => asset.activate(world, parent, impact)).toThrow(RangeError);
    expect(world.bodies).toEqual([parent]);
    expect(parent.destroyed).toBe(false);
    expect(parent.attached).toBe(true);
    expect(parent.angularVelocity).toBe(spin);
    expect(parent.linearVelocityX).toBe(vx);
    expect(parent.linearVelocityY).toBe(speed);
    expect(parent.x).toBe(x);
    expect(parent.y).toBe(y);
    const next = world.add(new PhysicsBody({ position: v(10), colliders: [{ shape }] }));
    expect(next.id).toBe(parent.id + 1);
    expect(next.colliders[0].id).toBe(parent.colliders[0].id + 1);
    world.step(1 / 60);
    expect(Number.isFinite(parent.angle)).toBe(true);
    world.destroy();
  });

  it.each<MotionCase & { extent: number; side?: number; mass: number }>([
    { extent: 1, mass: 6, ...transverse(-3 / 32) },
    { extent: 1, mass: 3, ...transverse(-0.05, 1e9) },
    ...translations.map(test => ({ extent: 1, mass: 6, ...test })),
    ...impacts.map(test => ({ extent: 1, mass: 4, ...test })),
    { extent: 2 ** -13, x: 1.5 * 2 ** 39, mass: 1, speed: 0, spin: 1, reason: 'centers collapse' },
    { extent: 2 ** -13, side: 2 ** 13, x: 1.5 * 2 ** 39, mass: 1, speed: 0, spin: 1, reason: 'thin centers collapse' },
    { extent: 1, x: 1.5 * 2 ** 25, mass: 4, speed: 2 ** 26, spin: 1, cutX: 0.2, reason: 'translation amplifies centroid drift' },
    { extent: 1, x: 1.5 * 2 ** 25, mass: 4, speed: 1, spin: 1e-8, cutX: 0.2, reason: 'drift distorts slow spin' },
    { extent: 1, x: 1.5 * 2 ** 25, mass: 4, speed: 2 ** 26, spin: 0, cutX: 0.2, reason: 'pure translation creates spin' },
    { extent: 1, x: 0, mass: 1e-9, speed: 0, spin: 0, reason: 'mass drops below the body minimum' },
    { extent: 1, x: 0, mass: 1, speed: 1e12, spin: 1e-6, reason: 'orbital velocity rounds away' },
  ])('preserves the spatial world when $reason', test => {
    const { extent, side = extent, x, y = 0, mass, speed, spin, cutX = 0, vx = 0, normal = cut.normal, impact } = test;
    const world = new PhysicsWorld3D({ gravity: v() });
    const shape = new BoxShape3D(v(extent, side, side));
    const parent = world.add(
      new PhysicsBody3D({ shape, position: v(x, y), mass, angularVelocity: v(0, 0, spin), linearVelocity: v(vx, speed) }),
    );
    const asset = new Fracture3D(shape, [{ normal, point: v(cutX) }]);
    expect(() => asset.activate(world, parent, impact)).toThrow(RangeError);
    expect(world.bodies).toEqual([parent]);
    expect(world.activeCount).toBe(1);
    expect(parent.destroyed).toBe(false);
    expect(parent.attached).toBe(true);
    expect(parent.position.x).toBe(x);
    expect(parent.position.y).toBe(y);
    expect(parent.angularVelocity.z).toBe(spin);
    expect(parent.linearVelocity.x).toBe(vx);
    expect(parent.linearVelocity.y).toBe(speed);
    const next = world.add(new PhysicsBody3D({ shape, position: v(10) }));
    expect(next.id).toBe(parent.id + 1);
    expect(next.collider.id).toBe(parent.collider.id + 1);
    world.step(1 / 60);
    expect(Number.isFinite(parent.rotation.w)).toBe(true);
    world.destroy();
  });

  it.each([
    { x: 1e4, cutX: 0.2, speed: 4, density: 1, mass: 1 },
    { x: 0, cutX: -0.36, speed: 4, density: 1.5, mass: 6 },
    { x: 0, cutX: 0, speed: 2 ** 39, density: 1.5, mass: 6 },
  ])('allows representable translation at speed $speed with cut $cutX', ({ x, cutX, speed, density, mass }) => {
    const cuts = [{ ...cut, point: v(cutX) }];
    const world = new PhysicsWorld();
    const shape = new BoxShape(2, 2);
    const parent = world.add(new PhysicsBody({ position: v(x), colliders: [{ shape, density }] }));
    parent.linearVelocityY = speed;
    const planar = new Fracture2D(shape, cuts).activate(world, parent);
    expect(planar.bodies.map(b => b.linearVelocityY)).toEqual([speed, speed]);
    world.destroy();

    const space = new PhysicsWorld3D();
    const cube = new BoxShape3D(v(1, 1, 1));
    const solid = space.add(new PhysicsBody3D({ shape: cube, position: v(x), mass, linearVelocity: v(0, speed) }));
    const spatial = new Fracture3D(cube, cuts).activate(space, solid);
    expect(spatial.bodies.map(b => b.linearVelocity.y)).toEqual([speed, speed]);
    space.destroy();
  });

  it.each([
    { cutX: 0.1, x: 0, impulse: 1, spin: 0 },
    { cutX: 0.3, x: 0, impulse: 1, spin: 1e-8 },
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

  it.each([
    { x: 10, angle: 0.3, speed: 0 },
    { x: 0, angle: Math.PI, speed: 4 },
    { x: 0, angle: Math.PI - 1e-10, speed: 4 },
  ])('accepts a radial impulse at angle $angle and speed $speed', ({ x, angle, speed }) => {
    const position = v(x);
    const impulse = v(Math.cos(angle), Math.sin(angle));
    const impact = { fragment: 1, impulse, point: v(position.x + 0.8 * impulse.x, 0.8 * impulse.y) };
    const cuts = [{ ...cut, point: v(0.1) }];
    const world = new PhysicsWorld();
    const shape = new BoxShape(2, 2);
    const parent = world.add(new PhysicsBody({ position, angle, colliders: [{ shape }] }));
    parent.linearVelocityY = speed;
    const planar = new Fracture2D(shape, cuts).activate(world, parent, impact);
    const space = new PhysicsWorld3D();
    const cube = new BoxShape3D(v(1, 1, 1));
    const solid = space.add(new PhysicsBody3D({ shape: cube, mass: 4, position, rotation: turnZ(angle), linearVelocity: v(0, speed) }));
    const spatial = new Fracture3D(cube, cuts).activate(space, solid, impact);
    expect(planar.bodies[1].angularVelocity).toBeCloseTo(0, 12);
    expect(spatial.bodies[1].angularVelocity.z).toBeCloseTo(0, 12);
    expect(planar.bodies[1].linearVelocityX).toBeCloseTo(impulse.x / 1.8, 12);
    expect(spatial.bodies[1].linearVelocity.x).toBeCloseTo(impulse.x / 1.8, 12);
    expect(planar.bodies[1].linearVelocityY).toBeCloseTo(speed + impulse.y / 1.8, 12);
    expect(spatial.bodies[1].linearVelocity.y).toBeCloseTo(speed + impulse.y / 1.8, 12);
    world.destroy();
    space.destroy();
  });

  it.each([0, 2 ** -53])('keeps zero world torque when the diagonal impact arm is representable at y = %s', y => {
    const cuts = [{ point: v(diagonal.cutX), normal: diagonal.normal }];
    const world = new PhysicsWorld();
    const shape = new BoxShape(2, 2);
    const parent = world.add(new PhysicsBody({ position: v(0, y), colliders: [{ shape }] }));
    const planar = new Fracture2D(shape, cuts).activate(world, parent, diagonal.impact);
    const space = new PhysicsWorld3D();
    const cube = new BoxShape3D(v(1, 1, 1));
    const solid = space.add(new PhysicsBody3D({ shape: cube, position: v(0, y), mass: 4 }));
    const spatial = new Fracture3D(cube, cuts).activate(space, solid, diagonal.impact);

    // The impact passes through the world origin. Spin must cancel orbital momentum there.
    const a = planar.bodies[1];
    const b = spatial.bodies[1];
    expect(a.inertia * a.angularVelocity).toBe(y * diagonal.impact.impulse.x);
    expect(b.inertia.z * b.angularVelocity.z).toBe(y * diagonal.impact.impulse.x);
    expect(a.worldCenterOfMassY * (a.mass * a.linearVelocityX) - a.worldCenterOfMassX * (a.mass * a.linearVelocityY)).toBe(
      a.inertia * a.angularVelocity,
    );
    expect(b.centerOfMass.y * (b.mass * b.linearVelocity.x) - b.centerOfMass.x * (b.mass * b.linearVelocity.y)).toBe(
      b.inertia.z * b.angularVelocity.z,
    );
    world.destroy();
    space.destroy();
  });

  it('preserves world angular momentum when a large transverse impulse and translation are both representable', () => {
    const impact = { fragment: 1, point: v(), impulse: v(0, 1e11) };
    const world = new PhysicsWorld();
    const shape = new BoxShape(2, 2);
    const parent = world.add(new PhysicsBody({ colliders: [{ shape }] }));
    parent.linearVelocityY = 4;
    const planar = new Fracture2D(shape, [cut]).activate(world, parent, impact);
    const space = new PhysicsWorld3D();
    const cube = new BoxShape3D(v(1, 1, 1));
    const solid = space.add(new PhysicsBody3D({ shape: cube, mass: 4, linearVelocity: v(0, 4) }));
    const spatial = new Fracture3D(cube, [cut]).activate(space, solid, impact);

    expect(planar.bodies.map(b => b.linearVelocityY)).toEqual([4, 5e10 + 4]);
    expect(spatial.bodies.map(b => b.linearVelocity.y)).toEqual([4, 5e10 + 4]);
    expect(planar.bodies.map(b => b.inertia * b.angularVelocity + b.mass * b.worldCenterOfMassX * b.linearVelocityY)).toEqual([-4, 4]);
    expect(spatial.bodies.map(b => b.inertia.z * b.angularVelocity.z + b.mass * b.centerOfMass.x * b.linearVelocity.y)).toEqual([-4, 4]);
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

  it('keeps a finite planar mass representable when splitting it for the first moment check', () => {
    const world = new PhysicsWorld();
    const shape = new BoxShape(2, 2);
    const parent = world.add(new PhysicsBody({ colliders: [{ shape, density: 1e301 }] }));
    parent.linearVelocityY = 4;
    const group = new Fracture2D(shape, [cut]).activate(world, parent);
    expect(group.bodies.map(b => b.mass)).toEqual([2e301, 2e301]);
    expect(group.bodies.map(b => b.linearVelocityY)).toEqual([4, 4]);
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
