import {
  DistanceJoint3D,
  PhysicsBody3D,
  PhysicsWorld3D,
  PrismaticJoint3D,
  RevoluteJoint3D,
  SphericalJoint3D,
  SpringJoint3D,
  WeldJoint3D,
} from '@codexo/exojs/physics/3d';
import { describe, expect, it } from 'vitest';

import type { Joint } from '../../../../src/physics/3d/joint3D';
import { box, sphere, step, turnZ, v } from './fixtures';

describe('Solver joints', () => {
  it('holds a hanging chain, wakes the entire chain and drops it when support is removed', () => {
    const w = new PhysicsWorld3D({ iterations: 12 });
    const base = w.add(new PhysicsBody3D({ type: 'static', shape: sphere(0.1) }));
    const links = Array.from({ length: 6 }, (_, i) => w.add(new PhysicsBody3D({ shape: sphere(0.15), position: v(0, -1 - i) })));

    for (const [i, b] of links.entries()) {
      w.addJoint(new DistanceJoint3D({ a: links[i - 1] ?? base, b, length: 1 }));
    }

    step(w, 240);
    expect(links.every(b => b.sleeping)).toBe(true);
    const last = links.at(-1)!;
    expect(last.position.y).toBeCloseTo(-6, 2);
    last.applyImpulse(v(1));
    expect(links.every(b => !b.sleeping)).toBe(true);
    step(w, 240);

    for (const [i, b] of links.entries()) {
      const p = links[i - 1]?.position ?? base.position;
      expect(Math.hypot(b.position.x - p.x, b.position.y - p.y, b.position.z - p.z)).toBeCloseTo(1, 2);
    }

    base.destroy();
    const start = last.position.y;
    step(w, 60);
    expect(last.position.y).toBeLessThan(start - 2);
  });
  it('balances gravity with a mass-independent implicit spring', () => {
    for (const substeps of [1, 4, 8]) {
      for (const mass of [0.25, 250]) {
        const w = new PhysicsWorld3D({ substeps });
        const a = w.add(new PhysicsBody3D({ type: 'static', shape: sphere(0.1) }));
        const b = w.add(new PhysicsBody3D({ shape: sphere(0.1), position: v(0, -1), allowSleep: false, mass }));
        w.addJoint(new SpringJoint3D({ a, b, frequency: 2, dampingRatio: 0.8 }));
        step(w, 240);
        expect(b.position.y).toBeCloseTo(-1 - 9.81 / (4 * Math.PI) ** 2, 6);
      }
    }
  });
  it('locks relative orientation and local anchors in a moving reference frame', () => {
    const w = new PhysicsWorld3D();
    const a = w.add(new PhysicsBody3D({ type: 'kinematic', shape: box() }));
    const b = w.add(new PhysicsBody3D({ shape: box(), position: v(1), rotation: turnZ(0.3) }));
    w.addJoint(new WeldJoint3D({ a, b, anchorA: v(1) }));
    step(w, 100);
    expect(b.sleeping).toBe(true);

    for (let i = 1; i <= 90; i++) {
      a.setTarget(v(1, 1), turnZ((i * Math.PI) / 180));
      w.step(1 / 60);
    }

    step(w, 120);
    expect(b.position.x).toBeCloseTo(1, 3);
    expect(b.position.y).toBeCloseTo(2, 3);
    expect(b.rotation.z).toBeCloseTo(Math.sin((Math.PI / 2 + 0.3) / 2), 4);
  });
  it('keeps a swinging ball anchor coincident and leaves rotation free', () => {
    const w = new PhysicsWorld3D();
    const a = w.add(new PhysicsBody3D({ type: 'static', shape: sphere(0.1) }));
    const b = w.add(new PhysicsBody3D({ shape: box(), position: v(1) }));
    w.addJoint(new SphericalJoint3D({ a, b, anchorB: v(-1) }));
    step(w, 30);
    expect(b.position.y).toBeLessThan(-0.4);

    for (let i = 0; i < 1000; i++) {
      const q = b.rotation;
      expect(Math.hypot(b.position.x - 1 + 2 * q.z * q.z, b.position.y - 2 * q.w * q.z)).toBeLessThan(0.002);
      w.step(1 / 60);
    }
  });
  it('clamps a reversible hinge and enforces drive torque in SI units', () => {
    const w = new PhysicsWorld3D({ gravity: v() });
    const a = w.add(new PhysicsBody3D({ type: 'static', shape: box() }));
    const b = w.add(new PhysicsBody3D({ shape: sphere(1), mass: 5 }));
    const j = w.addJoint(new RevoluteJoint3D({ a, b, axis: v(0, 0, 1), min: -0.4, max: 0.7, motorSpeed: 2, maxForce: 4 }));
    w.step(1 / 60);
    expect(b.angularVelocity.z).toBeCloseTo(4 / 2 / 60, 9);
    step(w, 120);
    expect(2 * Math.atan2(b.rotation.z, b.rotation.w)).toBeCloseTo(0.7, 5);
    j.setMotor(-3, 50);
    step(w, 120);
    expect(2 * Math.atan2(b.rotation.z, b.rotation.w)).toBeCloseTo(-0.4, 5);
    expect(b.rotation.x).toBeCloseTo(0, 9);
  });
  it('constrains slider motion to a rotated axis and supports release', () => {
    const w = new PhysicsWorld3D();
    const a = w.add(new PhysicsBody3D({ type: 'static', shape: box(), rotation: turnZ(Math.PI / 2) }));
    const b = w.add(new PhysicsBody3D({ shape: box() }));
    const j = w.addJoint(new PrismaticJoint3D({ a, b, axis: v(1), min: -1, max: 2, motorSpeed: 3, maxForce: 30 }));
    b.applyImpulse(v(2, 0, -3), v(0, 1));
    step(w, 120);
    expect(b.position.y).toBeCloseTo(2, 4);
    expect(Math.hypot(b.position.x, b.position.z)).toBeLessThan(0.0001);
    expect(b.rotation.w).toBeCloseTo(1, 6);
    j.setMotor(0, 0);
    step(w, 120);
    expect(b.position.y).toBeCloseTo(-1, 4);
    j.destroy();
    step(w, 60);
    expect(b.position.y).toBeLessThan(-5);
  });
  it('filters connected pairs and validates lifetime, endpoint ownership and bad parameters', () => {
    const w = new PhysicsWorld3D({ gravity: v() });
    const a = w.add(new PhysicsBody3D({ type: 'static', shape: box() }));
    const b = w.add(new PhysicsBody3D({ shape: box() }));
    const other = new PhysicsWorld3D().add(new PhysicsBody3D({ shape: box() }));
    expect(() => w.addJoint(new WeldJoint3D({ a, b: other }))).toThrow();
    expect(() => w.addJoint(new RevoluteJoint3D({ axis: v(), a, b }))).toThrow();
    expect(() => w.addJoint(new PrismaticJoint3D({ axis: v(1), a, b, min: 2, max: 1 }))).toThrow();
    expect(() => w.addJoint(new SpringJoint3D({ frequency: NaN, a, b }))).toThrow();
    const events: string[] = [];
    w.onEvent(e => events.push(e.type));
    w.step(1 / 60);
    const j = w.addJoint(new SphericalJoint3D({ a, b }));
    w.step(1 / 60);
    expect(events).toEqual(['collisionenter', 'collisionexit']);
    j.destroy();
    j.destroy();
    const connected = w.addJoint(new SphericalJoint3D({ a, b, collideConnected: true }));
    w.step(1 / 60);
    expect(events.at(-1)).toBe('collisionenter');
    w.destroy();
    expect(connected.destroyed).toBe(true);
    expect(() => connected.setMotor(1, 2)).toThrow();
  });
});

it('conserves center velocity under zero-length bilateral constraints at 1000:1 mass ratio', () => {
  const w = new PhysicsWorld3D({ gravity: v() });
  const a = w.add(new PhysicsBody3D({ shape: box(), mass: 1000 }));
  const b = w.add(new PhysicsBody3D({ shape: sphere(), linearVelocity: v(0, 12, -34) }));
  const joint = w.addJoint(new DistanceJoint3D({ a, b, length: 0 }));
  w.step(1 / 60);

  for (const body of [a, b]) {
    expect(body.linearVelocity.y).toBeCloseTo(12 / 1001, 9);
    expect(body.linearVelocity.z).toBeCloseTo(-34 / 1001, 9);
  }

  a.setActive(false);
  b.applyImpulse(v(0, 2));
  w.step(1 / 60);
  expect(b.linearVelocity.y).toBeGreaterThan(2);
  a.setActive(true);
  step(w, 60);
  expect(b.position.y).toBeCloseTo(a.position.y, 4);
  a.destroy();
  expect(joint.destroyed).toBe(true);
});

it('keeps slow kinematic followers awake and free sliders accelerating', () => {
  const w = new PhysicsWorld3D({ gravity: v(0, -0.01) });
  const a = w.add(new PhysicsBody3D({ type: 'kinematic', shape: sphere(), linearVelocity: v(0.01) }));
  const b = w.add(new PhysicsBody3D({ shape: sphere() }));
  w.addJoint(new WeldJoint3D({ a, b }));
  const base = w.add(new PhysicsBody3D({ type: 'static', shape: box(), position: v(10) }));
  const slider = w.add(new PhysicsBody3D({ shape: box(), position: v(10) }));
  w.addJoint(new PrismaticJoint3D({ a: base, b: slider, axis: v(0, 1) }));
  step(w, 240);
  expect(b.position.x).toBeCloseTo(0.04, 7);
  expect(slider.position.y).toBeCloseTo((-0.01 * 960 * 961) / (2 * 240 ** 2), 7);
});

it('preserves axial spin and total angular momentum when damping transverse tension modes', () => {
  const shape = sphere(0.13);
  const a = new PhysicsBody3D({ shape, angularVelocity: v(3, 5, 1) });
  const b = new PhysicsBody3D({ shape, mass: 1000, position: v(0, -0.4), angularVelocity: v(-1, -3, 2) });
  const joint = new SphericalJoint3D({ a, b, anchorA: v(0, -0.2), anchorB: v(0, 0.2) }) as Joint;
  expect(b.inertia.x).toBe(b.inertia.y);
  expect(b.inertia.y).toBe(b.inertia.z);
  joint.prepare(1 / 240);
  joint._rows[1]!._impulse = -41;
  expect(joint.stabilizeTension()).toBe(false);
  joint._rows[1]!._impulse = 41;
  expect(joint.stabilizeTension()).toBe(true);
  expect(a.angularVelocity.y).toBe(5);
  expect(b.angularVelocity.y).toBe(-3);
  expect(Math.abs(a.angularVelocity.x - b.angularVelocity.x)).toBeLessThan(4);
  expect(Math.abs(a.angularVelocity.z - b.angularVelocity.z)).toBeLessThan(1);
  expect(a.inertia.x * a.angularVelocity.x + b.inertia.x * b.angularVelocity.x).toBeCloseTo(3 * a.inertia.x - b.inertia.x, 12);
  expect(a.inertia.z * a.angularVelocity.z + b.inertia.z * b.angularVelocity.z).toBeCloseTo(a.inertia.z + 2 * b.inertia.z, 12);
});

it.each([12, 50])('keeps %i spherical links connected under a 1000:1 swinging load', count => {
  const w = new PhysicsWorld3D({ sleepTime: 1e6 });
  const shape = sphere(0.13);
  const links = [w.add(new PhysicsBody3D({ type: 'static', shape }))];

  for (let i = 1; i <= count; i++) {
    const a = links[i - 1]!;
    const b = w.add(new PhysicsBody3D({ shape, position: v(0, -0.4 * i), mass: i === count ? 1000 : 1 }));
    links.push(b);
    const upper = v(0, -0.2);
    const lower = v(0, 0.2);
    w.addJoint(new SphericalJoint3D(i % 2 ? { a, b, anchorA: upper, anchorB: lower } : { a: b, b: a, anchorA: lower, anchorB: upper }));
  }

  const tip = links[count]!;
  let worst = 0;
  let peakSpeed = 0;

  for (let frame = 0; frame < 240; frame++) {
    if (frame % 30 === 0) {
      tip.applyImpulse(v(frame % 60 === 0 ? -2 : 2));
    }

    w.step(1 / 60);
    peakSpeed = Math.max(peakSpeed, Math.abs(tip.linearVelocity.y));

    for (let i = 1; i <= count; i++) {
      const a = links[i - 1]!;
      const b = links[i]!;
      const qa = a.rotation;
      const qb = b.rotation;
      const dx = a.position.x - b.position.x + 0.4 * (qa.z * qa.w + qb.z * qb.w);
      const dy = a.position.y - b.position.y - 0.4 + 0.4 * (qa.z ** 2 + qb.z ** 2);
      worst = Math.max(worst, Math.hypot(dx, dy));
    }
  }

  expect(worst).toBeLessThan(1e-5);
  expect(peakSpeed).toBeLessThan(0.001);
  w.destroy();
});

it('bounds transient error in a hanging chain with a heavy terminal load', () => {
  const w = new PhysicsWorld3D();
  const a = w.add(new PhysicsBody3D({ type: 'static', shape: sphere(0.1) }));
  const b = w.add(new PhysicsBody3D({ shape: sphere(0.1), position: v(0, -1) }));
  const c = w.add(new PhysicsBody3D({ shape: sphere(0.1), position: v(0, -2), mass: 100 }));
  w.addJoint(new DistanceJoint3D({ a, b }));
  w.addJoint(new DistanceJoint3D({ a: b, b: c }));
  let worst = 0;

  for (let i = 0; i < 600; i++) {
    w.step(1 / 60);
    worst = Math.max(worst, Math.abs(c.position.y + 2));
  }

  expect(worst).toBeLessThan(0.006);
  expect(c.sleeping).toBe(true);
});

it('does not inject correction energy at the quaternion seam with a one-sided limit', () => {
  const w = new PhysicsWorld3D({ gravity: v() });
  const a = w.add(new PhysicsBody3D({ shape: sphere(), type: 'static' }));
  const b = w.add(new PhysicsBody3D({ shape: sphere() }));
  const j = w.addJoint(new RevoluteJoint3D({ a, b, axis: v(0, 0, 1), max: 0.7, motorSpeed: -1, maxForce: 1 }));
  step(w, 600);
  expect(b.angularVelocity.z).toBeCloseTo(-1, 7);
  j.setMotor(2, 10);
  step(w, 400);
  expect(2 * Math.atan2(b.rotation.z, b.rotation.w)).toBeCloseTo(0.7, 5);
});

it('keeps a weakly accelerating pendulum awake', () => {
  const w = new PhysicsWorld3D({ gravity: v(0, -0.01) });
  const a = w.add(new PhysicsBody3D({ shape: sphere(), type: 'static' }));
  const b = w.add(new PhysicsBody3D({ shape: sphere(), position: v(1) }));
  w.addJoint(new DistanceJoint3D({ a, b }));
  step(w, 240);
  expect(b.position.y).toBeLessThan(-0.079);
});
