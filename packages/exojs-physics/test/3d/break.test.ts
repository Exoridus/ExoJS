import { PhysicsBody3D, PhysicsWorld3D, RevoluteJoint3D, SphericalJoint3D } from '@codexo/exojs/physics/3d';
import { expect, it } from 'vitest';

import { sphere, step, v } from './fixtures';

it.each([1, 4, 8])('breaks once per attachment on the supported load with %i substeps', substeps => {
  const w = new PhysicsWorld3D({ gravity: v(0, -10), substeps });
  const a = w.add(new PhysicsBody3D({ type: 'static', shape: sphere(0.1) }));
  const b = w.add(new PhysicsBody3D({ shape: sphere(0.1), mass: 2, position: v(0, -1) }));
  const j = w.addJoint(new SphericalJoint3D({ a, b, anchorA: v(0, -1), breakForce: 19 }));
  const loads: number[] = [];
  const off = w.onJointBreak(e => {
    expect(e.joint).toBe(j);
    expect(j.attached).toBe(false);
    expect(e.torque).toBe(0);
    loads.push(e.force);
  });
  step(w, 2);
  expect(loads).toHaveLength(1);
  expect(loads[0]).toBeCloseTo(20, 10);
  b.teleport(v(0, -1));
  b.setVelocity(v());
  w.addJoint(j);
  w.step(1 / 120);
  expect(loads).toHaveLength(2);
  expect(loads[1]).toBeCloseTo(20, 10);
  expect(j.destroyed).toBe(false);
  off();
});

it('ignores positional recovery and does not count warm starts twice', () => {
  const w = new PhysicsWorld3D({ gravity: v(0, -10) });
  const a = w.add(new PhysicsBody3D({ type: 'static', shape: sphere(0.1) }));
  const b = w.add(new PhysicsBody3D({ shape: sphere(0.1), position: v(0, -1) }));
  const j = w.addJoint(new SphericalJoint3D({ a, b, breakForce: 10.01 }));
  step(w, 120);
  expect(j.attached).toBe(true);
  w.remove(b);
  expect(j.attached).toBe(false);
});

it('reports direct motor torque independently of the pivot force', () => {
  const w = new PhysicsWorld3D({ gravity: v() });
  const a = w.add(new PhysicsBody3D({ type: 'static', shape: sphere(0.1) }));
  const b = w.add(new PhysicsBody3D({ shape: sphere(1) }));
  expect(() => new SphericalJoint3D({ a, b, breakTorque: -1 })).toThrow(RangeError);
  const j = w.addJoint(new RevoluteJoint3D({ a, b, axis: v(1), motorSpeed: 5, maxForce: 3, breakTorque: 2 }));
  const loads: number[] = [];
  w.onJointBreak(e => loads.push(e.torque));
  w.step(1 / 60);
  expect(loads).toEqual([3]);
  expect(j.attached).toBe(false);
});

it('counts the reaction from a fast collision with a sleeping anchored body', () => {
  const w = new PhysicsWorld3D({ gravity: v(), substeps: 1 });
  const a = w.add(new PhysicsBody3D({ type: 'static', shape: sphere(0.05), position: v(0, 1) }));
  const b = w.add(new PhysicsBody3D({ shape: sphere(0.2) }));
  const j = w.addJoint(new SphericalJoint3D({ a, b, anchorA: v(0, -1), breakForce: 100 }));
  step(w, 60);
  expect(b.sleeping).toBe(true);
  const loads: number[] = [];
  w.onJointBreak(e => loads.push(e.force));
  w.add(new PhysicsBody3D({ shape: sphere(0.05), position: v(-1), linearVelocity: v(100) }));
  w.step(1 / 60);
  expect(loads).toHaveLength(1);
  expect(loads[0]).toBeGreaterThan(100);
  expect(j.attached).toBe(false);
});
