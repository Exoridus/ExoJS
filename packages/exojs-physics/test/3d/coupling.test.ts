import { GearJoint3D, PhysicsBody3D, PhysicsWorld3D, PulleyJoint3D } from '@codexo/exojs/physics/3d';
import { expect, it } from 'vitest';

import { sphere, step, v } from './fixtures';

const setup = () => {
  const w = new PhysicsWorld3D({ gravity: v() });
  const a = w.add(new PhysicsBody3D({ shape: sphere(0.5), position: v(0, 20) }));
  const b = w.add(new PhysicsBody3D({ shape: sphere(0.5), position: v(30, 20) }));

  return { a, b, w };
};

it.each([-2, 2])('transmits a signed gear ratio of %i across perpendicular shafts with winding', ratio => {
  const { a, b, w } = setup();
  a.setVelocity(v(), v(10));
  const j = w.addJoint(new GearJoint3D({ a, b, axisA: v(1), axisB: v(0, 0, 1), ratio }));
  step(w, 180);
  expect(a.angularVelocity.x).toBeCloseTo(8, 8);
  expect(b.angularVelocity.z).toBeCloseTo(-8 / ratio, 8);
  expect(Math.abs(a.rotation.x)).toBeCloseTo(Math.abs(Math.sin(12)), 7);
  expect(Math.abs(b.rotation.z)).toBeCloseTo(Math.abs(Math.sin(12 / ratio)), 7);
  w.remove(a);
  expect(j.attached).toBe(false);
});

it('limits weighted pulley travel in distinct directions and releases both legs when slack', () => {
  const { a, b, w } = setup();
  w.addJoint(new PulleyJoint3D({ a, b, guideA: v(), guideB: v(10, 20), ratio: 2 }));
  a.setVelocity(v(0, 10));
  step(w, 60);
  expect(a.position.y + 2 * (b.position.x - 10)).toBeCloseTo(60, 8);
  expect(a.linearVelocity.y).toBeCloseTo(8, 8);
  expect(b.linearVelocity.x).toBeCloseTo(-4, 8);
  a.setVelocity(v(0, -1));
  b.setVelocity(v(-2));
  w.step(1 / 60);
  expect(a.linearVelocity.y).toBeCloseTo(-1, 8);
  expect(b.linearVelocity.x).toBeCloseTo(-2, 8);
});

it('reports pulley load on the high-ratio leg and rejects invalid geometry', () => {
  const { a, b, w } = setup();
  const opts = { a, b, guideA: v(), guideB: v(10, 20), ratio: 2 };
  expect(() => new PulleyJoint3D({ ...opts, ratio: 0 })).toThrow();
  expect(() => new PulleyJoint3D({ ...opts, length: -1 })).toThrow();
  expect(() => new GearJoint3D({ a, b, axisA: v(1), axisB: v(), ratio: 1 })).toThrow();
  expect(() => new GearJoint3D({ a, b, axisA: v(1), axisB: v(1), ratio: 0 })).toThrow();
  const joint = w.addJoint(new PulleyJoint3D({ ...opts, breakForce: 700 }));
  const loads: number[] = [];
  w.onJointBreak(e => loads.push(e.force));
  a.setVelocity(v(0, 10));
  w.step(1 / 60);
  expect(joint.attached).toBe(false);
  expect(loads[0]).toBeCloseTo(4 * 240, 7);
});
