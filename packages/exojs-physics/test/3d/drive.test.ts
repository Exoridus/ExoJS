import { DistanceJoint3D, PhysicsBody3D, PhysicsWorld3D, PrismaticJoint3D, RevoluteJoint3D } from '@codexo/exojs/physics/3d';
import { expect, it } from 'vitest';

import { sphere, step, v } from './fixtures';

const pair = (x = 0, substeps = 1) => {
  const w = new PhysicsWorld3D({ gravity: v(), substeps });
  const a = w.add(new PhysicsBody3D({ type: 'static', shape: sphere(0.1) }));
  const b = w.add(new PhysicsBody3D({ shape: sphere(1), mass: 2, position: v(x) }));

  return { w, a, b };
};

it('allows slack and arrests motion at either distance stop', () => {
  const { w, a, b } = pair(1);
  w.addJoint(new DistanceJoint3D({ a, b, minLength: 0.6, maxLength: 1.2 }));
  b.setVelocity(v(1));
  step(w, 6);
  expect(b.position.x).toBeCloseTo(1.1, 10);
  step(w, 20);
  expect(b.position.x).toBeCloseTo(1.2, 10);
  expect(b.linearVelocity.x).toBeCloseTo(0, 10);
  b.setVelocity(v(-2));
  step(w, 30);
  expect(b.position.x).toBeCloseTo(0.6, 10);
  expect(b.linearVelocity.x).toBeCloseTo(0, 10);
});

it.each([0, 2])('recovers a violated distance bound from %i without launching the bodies', x => {
  const { w, a, b } = pair(x);
  w.addJoint(new DistanceJoint3D({ a, b, minLength: 0.5, maxLength: 1 }));
  step(w, 60);
  expect(Math.hypot(b.position.x, b.position.y, b.position.z)).toBeCloseTo(x ? 1 : 0.5, 6);
  expect(Math.hypot(b.linearVelocity.x, b.linearVelocity.y, b.linearVelocity.z)).toBeLessThan(1e-10);
});

it('leaves a rope slack in compression and rejects ambiguous or invalid lengths', () => {
  const { w, a, b } = pair(0.8);
  expect(() => new DistanceJoint3D({ a, b, minLength: -1 })).toThrow(RangeError);
  expect(() => new DistanceJoint3D({ a, b, minLength: 2, maxLength: 1 })).toThrow(RangeError);
  expect(() => new DistanceJoint3D({ a, b, length: 1, maxLength: 2 })).toThrow(RangeError);
  w.addJoint(new DistanceJoint3D({ a, b, maxLength: 1 }));
  b.setVelocity(v(-1));
  step(w, 60);
  expect(b.position.x).toBeCloseTo(-0.2, 10);
});

it.each([1 / 30, 1 / 120])('matches a backward Euler slider with moving target at h=%f', h => {
  const { w, a, b } = pair(0.25);
  const j = w.addJoint(new PrismaticJoint3D({ a, b, axis: v(1) }));
  b.setVelocity(v(-1));
  j.setDrive({ position: 1, velocity: 2, stiffness: 300, damping: 4, maxForce: 1000 });
  w.step(h);
  const velocity = (-2 + h * (300 * 0.75 + 4 * 2)) / (2 + h * (4 + 300 * h));
  expect(b.linearVelocity.x).toBeCloseTo(velocity, 10);
  expect(b.position.x).toBeCloseTo(0.25 + h * velocity, 10);
  j.setDrive({ position: -2, stiffness: 0, damping: 0, maxForce: 100 });
  w.step(h / 2);
  expect(b.linearVelocity.x).toBeCloseTo(velocity, 10);
});

it('recovers a violated slider stop without adding physical speed', () => {
  const { w, a, b } = pair(2);
  w.addJoint(new PrismaticJoint3D({ a, b, axis: v(1), max: 1 }));
  step(w, 100);
  expect(b.position.x).toBeCloseTo(1, 8);
  expect(b.linearVelocity.x).toBe(0);
});

it('caps an implicit hinge drive, respects stops and supports release', () => {
  const { w, a, b } = pair(0, 4);
  const j = w.addJoint(new RevoluteJoint3D({ a, b, axis: v(0, 0, 1), min: -0.2, max: 0.4 }));
  const drive = { position: 1, stiffness: 1e5, damping: 30, maxForce: 2 };
  j.setDrive(drive);
  drive.position = -1;
  w.step(1 / 60);
  expect(b.angularVelocity.z).toBeCloseTo(2 / 0.8 / 60, 10);
  step(w, 100);
  expect(2 * Math.atan2(b.rotation.z, b.rotation.w)).toBeCloseTo(0.4, 6);
  expect(() => j.setDrive({ ...drive, damping: -1 })).toThrow(RangeError);
  j.setDrive(drive);
  step(w, 120);
  expect(2 * Math.atan2(b.rotation.z, b.rotation.w)).toBeCloseTo(-0.2, 6);
  j.setMotor(0, 0);
  b.setVelocity(v(), v(0, 0, 1));
  w.step(1 / 60);
  expect(b.angularVelocity.z).toBeCloseTo(1, 8);
});
