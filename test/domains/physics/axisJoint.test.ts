import { BoxShape, GearJoint, GenericJoint, PhysicsBody, PhysicsWorld, PulleyJoint } from '@codexo/exojs/physics/2d';
import { expect, it } from 'vitest';

const v = (x = 0, y = 0) => ({ x, y });
const body = (x = 0, y = 0) => new PhysicsBody({ position: v(x, y), colliders: [{ shape: new BoxShape(1, 1) }] });

it.each(['gear', 'slider', 'slack'])('keeps unsupported motion under low gravity awake for a %s joint', kind => {
  const w = new PhysicsWorld({ gravity: v(0, 10) });
  const bodyA = w.add(new PhysicsBody({ type: 'static' }));
  const bodyB = w.add(body());

  if (kind === 'gear') {
    w.addJoint(new GearJoint({ bodyA, bodyB, ratio: 1 }));
  } else if (kind === 'slider') {
    w.addJoint(new GenericJoint({ bodyA, bodyB, axes: { x: 'locked' } }));
  } else {
    w.addJoint(new PulleyJoint({ bodyA, bodyB, guideA: v(10), guideB: v(0, -10), length: 100 }));
  }

  for (let i = 0; i < 240; i++) {
    w.step(1 / 120);
  }

  expect(bodyB.linearVelocityY).toBeCloseTo(20, 7);
});

it('wakes a joint island when its kinematic boundary starts moving', () => {
  const w = new PhysicsWorld({ gravity: v(0, 10) });
  const a = w.add(new PhysicsBody({ type: 'kinematic' }));
  const b = w.add(body());
  w.addJoint(new GenericJoint({ bodyA: a, bodyB: b, axes: { x: 'locked', y: 'locked' } }));

  for (let i = 0; i < 100; i++) {
    w.step(1 / 120);
  }

  expect(b.isSleeping).toBe(true);
  a.linearVelocityX = 2;

  for (let i = 0; i < 120; i++) {
    w.step(1 / 120);
  }

  expect(b.x).toBeCloseTo(2, 6);
});

it('keeps a slow velocity drive running below the sleep threshold', () => {
  const w = new PhysicsWorld({ gravity: v() });
  const bodyA = w.add(new PhysicsBody({ type: 'static' }));
  const bodyB = w.add(body());
  const drive = { position: 0, velocity: 4, stiffness: 0, damping: 100, maxForce: 100 };
  w.addJoint(new GenericJoint({ bodyA, bodyB, axes: { x: { drive } } }));

  for (let i = 0; i < 240; i++) {
    w.step(1 / 120);
  }

  expect(bodyB.linearVelocityX).toBeCloseTo(4, 7);
});

it.each([1, 4])('transmits a signed rotation ratio without holding either origin, %i substeps', subStepCount => {
  const w = new PhysicsWorld({ gravity: v(), substeps: subStepCount });
  const a = w.add(body());
  const b = w.add(body(10));
  const options = { bodyA: a, bodyB: b, ratio: 2 };
  expect(() => new GearJoint({ ...options, ratio: 0 })).toThrow(RangeError);
  w.addJoint(new GearJoint(options));
  a.angularVelocity = 10;
  b.linearVelocityX = 1;

  for (let i = 0; i < 120; i++) {
    w.step(1 / 60);
  }

  expect(a.angle + 2 * b.angle).toBeCloseTo(0, 7);
  expect(a.angularVelocity).toBeCloseTo(8, 7);
  expect(b.angularVelocity).toBeCloseTo(-4, 7);
  expect(b.x).toBeCloseTo(12, 7);
});

it('limits weighted pulley travel, preserves slack and rejects a negative ratio', () => {
  const w = new PhysicsWorld({ gravity: v() });
  const a = w.add(body(0, 20));
  const b = w.add(body(30, 20));
  const options = { bodyA: a, bodyB: b, guideA: v(), guideB: v(30), ratio: 2 };
  expect(() => new PulleyJoint({ ...options, ratio: -1 })).toThrow(RangeError);
  w.addJoint(new PulleyJoint(options));
  a.linearVelocityY = 10;

  for (let i = 0; i < 60; i++) {
    w.step(1 / 60);
  }

  expect(a.y + 2 * b.y).toBeCloseTo(60, 7);
  expect(a.linearVelocityY).toBeCloseTo(8, 7);
  expect(b.linearVelocityY).toBeCloseTo(-4, 7);
  a.linearVelocityY = -1;
  b.linearVelocityY = -2;
  w.step(1 / 60);
  expect(a.linearVelocityY).toBeCloseTo(-1, 8);
  expect(b.linearVelocityY).toBeCloseTo(-2, 8);
});

it('uses a moving local frame and limits a driven coordinate without consuming angular freedom', () => {
  const w = new PhysicsWorld({ gravity: v() });
  const a = w.add(new PhysicsBody({ type: 'static', angle: Math.PI / 2 }));
  const b = w.add(body());
  const joint = w.addJoint(new GenericJoint({ bodyA: a, bodyB: b, axes: { x: { min: -2, max: 5 }, y: 'locked' } }));
  joint.setAxisDrive('x', { position: 10, stiffness: 300, damping: 20, maxForce: 200 });
  b.angularVelocity = 1;
  b.linearVelocityX = 3;

  for (let i = 0; i < 120; i++) {
    w.step(1 / 60);
  }

  expect(b.y).toBeCloseTo(5, 6);
  expect(b.x).toBeCloseTo(0, 6);
  expect(b.angle).toBeCloseTo(2, 7);
  expect(() => joint.setAxisDrive('y', null)).toThrow();
  joint.setAxisDrive('x', null);
  b.linearVelocityY = -2;
  w.step(1 / 60);
  expect(b.linearVelocityY).toBeCloseTo(-2, 7);
});

it('matches implicit rotation with a capped or released drive and changed timestep', () => {
  const w = new PhysicsWorld({ gravity: v(), substeps: 1 });
  const a = w.add(new PhysicsBody({ type: 'static' }));
  const b = w.add(body());
  const drive = { position: 1, velocity: 2, stiffness: 10, damping: 3, maxForce: 100 };
  const j = w.addJoint(new GenericJoint({ bodyA: a, bodyB: b, axes: { angle: { drive } } }));
  const h = 1 / 60;
  w.step(h);
  const speed = (h * 16) / (b.inertia + h * (3 + 10 * h));
  expect(b.angularVelocity).toBeCloseTo(speed, 8);
  j.setAxisDrive('angle', { ...drive, maxForce: 0.1 });
  w.step(h / 2);
  expect(b.angularVelocity).toBeCloseTo(speed + (0.1 * h) / 2 / b.inertia, 8);
  j.setAxisDrive('angle', null);
  w.step(h);
  expect(b.angularVelocity).toBeCloseTo(speed + (0.1 * h) / 2 / b.inertia, 8);
});
it.each([1, 4])('reports net support load once and allows callback reattachment with %i substeps', subStepCount => {
  const w = new PhysicsWorld({ gravity: v(0, 100), substeps: subStepCount });
  const a = w.add(new PhysicsBody({ type: 'static' }));
  const b = w.add(body());
  const options = { bodyA: a, bodyB: b, axes: { y: 'locked' } as const };
  expect(() => new GenericJoint({ ...options, breakForce: -1 })).toThrow(RangeError);
  const j = w.addJoint(new GenericJoint({ ...options, breakForce: 99 * b.mass }));
  const loads: number[] = [];
  w.onJointBreak.add(event => {
    expect(w.joints).not.toContain(j);
    expect(event.joint).toBe(j);
    expect(event.torque).toBe(0);
    loads.push(event.force);

    if (loads.length === 1) {
      w.addJoint(j);
    }
  });
  w.step(1 / 60);
  expect(loads).toHaveLength(1);
  expect(loads[0]).toBeCloseTo(100 * b.mass, 8);
  expect(w.joints).toContain(j);
  w.step(1 / 60);
  expect(loads).toHaveLength(2);
  expect(w.joints).not.toContain(j);
});

it('measures the greater gear torque at the second endpoint', () => {
  const w = new PhysicsWorld({ gravity: v(), substeps: 1 });
  const a = w.add(body());
  const b = w.add(body(20));
  a.angularVelocity = 10;
  const j = w.addJoint(new GearJoint({ bodyA: a, bodyB: b, ratio: 2, breakTorque: 3 * a.inertia * 60 }));
  const loads: number[] = [];
  w.onJointBreak.add(event => loads.push(event.torque));
  w.step(1 / 60);
  expect(loads[0]).toBeCloseTo(4 * b.inertia * 60, 8);
  expect(w.joints).not.toContain(j);
});
