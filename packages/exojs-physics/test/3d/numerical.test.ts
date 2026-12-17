import { ConeTwistJoint3D, PhysicsWorld3D, SphericalJoint3D } from '@codexo/exojs/physics/3d';
import { expect, it } from 'vitest';

import { Body } from '../../src/3d/Body';
import { dot, Vec } from '../../src/3d/math';
import { box, capsule, floor, sphere, step, turnZ, v } from './fixtures';

const momentum = (b: Body) => {
  const [x, y, z] = b.compound?.axes ?? b.axes;
  const w = b.angularVelocity,
    i = b.inertia;

  return new Vec()
    .add(x, i.x * dot(x, w))
    .add(y, i.y * dot(y, w))
    .add(z, i.z * dot(z, w));
};

it('preserves world momentum across free flight and applies torque once per interval', () => {
  for (const shape of [box(0.15, 0.5, 1.2), capsule(0.001, 1), box(1, 1, 1 + 1e-10), sphere()]) {
    const b = new Body({ shape, rotation: turnZ(0.37), angularVelocity: v(1, 10, 0.05), allowSleep: false });
    const start = momentum(b);
    const energy = dot(start, b.angularVelocity);
    const w = b.angularVelocity;

    for (let i = 0; i < 1200; i++) {
      b.integrate(1 / 240, false);
    }

    expect(b.angularVelocity).toBe(w);
    expect(Math.abs(dot(momentum(b), w) / energy - 1)).toBeLessThan(0.001);
    const torque = v(0.1, 0.2, -0.3);
    b.applyTorque(torque);
    b.accelerate(v(), 0.01);
    b.integrate(0.00273, false);
    b.integrate(0.00727, false);
    const error = momentum(b).add(start, -1).add(torque, -0.01);
    expect(Math.sqrt(dot(error, error))).toBeLessThan(1e-8);
  }
});

it('bounds unresolved travel and handles rotated compound principal axes', () => {
  const b = new Body({ shape: box(0.1, 0.4, 0.7), angularVelocity: v(50, 150, 30), rotation: turnZ(0.3) });
  b.addCollider({ shape: sphere(), offset: v(0.7, 0.4), mass: 2 });
  const start = momentum(b);
  const energy = dot(start, b.angularVelocity);
  b.integrate(1, false);
  expect(dot(momentum(b), b.angularVelocity) / energy).toBeCloseTo(1, 10);

  for (let i = 0; i < 100; i++) {
    b.integrate(0.0005, false);
  }

  const error = momentum(b).add(start, -1);
  expect(Math.sqrt(dot(error, error))).toBeLessThan(1e-8);
});
it('does not turn a displaced pivot into kinetic energy', () => {
  const world = new PhysicsWorld3D({ gravity: v() });
  const a = world.add(new Body({ type: 'static', shape: sphere() }));
  const b = world.add(new Body({ shape: sphere(), position: v(0.25) }));
  world.addJoint(new SphericalJoint3D({ a, b }));
  world.step(1 / 60);
  expect(b.linearVelocity.x).toBe(0);
  step(world, 30);
  expect(Math.abs(b.position.x)).toBeLessThan(1e-6);
});

it('predicts a tangential shock across alignment', () => {
  for (const angle of [0, 1e-9, 0.15]) {
    const world = new PhysicsWorld3D({ gravity: v(), iterations: 24 });
    const a = world.add(new Body({ type: 'static', shape: sphere() }));
    const b = world.add(new Body({ shape: sphere() }));
    world.addJoint(new ConeTwistJoint3D({ a, b, axis: v(0, 0, 1), swing: 0.6, min: -0.35, max: 0.8 }));
    b.teleport(v(), { x: Math.sin(angle / 2), y: 0, z: 0, w: Math.cos(angle / 2) });
    b.setVelocity(v(), v(0, 600));
    world.step(1 / 60);
    expect(2 * Math.asin(Math.hypot(b.rotation.x, b.rotation.y))).toBeLessThanOrEqual(0.600001);
  }
});

it('recovers an offset pivot without sagitta or physical spin', () => {
  const world = new PhysicsWorld3D({ gravity: v(), iterations: 24 });
  const a = world.add(new Body({ type: 'static', shape: sphere(0.25) }));
  const b = world.add(new Body({ shape: sphere(0.25), position: v(0, 0.5) }));
  const arm = v(0, -0.5);
  world.addJoint(new ConeTwistJoint3D({ a, b, axis: v(0, 1), anchorB: arm, swing: 0.6, min: -0.5, max: 0.5 }));
  const q = turnZ(1.1);
  b.teleport(new Vec().rotate(arm, q).scale(-1), q);

  for (let i = 0; i < 120; i++) {
    world.step(1 / 60);
    const gap = new Vec().rotate(arm, b.rotation).add(b.position);
    expect(dot(gap, gap)).toBeLessThan(1e-20);
    expect(dot(b.angularVelocity, b.angularVelocity)).toBe(0);
  }
});

it('resists patch spin while preserving point spin and rolling without slip', () => {
  for (const shape of [box(), sphere()]) {
    const world = new PhysicsWorld3D();
    floor(world);
    const b = world.add(new Body({ shape, position: v(0, 0.5), angularVelocity: v(0, 4), allowSleep: false }));
    step(world, 120);
    expect(b.angularVelocity.y).toBeCloseTo(shape.type === 'box' ? 0 : 4, 6);
  }

  const world = new PhysicsWorld3D();
  floor(world);
  const b = world.add(new Body({ shape: sphere(), position: v(0, 0.5), linearVelocity: v(2), angularVelocity: v(0, 0, -4) }));
  step(world, 120);
  expect(b.linearVelocity.x).toBeCloseTo(2, 8);
  expect(b.angularVelocity.z).toBeCloseTo(-4, 8);
});

it('conserves orbital momentum through an oblique elastic collision', () => {
  const world = new PhysicsWorld3D({ gravity: v(), iterations: 16, restitutionThreshold: 0 });
  const options = { shape: sphere(), friction: 0, restitution: 1 };
  const a = world.add(new Body({ ...options, mass: 2, position: v(-1.5), linearVelocity: v(4) }));
  const b = world.add(new Body({ ...options, mass: 3, position: v(1.5, 0.2), linearVelocity: v(-2) }));
  const angular = () =>
    new Vec().cross(a.position, a.linearVelocity).scale(a.mass).add(new Vec().cross(b.position, b.linearVelocity), b.mass).z;
  const before = angular();
  step(world, 60);
  expect(angular()).toBeCloseTo(before, 9);
});
