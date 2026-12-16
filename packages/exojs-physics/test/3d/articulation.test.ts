import { type PhysicsBody3D, PhysicsWorld3D } from '@codexo/exojs/physics/3d';
import { expect, it } from 'vitest';

import { box, sphere, step, turnZ, v } from './fixtures';

const axis = v(0, 0, 1);
const limits = { type: 'cone-twist', axis, swing: 0.6, min: -0.35, max: 0.8 } as const;

const pair = (swing: number = limits.swing) => {
  const w = new PhysicsWorld3D({ gravity: v() });
  const a = w.createBody({ type: 'static', shape: box() });
  const b = w.createBody({ shape: sphere(1) });
  const joint = w.createJoint({ ...limits, a, b, swing });

  return { w, a, b, joint };
};

const swingOf = ({ rotation: q }: PhysicsBody3D) => 2 * Math.asin(Math.min(1, Math.hypot(q.x, q.y)));
const twistOf = ({ rotation: q }: PhysicsBody3D) => 2 * Math.atan2(q.z, q.w);

it('stops outward motion at each boundary and releases inward without cached drag', () => {
  const { w, b } = pair();
  b.setVelocity(v(), v(6));
  step(w, 30);
  expect(swingOf(b)).toBeCloseTo(0.6, 6);
  b.setVelocity(v(), v(-1));
  step(w, 6);
  expect(swingOf(b)).toBeCloseTo(0.5, 6);
  b.teleport(v(), turnZ(0));

  for (const speed of [5, -5, 1]) {
    b.setVelocity(v(), v(0, 0, speed));
    step(w, 18);
    expect(twistOf(b)).toBeCloseTo(speed === 5 ? 0.8 : speed === -5 ? -0.35 : -0.05, 6);
  }
});

it('uses the twist bisector at nonzero swing and ignores quaternion sign', () => {
  for (const sign of [-1, 1]) {
    const { w, b } = pair();
    const { z: s, w: c } = turnZ(0.6);
    const { z: t, w: d } = turnZ(0.8);
    b.teleport(v(), { x: sign * s * d, y: -sign * s * t, z: sign * c * t, w: sign * c * d });
    b.setVelocity(v(), v(3, -s * 4, c * 4));
    w.step();
    expect(swingOf(b)).toBeCloseTo(0.6, 7);
    expect(Math.abs(b.rotation.z)).toBeCloseTo(c * t, 7);
    expect(Math.hypot(b.angularVelocity.x, b.angularVelocity.y, b.angularVelocity.z)).toBeLessThan(1e-7);
  }
});

it('tracks a one-sided stop across multiple quaternion seams without winding the swing axis', () => {
  const { w, a, b, joint } = pair();
  joint.destroy();
  w.createJoint({ type: 'cone-twist', axis, swing: 0.6, max: 0.8, a, b });
  b.setVelocity(v(), v(0, 0, -5));
  step(w, 180);
  expect(b.angularVelocity.z).toBeCloseTo(-5, 7);
  b.setVelocity(v(), v(0, 0, 5));
  step(w, 200);
  expect(Math.abs(b.rotation.z)).toBeCloseTo(Math.sin(0.4), 6);
  expect(b.angularVelocity.z).toBeCloseTo(0, 7);
});

it('rejects invalid axes and angular ranges before connecting endpoints', () => {
  const { w, a, b, joint } = pair();
  joint.destroy();

  for (const bad of [
    { axis: v() },
    { axis: v(Infinity) },
    { swing: NaN },
    { swing: -1 },
    { swing: 3.15 },
    { min: -4 },
    { max: Infinity },
    { min: 1 },
  ]) {
    expect(() => w.createJoint({ ...limits, a, b, ...bad })).toThrow(RangeError);
  }

  expect(() => joint.setMotor(1, 2)).toThrow();
});
it('recovers from opposition and handles locked and fully open swing', () => {
  for (const epsilon of [0, -0, 1e-8, 0.0001]) {
    const { w, b } = pair();
    b.teleport(v(), { x: Object.is(epsilon, -0) ? -1 : 1, y: 0, z: 0, w: epsilon });
    step(w, 120);
    expect(swingOf(b)).toBeCloseTo(0.6, 4);
    expect(Math.abs(b.rotation.z)).toBeLessThan(1e-7);
  }

  for (const swing of [0, Math.PI]) {
    const { w, b } = pair(swing);
    b.setVelocity(v(), v(3));
    step(w, 30);
    expect(swingOf(b)).toBeCloseTo(swing === 0 ? 0 : 1.5, 6);
  }
});

it('captures a rotated local frame and respects changes to the center of mass far from the origin', () => {
  const w = new PhysicsWorld3D({ gravity: v(), iterations: 16 });
  const p = v(1e8, -1e8);
  const a = w.createBody({ type: 'static', shape: box(), position: p, rotation: turnZ(Math.PI / 2) });
  const b = w.createBody({ shape: sphere(0.2), position: v(p.x, p.y + 1), rotation: turnZ(-Math.PI / 2) });
  w.createJoint({ ...limits, a, b, axis: v(2), anchorA: v(1) });
  b.addCollider({ shape: sphere(0.15), offset: v(0.25), mass: 2 });
  b.setVelocity(v(), v(0, 8));
  step(w, 90);
  expect(b.position.x).toBeCloseTo(p.x, 5);
  expect(b.position.y).toBeCloseTo(p.y + 1, 5);
  expect(Math.hypot(b.rotation.x, b.rotation.y)).toBeCloseTo(Math.sin(0.4), 3);
});

it.each([0.001, 1000])('preserves momentum at mass ratio %s through repeated opposing impacts', mass => {
  const w = new PhysicsWorld3D({ gravity: v() });
  const a = w.createBody({ shape: sphere(1), mass });
  const b = w.createBody({ shape: sphere(1) });
  w.createJoint({ ...limits, a, b });

  for (let i = 0; i < 30; i++) {
    const impulse = v((i % 2 ? 1 : -1) * 10 * Math.min(mass, 1));
    const before = 0.2 * (mass * a.angularVelocity.x ** 2 + b.angularVelocity.x ** 2);
    b.applyAngularImpulse(impulse);
    a.applyAngularImpulse(v(-impulse.x));
    const energy = 0.2 * (mass * a.angularVelocity.x ** 2 + b.angularVelocity.x ** 2);
    step(w, 10);
    expect(mass * a.angularVelocity.x + b.angularVelocity.x).toBeCloseTo(0, 7);
    expect(0.2 * (mass * a.angularVelocity.x ** 2 + b.angularVelocity.x ** 2)).toBeLessThanOrEqual(energy + 1e-7);
    expect(before).toBeLessThan(1e-6);
  }
});

it('holds a closed four-bar loop under off-center impacts', () => {
  const w = new PhysicsWorld3D({ gravity: v(), iterations: 12 });
  const bodies = [v(), v(1), v(1, 1), v(0, 1)].map(position => w.createBody({ shape: sphere(0.22), position }));
  const links = bodies.map((a, i) => {
    const b = bodies[(i + 1) % 4]!;
    const x = (b.position.x - a.position.x) / 2,
      y = (b.position.y - a.position.y) / 2;
    w.createJoint({ ...limits, a, b, anchorA: v(x, y), anchorB: v(-x, -y) });

    return { a, b };
  });
  bodies[0]!.applyImpulse(v(0, 0, 9), v(0.2));
  step(w, 240);

  for (const { a, b } of links) {
    expect(Math.hypot(a.position.x - b.position.x, a.position.y - b.position.y, a.position.z - b.position.z)).toBeLessThan(1.002);
  }
});

it('keeps a deep island supported, propagates wake and releases disconnected links', () => {
  const w = new PhysicsWorld3D({ iterations: 24 });
  const root = w.createBody({ type: 'static', shape: sphere(0.1) });
  const links = [root];

  for (let i = 1; i <= 50; i++) {
    const b = w.createBody({ shape: sphere(0.2), position: v(0, -i) });
    w.createJoint({ ...limits, a: links[i - 1]!, b, axis: v(0, 1), anchorA: v(0, -0.5), anchorB: v(0, 0.5) });
    links.push(b);
  }

  step(w, 360);
  const last = links.at(-1)!;
  expect(last.position.y).toBeCloseTo(-50, 1);
  expect(links.slice(1).every(b => b.sleeping)).toBe(true);
  last.applyImpulse(v(5));
  expect(links.slice(1).every(b => !b.sleeping)).toBe(true);
  step(w, 90);

  for (let i = 1; i < links.length; i++) {
    const p = links[i - 1]!.position,
      q = links[i]!.position;
    expect(Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z)).toBeLessThan(1.005);
  }

  root.destroy();
  step(w, 60);
  expect(links[1]!.position.y).toBeLessThan(-4);
});

it('recreates stops without stale state after destroying either endpoint', () => {
  const w = new PhysicsWorld3D({ gravity: v() });

  for (let i = 0; i < 20; i++) {
    const a = w.createBody({ shape: sphere() });
    const b = w.createBody({ shape: sphere() });
    const j = w.createJoint({ ...limits, a, b });
    b.applyAngularImpulse(v(1));
    w.step();
    (i % 2 ? a : b).destroy();
    expect(j.destroyed).toBe(true);
    (i % 2 ? b : a).destroy();
  }

  expect(w.bodies).toHaveLength(0);
});
