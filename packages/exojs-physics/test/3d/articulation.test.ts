import { type PhysicsBody3D, PhysicsWorld3D } from '@codexo/exojs/physics/3d';
import { expect, it } from 'vitest';

import type { Body } from '../../src/3d/Body';
import type { Joint } from '../../src/3d/Joint3D';
import { Rot, Vec } from '../../src/3d/math';
import { box, capsule, sphere, step, turnZ, v } from './fixtures';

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

it('preserves one-sided winding along the cone wall', () => {
  const { w, a, b, joint } = pair();
  joint.destroy();
  w.createJoint({ type: 'cone-twist', axis, swing: 0.6, a, b, max: 0.8 });
  b.teleport(v(), { x: Math.sin(0.3), y: 0, z: 0, w: Math.cos(0.3) });

  // Spinning about B's axis moves the twist while leaving the swing on the wall.
  const omega = v(0, 5 * Math.sin(0.6), -5 * Math.cos(0.6));
  b.setVelocity(v(), omega);
  step(w, 180);
  expect(b.angularVelocity.y).toBeCloseTo(omega.y, 9);
  expect(b.angularVelocity.z).toBeCloseTo(omega.z, 9);
  expect(swingOf(b)).toBeCloseTo(0.6, 9);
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
    // Split-impulse recovery settles on the initial side without injecting bounce velocity.
    expect(b.rotation.x * b.rotation.w).toBeGreaterThan(0);
    expect(Math.abs(b.angularVelocity.x)).toBeLessThan(1e-9);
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

it.each([1, -1])('reseeds wide limits when either endpoint teleports (%s)', sign => {
  const { w, a, b, joint } = pair();
  joint.destroy();
  w.createJoint({ ...limits, a, b, min: -1.8, max: 1.8 });

  for (const endpoint of [b, a]) {
    const start = turnZ(1.7 * sign);
    const end = turnZ(-1.7 * sign);
    endpoint.teleport(v(), start);
    w.step();
    endpoint.teleport(v(), { x: 0, y: 0, z: end.z * sign, w: end.w * sign });
    w.step();
    expect(b.angularVelocity.z).toBeCloseTo(0, 9);
    step(w, 59);
    expect(Math.atan2(Math.sin(twistOf(b)), Math.cos(twistOf(b)))).toBeCloseTo(endpoint === b ? -1.7 * sign : 0, 9);
    endpoint.teleport(v(), turnZ(0));
    w.step();
  }
});

it.each([1, -1])('keeps winding across collider edits and reseeds on teleport (%s)', sign => {
  const { w, a, b, joint } = pair();
  joint.destroy();
  w.createJoint({ type: 'cone-twist', axis, swing: 0.6, a, b, ...(sign > 0 ? { max: 0.8 } : { min: -0.8 }) });

  b.setVelocity(v(), v(0, 0, -sign * 6));
  step(w, 200);
  const added = b.addCollider({ shape: sphere(0.1) });
  b.setVelocity(v(), v(0, 0, sign * 5));
  step(w, 30);
  expect(b.angularVelocity.z).toBeCloseTo(sign * 5, 9);
  added.destroy();
  b.teleport(v(), { x: 0, y: 0, z: 0, w: sign });
  step(w, 30);
  expect(Math.atan2(Math.sin(twistOf(b)), Math.cos(twistOf(b)))).toBeCloseTo(sign * 0.8, 8);
  expect(b.angularVelocity.z).toBeCloseTo(0, 9);
});

it('reseeds after an inactive endpoint misses several revolutions', () => {
  const { w, a, b, joint } = pair();
  joint.destroy();
  w.createJoint({ type: 'cone-twist', axis, swing: 0.6, a, b, max: 0.8 });
  b.setVelocity(v(), v(0, 0, -6));
  step(w, 200);
  a.setActive(false);
  step(w, 50);
  b.setVelocity(v(), v(0, 0, 5));
  a.setActive(true);
  step(w, 30);
  expect(twistOf(b)).toBeCloseTo(0.8, 8);
  expect(b.angularVelocity.z).toBeCloseTo(0, 9);
});

it.each([1, -1])('keeps the open-cone stop after a dynamic pass near opposition (%s)', sign => {
  const { w, a, b, joint } = pair();
  joint.destroy();
  w.createJoint({ type: 'cone-twist', axis, swing: Math.PI, a, b, ...(sign > 0 ? { max: 0.5 } : { min: -0.5 }) });
  b.teleport(v(), { x: 0, y: Math.sin(sign * 0.0125), z: 0, w: Math.cos(0.0125) });
  b.setVelocity(v(), v(30));
  step(w, 30);

  // The next drive starts on the returning side of the antipodal pass.
  b.setVelocity(v(), v(0, 0, sign * 5));
  step(w, 30);
  const twist = 2 * Math.atan2(b.rotation.z, b.rotation.w);
  expect(Math.abs(Math.atan2(Math.sin(twist), Math.cos(twist)))).toBeLessThan(0.505);
});

it.each([1, -1])('uses pose twist through repeated antipodal chart transitions (%s)', sign => {
  const { w, a, b, joint } = pair();
  joint.destroy();
  const j = w.createJoint({
    type: 'cone-twist',
    axis,
    swing: Math.PI,
    a,
    b,
    ...(sign > 0 ? { max: 0.5 } : { min: -0.5 }),
  }) as Joint;
  const h = w.fixedDelta / w.substeps;
  const body = b as Body;

  // Prescribe samples directly to isolate coordinate tracking from the integrator.
  // q.w + i*q.z traces a circle around the singularity at fixed half-angle cosine.
  for (let pass = 0; pass < 16; pass++) {
    for (let i = 0; i <= 64; i++) {
      const t = (sign * (0.28 - (4 * Math.PI * i) / 64)) / 2;
      body.rotation.set(Math.sqrt(1 - 0.136 ** 2), 0, 0.136 * Math.sin(t), 0.136 * Math.cos(t));
      j.prepare(h);
    }

    expect(j['_angle']).toBeCloseTo(sign * 0.28, 12);
    const t = (sign * 0.55) / 2;
    body.rotation.set(Math.sqrt(1 - 0.136 ** 2), 0, 0.136 * Math.sin(t), 0.136 * Math.cos(t));
    body.setVelocity(v(), v());
    body.turn.copy(v());
    j.prepare(h);
    j.solve();
    const bisector = new Vec().rotate(axis, body.rotation).add(axis).normalize();
    const turn = body.turn;
    expect(sign * (bisector.x * turn.x + bisector.y * turn.y + bisector.z * turn.z)).toBeCloseTo((-0.22 * 0.05 * 0.136) / h, 11);
    expect(Math.hypot(body.angularVelocity.x, body.angularVelocity.y, body.angularVelocity.z)).toBe(0);
    expect(Math.abs(j['_rows'][3]!['_split'])).toBeGreaterThan(0);
    body.turn.copy(v());

    body.rotation.set(pass % 2 ? -1 : 1, 0, 0, 0);
    j.prepare(h);
    expect(j['_count']).toBe(3);
    expect(j['_rows'][3]!['_impulse']).toBe(0);
    expect(j['_rows'][3]!['_split']).toBe(0);

    body.rotation.set(0, 0, 0, 1);
    j.prepare(h);
    expect(j['_angle']).toBe(0);
  }
});

it('keeps projected inverse inertia positive in 256 rotated thin-body configurations', () => {
  const w = new PhysicsWorld3D({ gravity: v(), substeps: 1 });

  for (let i = 0; i < 256; i++) {
    const shape = i % 2 ? box(1e5, 1e-4, 1e-4) : capsule(1e-6, 1e4);
    const mass = i % 4 < 2 ? 1 : 1e-9;
    const q = new Rot().read({ x: Math.cos(i), y: Math.sin(i * 3), z: Math.cos(i * 7), w: Math.sin(i * 11) });
    const a = w.createBody({ shape, mass: 1e9, type: i % 4 < 2 ? 'static' : 'dynamic', rotation: q }) as Body;
    const b = w.createBody({ shape, mass, rotation: q }) as Body;
    const j = w.createJoint({ ...limits, a, b, swing: 0.3 }) as Joint;
    const pose = new Rot().mul(q, turnZ(-0.6));
    b.teleport(v(), pose);
    const moving = i % 8 >= 4;
    b.setVelocity(moving ? v(0.1, 0.2) : v(), moving ? v(0.1, -0.2, 0.3) : v());
    j.prepare(w.fixedDelta);
    expect(j['_count']).toBe(6);

    for (const row of j['_rows'].slice(3)) {
      let expected = 0;

      for (const body of [a, b]) {
        if (body.invMass) {
          const local = new Vec().rotate(row['_axis'], new Rot().inverse(body.colliderRotation));
          const { x, y, z } = body.inertia;
          expected += local.x ** 2 / x + local.y ** 2 / y + local.z ** 2 / z;
        }
      }

      expect(row['_mass']).toBeGreaterThan(0);
      // The reference uses quaternion conjugation, versus dot products with cached axes.
      expect(Math.abs(row['_mass'] / expected - 1)).toBeLessThan(1e-9);
    }

    w.step();
    expect(Number.isFinite(Math.hypot(b.angularVelocity.x, b.angularVelocity.y, b.angularVelocity.z))).toBe(true);

    if (moving) {
      expect(Math.abs(j['_rows'][0]!['_impulse'])).toBeGreaterThan(0);
    }

    b.destroy();
    a.destroy();
  }
});

it('clears a loaded stop before reentering a legal twist after opposition', () => {
  const { w, a, b, joint } = pair();
  joint.destroy();
  const j = w.createJoint({ ...limits, a, b, swing: Math.PI, min: -2.5, max: 2.5 }) as Joint;
  const h = w.fixedDelta / w.substeps;
  const body = b as Body;

  body.rotation.copy(turnZ(2.5));
  b.setVelocity(v(), v(0, 0, 4));
  j.prepare(h);
  j.solve();
  expect(j['_rows'][4]!['_impulse']).toBeLessThan(0);

  body.rotation.set(1, 0, 0, 1e-6);
  j.prepare(h);
  expect(j['_count']).toBe(3);
  body.rotation.copy(turnZ(-2.2));
  b.setVelocity(v(), v());
  j.prepare(h);
  j.warm();
  j.solve();
  expect(b.angularVelocity.z).toBeCloseTo(0, 12);
});

it.each([0, -1, NaN, Infinity])('drops a cached impulse for invalid angular inverse mass %s', invalid => {
  const { w, b, joint } = pair();
  const j = joint as Joint;
  const body = b as Body;
  const h = w.fixedDelta / w.substeps;
  b.teleport(v(), turnZ(0.8));
  b.setVelocity(v(), v(0, 0, 1));
  j.prepare(h);
  j.solve();

  const row = j['_rows'][5]!;
  expect(row['_impulse']).toBeLessThan(0);
  body['_inverseMoments'].set(invalid, invalid, invalid);
  body['_isotropic'] = false;
  b.setVelocity(v(), v(0, 0, 1));
  j.prepare(h);
  j.warm();
  j.solve();
  expect(row['_impulse']).toBe(0);
  expect(row['_split']).toBe(0);
  expect(b.angularVelocity.z).toBe(1);
});

it('preserves wound one-sided twist across dynamic cone-rim compliance', () => {
  const w = new PhysicsWorld3D({ gravity: v(), iterations: 24 });
  const a = w.createBody({ type: 'static', shape: sphere(0.5) });
  const b = w.createBody({ shape: sphere(0.5), mass: 1, position: v(0, 0, 1) });
  const c = w.createBody({ shape: sphere(0.5), mass: 20, position: v(0, 0, 2) });
  const j = w.createJoint({
    type: 'cone-twist',
    a,
    b,
    anchorA: v(0, 0, 0.5),
    anchorB: v(0, 0, -0.5),
    axis,
    swing: 0.6,
    max: 0.8,
  }) as Joint;
  w.createJoint({ type: 'ball', a: b, b: c, anchorA: v(0, 0, 0.5), anchorB: v(0, 0, -0.5) });

  // Wind B to ~-5 rad so its wrapped pose twist (+1.28) exceeds max=0.8 while lifted twist stays legal.
  b.setVelocity(v(), v(0, 0, -5));
  step(w, 60);
  expect(j['_angle']).toBeLessThan(-4.5);

  b.setVelocity(v(), v());
  c.setVelocity(v(6, 0, 0), v());
  let maxSwing = 0;

  for (let i = 0; i < 60; i++) {
    w.step();
    maxSwing = Math.max(maxSwing, swingOf(b));
    expect(j['_angle']).toBeCloseTo(-5, 1);
  }

  expect(maxSwing).toBeGreaterThan(0.605);
  expect(Math.abs(b.angularVelocity.z)).toBeLessThan(0.1);
});

it('recovers violated swing and twist limits on the initial side without injecting kinetic energy', () => {
  for (const err of [0.02, 0.05, 0.5]) {
    const { w, b } = pair();
    b.teleport(v(), { x: Math.sin((0.6 + err) / 2), y: 0, z: 0, w: Math.cos((0.6 + err) / 2) });

    for (let i = 0; i < 120; i++) {
      w.step();
      expect(b.rotation.x * b.rotation.w).toBeGreaterThan(0);
    }

    expect(swingOf(b)).toBeCloseTo(0.6, 5);
    expect(Math.abs(b.angularVelocity.x)).toBeLessThan(1e-9);
  }

  for (const err of [0.05, 0.7]) {
    const { w, b } = pair();
    b.teleport(v(), turnZ(0.8 + err));

    for (let i = 0; i < 120; i++) {
      w.step();
      expect(twistOf(b)).toBeGreaterThan(0.79);
    }

    expect(twistOf(b)).toBeCloseTo(0.8, 5);
    expect(Math.abs(b.angularVelocity.z)).toBeLessThan(1e-9);
  }

  // One-sided stop recovers without leaving a persistent inward spin.
  const { w, a, b, joint } = pair();
  joint.destroy();
  w.createJoint({ type: 'cone-twist', axis, swing: 0.6, max: 0.8, a, b });
  b.teleport(v(), turnZ(1.5));
  step(w, 120);
  expect(twistOf(b)).toBeCloseTo(0.8, 5);
  expect(Math.abs(b.angularVelocity.z)).toBeLessThan(1e-9);
});
