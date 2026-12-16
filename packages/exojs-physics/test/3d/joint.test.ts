import { PhysicsWorld3D } from '@codexo/exojs/physics/3d';
import { describe, expect, it } from 'vitest';

import { box, sphere, step, turnZ, v } from './fixtures';

describe('Solver joints', () => {
  it('holds a hanging chain, wakes the entire chain and drops it when support is removed', () => {
    const w = new PhysicsWorld3D({ iterations: 12 });
    const base = w.createBody({ type: 'static', shape: sphere(0.1) });
    const links = Array.from({ length: 6 }, (_, i) => w.createBody({ shape: sphere(0.15), position: v(0, -1 - i) }));

    for (const [i, b] of links.entries()) {
      w.createJoint({ type: 'distance', a: links[i - 1] ?? base, b, length: 1 });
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
        const a = w.createBody({ type: 'static', shape: sphere(0.1) });
        const b = w.createBody({ shape: sphere(0.1), position: v(0, -1), allowSleep: false, mass });
        w.createJoint({ type: 'spring', a, b, frequency: 2, dampingRatio: 0.8 });
        step(w, 240);
        expect(b.position.y).toBeCloseTo(-1 - 9.81 / (4 * Math.PI) ** 2, 6);
      }
    }
  });
  it('locks relative orientation and local anchors in a moving reference frame', () => {
    const w = new PhysicsWorld3D();
    const a = w.createBody({ type: 'kinematic', shape: box() });
    const b = w.createBody({ shape: box(), position: v(1), rotation: turnZ(0.3) });
    w.createJoint({ type: 'fixed', a, b, anchorA: v(1) });
    step(w, 100);
    expect(b.sleeping).toBe(true);

    for (let i = 1; i <= 90; i++) {
      a.setTarget(v(1, 1), turnZ((i * Math.PI) / 180));
      w.step();
    }

    step(w, 120);
    expect(b.position.x).toBeCloseTo(1, 3);
    expect(b.position.y).toBeCloseTo(2, 3);
    expect(b.rotation.z).toBeCloseTo(Math.sin((Math.PI / 2 + 0.3) / 2), 4);
  });
  it('keeps a swinging ball anchor coincident and leaves rotation free', () => {
    const w = new PhysicsWorld3D();
    const a = w.createBody({ type: 'static', shape: sphere(0.1) });
    const b = w.createBody({ shape: box(), position: v(1) });
    w.createJoint({ a, b, type: 'ball', anchorB: v(-1) });
    step(w, 30);
    expect(b.position.y).toBeLessThan(-0.4);

    for (let i = 0; i < 1000; i++) {
      const q = b.rotation;
      expect(Math.hypot(b.position.x - 1 + 2 * q.z * q.z, b.position.y - 2 * q.w * q.z)).toBeLessThan(0.002);
      w.step();
    }
  });
  it('clamps a reversible hinge and enforces drive torque in SI units', () => {
    const w = new PhysicsWorld3D({ gravity: v() });
    const a = w.createBody({ type: 'static', shape: box() });
    const b = w.createBody({ shape: sphere(1), mass: 5 });
    const j = w.createJoint({ type: 'hinge', a, b, axis: v(0, 0, 1), min: -0.4, max: 0.7, motorSpeed: 2, maxForce: 4 });
    w.step();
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
    const a = w.createBody({ type: 'static', shape: box(), rotation: turnZ(Math.PI / 2) });
    const b = w.createBody({ shape: box() });
    const j = w.createJoint({ type: 'slider', a, b, axis: v(1), min: -1, max: 2, motorSpeed: 3, maxForce: 30 });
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
    const a = w.createBody({ type: 'static', shape: box() });
    const b = w.createBody({ shape: box() });
    const other = new PhysicsWorld3D().createBody({ shape: box() });
    expect(() => w.createJoint({ type: 'fixed', a, b: other })).toThrow();
    expect(() => w.createJoint({ type: 'hinge', axis: v(), a, b })).toThrow();
    expect(() => w.createJoint({ type: 'slider', axis: v(1), a, b, min: 2, max: 1 })).toThrow();
    expect(() => w.createJoint({ type: 'spring', frequency: NaN, a, b })).toThrow();
    const events: string[] = [];
    w.onEvent(e => events.push(e.type));
    w.step();
    const j = w.createJoint({ type: 'ball', a, b });
    w.step();
    expect(events).toEqual(['collisionenter', 'collisionexit']);
    j.destroy();
    j.destroy();
    const connected = w.createJoint({ type: 'ball', a, b, collideConnected: true });
    w.step();
    expect(events.at(-1)).toBe('collisionenter');
    w.destroy();
    expect(connected.destroyed).toBe(true);
    expect(() => connected.setMotor(1, 2)).toThrow();
  });
});

it('conserves center velocity under zero-length bilateral constraints at 1000:1 mass ratio', () => {
  const w = new PhysicsWorld3D({ gravity: v() });
  const a = w.createBody({ shape: box(), mass: 1000 });
  const b = w.createBody({ shape: sphere(), linearVelocity: v(0, 12, -34) });
  const joint = w.createJoint({ type: 'distance', a, b, length: 0 });
  w.step();

  for (const body of [a, b]) {
    expect(body.linearVelocity.y).toBeCloseTo(12 / 1001, 9);
    expect(body.linearVelocity.z).toBeCloseTo(-34 / 1001, 9);
  }

  a.setActive(false);
  b.applyImpulse(v(0, 2));
  w.step();
  expect(b.linearVelocity.y).toBeGreaterThan(2);
  a.setActive(true);
  step(w, 60);
  expect(b.position.y).toBeCloseTo(a.position.y, 4);
  a.destroy();
  expect(joint.destroyed).toBe(true);
});

it('keeps slow kinematic followers awake and free sliders accelerating', () => {
  const w = new PhysicsWorld3D({ gravity: v(0, -0.01) });
  const a = w.createBody({ type: 'kinematic', shape: sphere(), linearVelocity: v(0.01) });
  const b = w.createBody({ shape: sphere() });
  w.createJoint({ type: 'fixed', a, b });
  const base = w.createBody({ type: 'static', shape: box(), position: v(10) });
  const slider = w.createBody({ shape: box(), position: v(10) });
  w.createJoint({ type: 'slider', a: base, b: slider, axis: v(0, 1) });
  step(w, 240);
  expect(b.position.x).toBeCloseTo(0.04, 7);
  expect(slider.position.y).toBeCloseTo((-0.01 * 960 * 961) / (2 * 240 ** 2), 7);
});
it('bounds transient error in a hanging chain with a heavy terminal load', () => {
  const w = new PhysicsWorld3D();
  const a = w.createBody({ type: 'static', shape: sphere(0.1) });
  const b = w.createBody({ shape: sphere(0.1), position: v(0, -1) });
  const c = w.createBody({ shape: sphere(0.1), position: v(0, -2), mass: 100 });
  w.createJoint({ type: 'distance', a, b });
  w.createJoint({ type: 'distance', a: b, b: c });
  let worst = 0;

  for (let i = 0; i < 600; i++) {
    w.step();
    worst = Math.max(worst, Math.abs(c.position.y + 2));
  }

  expect(worst).toBeLessThan(0.006);
  expect(c.sleeping).toBe(true);
});

it('does not inject correction energy at the quaternion seam with a one-sided limit', () => {
  const w = new PhysicsWorld3D({ gravity: v() });
  const a = w.createBody({ shape: sphere(), type: 'static' });
  const b = w.createBody({ shape: sphere() });
  const j = w.createJoint({ type: 'hinge', a, b, axis: v(0, 0, 1), max: 0.7, motorSpeed: -1, maxForce: 1 });
  step(w, 600);
  expect(b.angularVelocity.z).toBeCloseTo(-1, 7);
  j.setMotor(2, 10);
  step(w, 400);
  expect(2 * Math.atan2(b.rotation.z, b.rotation.w)).toBeCloseTo(0.7, 5);
});

it('keeps a weakly accelerating pendulum awake', () => {
  const w = new PhysicsWorld3D({ gravity: v(0, -0.01) });
  const a = w.createBody({ shape: sphere(), type: 'static' });
  const b = w.createBody({ shape: sphere(), position: v(1) });
  w.createJoint({ type: 'distance', a, b });
  step(w, 240);
  expect(b.position.y).toBeLessThan(-0.079);
});
