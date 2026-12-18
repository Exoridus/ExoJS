import { BoxShape, GearJoint, GenericJoint, PhysicsBody, PhysicsWorld, PulleyJoint } from '@codexo/exojs/physics';
import { expect, it } from 'vitest';

const v = (x = 0, y = 0) => ({ x, y });
const body = (x = 0, y = 0) => new PhysicsBody({ position: v(x, y), colliders: [{ shape: new BoxShape(1, 1) }] });

it.each([1, 4])('transmits a signed rotation ratio without holding either origin, %i substeps', subStepCount => {
  const w = new PhysicsWorld({ gravity: v(), subStepCount });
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
  const w = new PhysicsWorld({ gravity: v(), subStepCount: 1 });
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
