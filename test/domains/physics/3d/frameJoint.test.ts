import {
  CylindricalJoint3D,
  GenericJoint3D,
  PhysicsBody3D,
  PhysicsWorld3D,
  PlanarJoint3D,
  UniversalJoint3D,
} from '@codexo/exojs/physics/3d';
import { expect, it } from 'vitest';

import type { Joint } from '../../../../src/physics/3d/Joint3D';
import { dot, Rot, Vec } from '../../../../src/physics/3d/math';
import { sphere, step, turnZ, v } from './fixtures';

const setup = () => {
  const w = new PhysicsWorld3D({ gravity: v() });
  const a = w.add(new PhysicsBody3D({ type: 'static', shape: sphere(0.1) }));
  const b = w.add(new PhysicsBody3D({ shape: sphere(0.2) }));

  return { a, b, w };
};

it('leaves the drive unchanged when a contact modifier cannot edit a joint', () => {
  let visited = false;
  const w = new PhysicsWorld3D({
    gravity: v(),
    substeps: 1,
    contactModifier() {
      visited = true;
      expect(() => joint.setAxisDrive('x', { position: 1, stiffness: 100, damping: 1, maxForce: 100 })).toThrow(/visiting contacts/);
    },
  });
  const a = w.add(new PhysicsBody3D({ type: 'static', shape: sphere(0.1), mask: 0 }));
  const b = w.add(new PhysicsBody3D({ shape: sphere(0.1), mask: 0 }));
  const joint = w.addJoint(new GenericJoint3D({ a, b, axes: {} }));
  w.add(new PhysicsBody3D({ type: 'static', shape: sphere(0.1), position: v(5) }));
  w.add(new PhysicsBody3D({ shape: sphere(0.1), position: v(5.199) }));
  w.step(1 / 60);
  expect(visited).toBe(true);
  expect(b.linearVelocity.x).toBe(0);
});

it('uses rotated local axes and decouples slack, locked and driven coordinates', () => {
  const { a, b, w } = setup();
  const j = w.addJoint(
    new GenericJoint3D({
      a,
      b,
      frameA: turnZ(Math.PI / 2),
      axes: { x: { min: -0.5, max: 1 }, y: 'locked', rx: 'locked', ry: 'locked', rz: 'locked' },
    }),
  );
  j.setAxisDrive('x', { position: 2, stiffness: 300, damping: 20, maxForce: 50 });
  b.setVelocity(v(1, 0, 2), v(1, 2, 3));
  step(w, 60);
  expect(b.position.x).toBeCloseTo(0, 8);
  expect(b.position.y).toBeCloseTo(1, 8);
  expect(b.position.z).toBeCloseTo(2, 8);
  expect(b.rotation.w).toBeCloseTo(1, 8);
  j.setAxisDrive('x', null);
  b.setVelocity(v(0, -2));
  step(w, 60);
  expect(b.position.y).toBeCloseTo(-0.5, 8);
  expect(() => j.setAxisDrive('y', null)).toThrow();
  expect(() => new GenericJoint3D({ a, b, axes: { z: { min: 2, max: 1 } } })).toThrow();
  expect(() => new GenericJoint3D({ a, b, frameB: { ...v(), w: 0 }, axes: {} })).toThrow();
});

it('tracks an unwrapped target through a full revolution', () => {
  const { a, b, w } = setup();
  w.addJoint(
    new GenericJoint3D({
      a,
      b,
      axes: { rx: 'locked', ry: 'locked', rz: { drive: { position: 2 * Math.PI + 0.5, stiffness: 1, damping: 0.25, maxForce: 1 } } },
    }),
  );
  let peak = 0;

  for (let i = 0; i < 240; i++) {
    w.step(1 / 60);
    peak = Math.max(peak, Math.abs(b.rotation.z));
  }

  expect(peak).toBeGreaterThan(0.99);
  expect(Math.abs(b.rotation.z)).toBeCloseTo(Math.sin(0.25), 5);
});

it.each([PlanarJoint3D, CylindricalJoint3D])('keeps only the intended translation and spin', JointType => {
  const { a, b, w } = setup();
  w.addJoint(new JointType({ a, b }));
  b.setVelocity(v(1, 2, 3), v(1, 2, 4));
  step(w, 60);
  const planar = JointType === PlanarJoint3D;
  expect(b.position.x).toBeCloseTo(planar ? 1 : 0, 8);
  expect(b.position.y).toBeCloseTo(planar ? 2 : 0, 8);
  expect(b.position.z).toBeCloseTo(planar ? 0 : 3, 8);
  expect(b.angularVelocity.z).toBeCloseTo(4, 8);
  expect(Math.hypot(b.angularVelocity.x, b.angularVelocity.y)).toBeLessThan(1e-8);
});

it('maintains perpendicular universal axes under coupled angular motion', () => {
  const { a, b, w } = setup();
  w.addJoint(new UniversalJoint3D({ a, b }));
  b.setVelocity(v(1, 2), v(3, 2, 6));
  let worst = 0;

  for (let i = 0; i < 120; i++) {
    w.step(1 / 60);
    const y = new Vec().rotate(v(0, 1), b.rotation);
    worst = Math.max(worst, Math.abs(y.x));
  }

  expect(worst).toBeLessThan(0.001);
  expect(Math.hypot(b.position.x, b.position.y, b.position.z)).toBeLessThan(1e-9);
  expect(Math.hypot(b.angularVelocity.x, b.angularVelocity.y, b.angularVelocity.z)).toBeGreaterThan(1);
});

it('matches the derivative of coupled rotation coordinates at finite swing', () => {
  const { a, b } = setup();
  const rotation = new Rot().read({ x: 0.15, y: -0.32, z: 0.54, w: 0.62 });
  const speed = v(1.7, -2.1, 3.8);
  const joint = new GenericJoint3D({
    a,
    b,
    frameB: { ...v(), w: 1 },
    axes: { rx: 'locked', ry: 'locked', rz: 'locked' },
  }) as unknown as Joint;
  b.teleport(v(), rotation);
  joint.prepare(1 / 240);

  const sample = (dt: number) => {
    const q = new Rot().copy(rotation);
    q.integrate(speed, dt);
    const s = Math.hypot(q.x, q.y, q.z);

    return new Vec().copy(q).scale((2 * Math.atan2(s, q.w)) / s);
  };

  const d = new Vec().sub(sample(1e-6), sample(-1e-6)).scale(5e5);

  for (const [index, expected] of [d.x, d.y, d.z].entries()) {
    expect(dot(joint._rows[index]!._axis, speed)).toBeCloseTo(expected, 8);
  }
});

it('caps the actual angular impulse at a coupled orientation', () => {
  const { w, a, b } = setup();
  const rotation = new Rot().read({ x: 0.6, y: 0.25, z: -0.1, w: 0.5 });
  b.teleport(v(), rotation);
  w.addJoint(
    new GenericJoint3D({
      a,
      b,
      frameB: { ...v(), w: 1 },
      axes: { rz: { drive: { position: 1, stiffness: 1e5, damping: 0, maxForce: 0.5 } } },
    }),
  );
  w.step(1 / 60);
  const speed = Math.sqrt(dot(b.angularVelocity, b.angularVelocity));
  expect(speed * b.inertia.x).toBeLessThanOrEqual(0.5 / 60 + 1e-12);
  expect(speed).toBeGreaterThan(0.4);
});
