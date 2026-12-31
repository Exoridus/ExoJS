import {
  ConeTwistJoint3D,
  DistanceJoint3D,
  PhysicsBody3D,
  PhysicsWorld3D,
  PrismaticJoint3D,
  RevoluteJoint3D,
  SphericalJoint3D,
  SpringJoint3D,
  WeldJoint3D,
} from '@codexo/exojs/physics/3d';
import { expect, it } from 'vitest';

import type { Body } from '../../../../src/physics/3d/Body';
import type { Joint } from '../../../../src/physics/3d/Joint3D';
import { Rot, Vec } from '../../../../src/physics/3d/math';
import { box, capsule, sphere, step, turnZ, v } from './fixtures';

const axis = v(0, 0, 1);
const limits = { axis, swing: 0.6, min: -0.35, max: 0.8 } as const;

const pair = (swing: number = limits.swing) => {
  const w = new PhysicsWorld3D({ gravity: v() });
  const a = w.add(new PhysicsBody3D({ type: 'static', shape: box() }));
  const b = w.add(new PhysicsBody3D({ shape: sphere(1) }));
  const joint = w.addJoint(new ConeTwistJoint3D({ ...limits, a, b, swing }));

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
    w.step(1 / 60);
    expect(swingOf(b)).toBeCloseTo(0.6, 7);
    expect(Math.abs(b.rotation.z)).toBeCloseTo(c * t, 7);
    expect(Math.hypot(b.angularVelocity.x, b.angularVelocity.y, b.angularVelocity.z)).toBeLessThan(1e-7);
  }
});

it('tracks a one-sided stop across multiple quaternion seams without winding the swing axis', () => {
  const { w, a, b, joint } = pair();
  joint.destroy();
  w.addJoint(new ConeTwistJoint3D({ axis, swing: 0.6, max: 0.8, a, b }));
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
  w.addJoint(new ConeTwistJoint3D({ axis, swing: 0.6, a, b, max: 0.8 }));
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
    expect(() => w.addJoint(new ConeTwistJoint3D({ ...limits, a, b, ...bad }))).toThrow(RangeError);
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
  const a = w.add(new PhysicsBody3D({ type: 'static', shape: box(), position: p, rotation: turnZ(Math.PI / 2) }));
  const b = w.add(new PhysicsBody3D({ shape: sphere(0.2), position: v(p.x, p.y + 1), rotation: turnZ(-Math.PI / 2) }));
  w.addJoint(new ConeTwistJoint3D({ ...limits, a, b, axis: v(2), anchorA: v(1) }));
  b.addCollider({ shape: sphere(0.15), offset: v(0.25), mass: 2 });
  b.setVelocity(v(), v(0, 8));
  step(w, 90);
  expect(b.position.x).toBeCloseTo(p.x, 5);
  expect(b.position.y).toBeCloseTo(p.y + 1, 5);
  expect(Math.hypot(b.rotation.x, b.rotation.y)).toBeCloseTo(Math.sin(0.4), 3);
});

it.each([0.001, 1000])('preserves momentum at mass ratio %s through repeated opposing impacts', mass => {
  const w = new PhysicsWorld3D({ gravity: v() });
  const a = w.add(new PhysicsBody3D({ shape: sphere(1), mass }));
  const b = w.add(new PhysicsBody3D({ shape: sphere(1) }));
  w.addJoint(new ConeTwistJoint3D({ ...limits, a, b }));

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
  const bodies = [v(), v(1), v(1, 1), v(0, 1)].map(position => w.add(new PhysicsBody3D({ shape: sphere(0.22), position })));
  const links = bodies.map((a, i) => {
    const b = bodies[(i + 1) % 4]!;
    const x = (b.position.x - a.position.x) / 2,
      y = (b.position.y - a.position.y) / 2;
    w.addJoint(new ConeTwistJoint3D({ ...limits, a, b, anchorA: v(x, y), anchorB: v(-x, -y) }));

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
  const root = w.add(new PhysicsBody3D({ type: 'static', shape: sphere(0.1) }));
  const links = [root];

  for (let i = 1; i <= 50; i++) {
    const b = w.add(new PhysicsBody3D({ shape: sphere(0.2), position: v(0, -i) }));
    w.addJoint(new ConeTwistJoint3D({ ...limits, a: links[i - 1]!, b, axis: v(0, 1), anchorA: v(0, -0.5), anchorB: v(0, 0.5) }));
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
    const a = w.add(new PhysicsBody3D({ shape: sphere() }));
    const b = w.add(new PhysicsBody3D({ shape: sphere() }));
    const j = w.addJoint(new ConeTwistJoint3D({ ...limits, a, b }));
    b.applyAngularImpulse(v(1));
    w.step(1 / 60);
    (i % 2 ? a : b).destroy();
    expect(j.destroyed).toBe(true);
    (i % 2 ? b : a).destroy();
  }

  expect(w.bodies).toHaveLength(0);
});

it.each([1, -1])('reseeds wide limits when either endpoint teleports (%s)', sign => {
  const { w, a, b, joint } = pair();
  joint.destroy();
  w.addJoint(new ConeTwistJoint3D({ ...limits, a, b, min: -1.8, max: 1.8 }));

  for (const endpoint of [b, a]) {
    const start = turnZ(1.7 * sign);
    const end = turnZ(-1.7 * sign);
    endpoint.teleport(v(), start);
    w.step(1 / 60);
    endpoint.teleport(v(), { x: 0, y: 0, z: end.z * sign, w: end.w * sign });
    w.step(1 / 60);
    expect(b.angularVelocity.z).toBeCloseTo(0, 9);
    step(w, 59);
    expect(Math.atan2(Math.sin(twistOf(b)), Math.cos(twistOf(b)))).toBeCloseTo(endpoint === b ? -1.7 * sign : 0, 9);
    endpoint.teleport(v(), turnZ(0));
    w.step(1 / 60);
  }
});

it.each([1, -1])('keeps winding across collider edits and reseeds on teleport (%s)', sign => {
  const { w, a, b, joint } = pair();
  joint.destroy();
  w.addJoint(new ConeTwistJoint3D({ axis, swing: 0.6, a, b, ...(sign > 0 ? { max: 0.8 } : { min: -0.8 }) }));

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
  w.addJoint(new ConeTwistJoint3D({ axis, swing: 0.6, a, b, max: 0.8 }));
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
  w.addJoint(new ConeTwistJoint3D({ axis, swing: Math.PI, a, b, ...(sign > 0 ? { max: 0.5 } : { min: -0.5 }) }));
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
  const j = w.addJoint(
    new ConeTwistJoint3D({
      axis,
      swing: Math.PI,
      a,
      b,
      ...(sign > 0 ? { max: 0.5 } : { min: -0.5 }),
    }),
  ) as Joint;
  const h = 1 / 60 / w.substeps;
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
    const a = w.add(new PhysicsBody3D({ shape, mass: 1e9, type: i % 4 < 2 ? 'static' : 'dynamic', rotation: q })) as Body;
    const b = w.add(new PhysicsBody3D({ shape, mass, rotation: q })) as Body;
    const j = w.addJoint(new ConeTwistJoint3D({ ...limits, a, b, swing: 0.3 })) as Joint;
    const pose = new Rot().mul(q, turnZ(-0.6));
    b.teleport(v(), pose);
    const moving = i % 8 >= 4;
    b.setVelocity(moving ? v(0.1, 0.2) : v(), moving ? v(0.1, -0.2, 0.3) : v());
    j.prepare(1 / 60);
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

    w.step(1 / 60);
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
  const j = w.addJoint(new ConeTwistJoint3D({ ...limits, a, b, swing: Math.PI, min: -2.5, max: 2.5 })) as Joint;
  const h = 1 / 60 / w.substeps;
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
  const h = 1 / 60 / w.substeps;
  b.teleport(v(), turnZ(0.8));
  b.setVelocity(v(), v(0, 0, 1));
  j.prepare(h);
  j.solve();

  const row = j['_rows'][5]!;
  expect(row['_impulse']).toBeLessThan(0);
  body.inverseMoments.set(invalid, invalid, invalid);
  body.inertiaClass = 'triaxial';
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
  const a = w.add(new PhysicsBody3D({ type: 'static', shape: sphere(0.5) }));
  const b = w.add(new PhysicsBody3D({ shape: sphere(0.5), mass: 1, position: v(0, 0, 1) }));
  const c = w.add(new PhysicsBody3D({ shape: sphere(0.5), mass: 20, position: v(0, 0, 2) }));
  const j = w.addJoint(
    new ConeTwistJoint3D({
      a,
      b,
      anchorA: v(0, 0, 0.5),
      anchorB: v(0, 0, -0.5),
      axis,
      swing: 0.6,
      max: 0.8,
    }),
  ) as Joint;
  w.addJoint(new SphericalJoint3D({ a: b, b: c, anchorA: v(0, 0, 0.5), anchorB: v(0, 0, -0.5) }));

  // Wind B to ~-5 rad so its wrapped pose twist (+1.28) exceeds max=0.8 while lifted twist stays legal.
  b.setVelocity(v(), v(0, 0, -5));
  step(w, 60);
  expect(j['_angle']).toBeLessThan(-4.5);

  b.setVelocity(v(), v());
  c.setVelocity(v(6, 0, 0), v());
  let maxSwing = 0;

  for (let i = 0; i < 60; i++) {
    w.step(1 / 60);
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
      w.step(1 / 60);
      expect(b.rotation.x * b.rotation.w).toBeGreaterThan(0);
    }

    expect(swingOf(b)).toBeCloseTo(0.6, 5);
    expect(Math.abs(b.angularVelocity.x)).toBeLessThan(1e-9);
  }

  for (const err of [0.05, 0.7]) {
    const { w, b } = pair();
    b.teleport(v(), turnZ(0.8 + err));

    for (let i = 0; i < 120; i++) {
      w.step(1 / 60);
      expect(twistOf(b)).toBeGreaterThan(0.79);
    }

    expect(twistOf(b)).toBeCloseTo(0.8, 5);
    expect(Math.abs(b.angularVelocity.z)).toBeLessThan(1e-9);
  }

  // One-sided stop recovers without leaving a persistent inward spin.
  const { w, a, b, joint } = pair();
  joint.destroy();
  w.addJoint(new ConeTwistJoint3D({ axis, swing: 0.6, max: 0.8, a, b }));
  b.teleport(v(), turnZ(1.5));
  step(w, 120);
  expect(twistOf(b)).toBeCloseTo(0.8, 5);
  expect(Math.abs(b.angularVelocity.z)).toBeLessThan(1e-9);
});

const turnX = (radians: number) => ({ x: Math.sin(radians / 2), y: 0, z: 0, w: Math.cos(radians / 2) });

const bodyEnergy = (body: PhysicsBody3D): number => {
  const b = body as Body;

  if (!b.invMass) {
    return 0;
  }

  const lv = b.linearVelocity;
  const wLocal = new Vec().rotate(b.angularVelocity, new Rot().inverse(b.rotation));
  const inertia = b.inertia;

  return (
    0.5 * b.mass * (lv.x * lv.x + lv.y * lv.y + lv.z * lv.z) +
    0.5 * (inertia.x * wLocal.x * wLocal.x + inertia.y * wLocal.y * wLocal.y + inertia.z * wLocal.z * wLocal.z)
  );
};

const anchorSeparation = (
  a: PhysicsBody3D,
  anchorA: { x: number; y: number; z: number },
  b: PhysicsBody3D,
  anchorB: { x: number; y: number; z: number },
) => {
  const pa = new Vec().rotate(anchorA, a.rotation).add(a.position);
  const pb = new Vec().rotate(anchorB, b.rotation).add(b.position);

  return Math.hypot(pb.x - pa.x, pb.y - pa.y, pb.z - pa.z);
};

const relativeAngle = (a: PhysicsBody3D, b: PhysicsBody3D, ref: Rot): number => {
  const q = new Rot().mul(b.rotation, ref);
  q.mul(q, new Rot().inverse(a.rotation));

  return 2 * Math.acos(Math.min(1, Math.abs(q.w)));
};

it('couples split-impulse recovery across neighboring rigid bilateral joints in forward and reversed order', () => {
  const runChain = (
    neighbor: 'ball' | 'cone-twist' | 'fixed' | 'distance' | 'distance0' | 'slider',
    iterations: number,
    reversed: boolean,
    violation = 0.5,
  ) => {
    const w = new PhysicsWorld3D({ gravity: v(), iterations });
    const a = w.add(new PhysicsBody3D({ type: 'static', shape: sphere(0.3), position: v() }));
    const b = w.add(new PhysicsBody3D({ shape: sphere(0.3), mass: 1, position: v(0, 1) }));
    const cY = neighbor === 'distance' ? 2.5 : 2;
    const c = w.add(new PhysicsBody3D({ shape: sphere(0.3), mass: 1, position: v(0, cY) }));
    const makePrimary = () =>
      w.addJoint(
        new ConeTwistJoint3D({
          a,
          b,
          anchorA: v(0, 0.5),
          anchorB: v(0, -0.5),
          axis: v(0, 1),
          swing: 0.6,
          min: -0.5,
          max: 0.5,
        }),
      );

    const makeNeighbor = () => {
      if (neighbor === 'distance' || neighbor === 'distance0') {
        return w.addJoint(
          new DistanceJoint3D({
            a: b,
            b: c,
            anchorA: v(0, 0.5),
            anchorB: v(0, -0.5),
            length: neighbor === 'distance' ? 0.5 : 0,
          }),
        );
      }

      if (neighbor === 'slider') {
        return w.addJoint(
          new PrismaticJoint3D({
            a: b,
            b: c,
            anchorA: v(0, 0.5),
            anchorB: v(0, -0.5),
            axis: v(0, 1),
            min: -0.5,
            max: 0.5,
          }),
        );
      }

      const anchors = { a: b, b: c, anchorA: v(0, 0.5), anchorB: v(0, -0.5) };

      if (neighbor === 'cone-twist') {
        return w.addJoint(new ConeTwistJoint3D({ ...anchors, axis: v(0, 1), swing: 0.6, min: -0.5, max: 0.5 }));
      }

      return neighbor === 'ball' ? w.addJoint(new SphericalJoint3D({ ...anchors })) : w.addJoint(new WeldJoint3D({ ...anchors }));
    };

    if (reversed) {
      makeNeighbor();
      makePrimary();
    } else {
      makePrimary();
      makeNeighbor();
    }

    const q = turnX(0.6 + violation);
    const bPos = new Vec().rotate(v(0, 0.5), q).add(v(0, 0.5));
    const cPos = new Vec().rotate(v(0, cY - 0.5), q).add(v(0, 0.5));
    b.teleport(bPos, q);
    c.teleport(cPos, q);

    let maxErr = 0;
    let maxAngErr = 0;
    let peakW = 0;
    let peakV = 0;
    let peakKE = 0;
    const targetDist = neighbor === 'distance' ? 0.5 : 0;
    const ref = new Rot();

    for (let i = 0; i < 120; i++) {
      w.step(1 / 60);

      if (neighbor === 'slider') {
        const pa = new Vec().rotate(v(0, 0.5), b.rotation).add(b.position);
        const pb = new Vec().rotate(v(0, -0.5), c.rotation).add(c.position);
        const delta = new Vec().sub(pb, pa);
        const slideAxis = new Vec().rotate(v(0, 1), b.rotation);
        const along = delta.x * slideAxis.x + delta.y * slideAxis.y + delta.z * slideAxis.z;
        const perp = new Vec().copy(delta).add(slideAxis, -along);
        maxErr = Math.max(maxErr, Math.hypot(perp.x, perp.y, perp.z));
      } else {
        maxErr = Math.max(maxErr, Math.abs(anchorSeparation(b, v(0, 0.5), c, v(0, -0.5)) - targetDist));
      }

      if (neighbor === 'fixed' || neighbor === 'slider') {
        maxAngErr = Math.max(maxAngErr, relativeAngle(b, c, ref));
      }

      peakW = Math.max(
        peakW,
        Math.hypot(b.angularVelocity.x, b.angularVelocity.y, b.angularVelocity.z),
        Math.hypot(c.angularVelocity.x, c.angularVelocity.y, c.angularVelocity.z),
      );
      peakV = Math.max(
        peakV,
        Math.hypot(b.linearVelocity.x, b.linearVelocity.y, b.linearVelocity.z),
        Math.hypot(c.linearVelocity.x, c.linearVelocity.y, c.linearVelocity.z),
      );
      peakKE = Math.max(peakKE, bodyEnergy(b) + bodyEnergy(c));
    }

    return { maxErr, maxAngErr, peakW, peakV, peakKE };
  };

  for (const neighbor of ['ball', 'cone-twist', 'fixed', 'distance', 'distance0', 'slider'] as const) {
    const low = runChain(neighbor, 5, false);
    const high = runChain(neighbor, 24, false);
    expect(low.maxErr).toBeLessThan(0.06);
    expect(high.maxErr).toBeLessThan(0.045);
    expect(high.peakKE).toBeLessThan(15);
    expect(high.peakW).toBeLessThan(6);
    expect(high.peakV).toBeLessThan(5);

    if (neighbor === 'ball' || neighbor === 'distance' || neighbor === 'distance0') {
      expect(high.maxErr).toBeLessThan(0.015);
      expect(high.peakKE).toBeLessThan(0.5);
    }

    if (neighbor !== 'slider') {
      expect(high.maxErr).toBeLessThan(low.maxErr);

      // Pure pose recovery can reach exact zero at both budgets.
      if (low.peakKE === 0) {
        expect(high.peakKE).toBe(0);
      } else {
        expect(high.peakKE).toBeLessThan(low.peakKE);
      }
    }

    if (neighbor === 'fixed' || neighbor === 'slider') {
      expect(high.maxAngErr).toBeLessThan(0.12);
    }
  }

  for (const neighbor of ['ball', 'cone-twist', 'fixed'] as const) {
    const rev5 = runChain(neighbor, 5, true);
    const rev24 = runChain(neighbor, 24, true);
    expect(rev5.maxErr).toBeLessThan(0.03);
    expect(rev24.maxErr).toBeLessThan(0.025);
    expect(rev24.peakKE).toBeLessThan(2);

    if (neighbor !== 'fixed') {
      expect(rev24.maxErr).toBeLessThan(rev5.maxErr);

      if (rev5.peakKE === 0) {
        expect(rev24.peakKE).toBe(0);
      } else {
        expect(rev24.peakKE).toBeLessThan(rev5.peakKE);
      }
    }
  }

  // Ordinary gameplay rim overshoot (0.05 rad) stays tightly anchored with negligible velocity injection.
  const small = runChain('cone-twist', 24, false, 0.05);
  expect(small.maxErr).toBeLessThan(2e-3);
  expect(small.peakW).toBeLessThan(0.1);
  expect(small.peakKE).toBeLessThan(0.01);

  // Multiple simultaneously violated joints in a chain stay coupled and bounded.
  {
    const w = new PhysicsWorld3D({ gravity: v(), iterations: 24 });
    const a = w.add(new PhysicsBody3D({ type: 'static', shape: sphere(0.3) }));
    const b = w.add(new PhysicsBody3D({ shape: sphere(0.3), mass: 1, position: v(0, 1) }));
    const c = w.add(new PhysicsBody3D({ shape: sphere(0.3), mass: 1, position: v(0, 2) }));
    w.addJoint(new ConeTwistJoint3D({ a, b, anchorA: v(0, 0.5), anchorB: v(0, -0.5), axis: v(0, 1), swing: 0.6, min: -0.5, max: 0.5 }));
    w.addJoint(
      new ConeTwistJoint3D({
        a: b,
        b: c,
        anchorA: v(0, 0.5),
        anchorB: v(0, -0.5),
        axis: v(0, 1),
        swing: 0.6,
        min: -0.5,
        max: 0.5,
      }),
    );
    const q1 = turnX(1);
    const q2 = turnX(2);
    const bPos = new Vec().rotate(v(0, 0.5), q1).add(v(0, 0.5));
    const j2Pivot = new Vec().rotate(v(0, 0.5), q1).add(bPos);
    const cPos = new Vec().rotate(v(0, 0.5), q2).add(j2Pivot);
    b.teleport(bPos, q1);
    c.teleport(cPos, q2);
    let maxAnc = 0;
    let peakKE = 0;

    for (let i = 0; i < 120; i++) {
      w.step(1 / 60);
      maxAnc = Math.max(maxAnc, anchorSeparation(a, v(0, 0.5), b, v(0, -0.5)), anchorSeparation(b, v(0, 0.5), c, v(0, -0.5)));
      peakKE = Math.max(peakKE, bodyEnergy(b) + bodyEnergy(c));
    }

    expect(maxAnc).toBeLessThan(0.055);
    expect(peakKE).toBeLessThan(5);
  }

  // Compliant spring joints do not register rigid bilateral split coupling.
  {
    const w = new PhysicsWorld3D({ gravity: v(), iterations: 12 });
    const a = w.add(new PhysicsBody3D({ type: 'static', shape: sphere(0.3) }));
    const b = w.add(new PhysicsBody3D({ shape: sphere(0.3), mass: 1, position: v(0, 1) }));
    const c = w.add(new PhysicsBody3D({ shape: sphere(0.3), mass: 1, position: v(0, 2) })) as Body;
    const j1 = w.addJoint(
      new ConeTwistJoint3D({
        a,
        b,
        anchorA: v(0, 0.5),
        anchorB: v(0, -0.5),
        axis: v(0, 1),
        swing: 0.6,
        min: -0.5,
        max: 0.5,
      }),
    ) as Joint;
    const spring = w.addJoint(new SpringJoint3D({ a: b, b: c, length: 1, frequency: 4, dampingRatio: 0.5 })) as Joint;
    b.teleport(new Vec().rotate(v(0, 0.5), turnX(1.1)).add(v(0, 0.5)), turnX(1.1));
    const h = 1 / 60 / w.substeps;
    j1.prepare(h);
    spring.prepare(h);
    expect(spring['_bilateral']).toBe(0);
    j1.solve();
    spring.solve();
    expect(Math.hypot(c.push.x, c.push.y, c.push.z, c.turn.x, c.turn.y, c.turn.z)).toBe(0);
  }
});

it('couples contact-generated split pseudo-motion across attached joints without anchor tearing', () => {
  const w = new PhysicsWorld3D({ gravity: v(0, -9.81), iterations: 12 });
  w.add(new PhysicsBody3D({ type: 'static', shape: box(10, 0.5, 10), position: v(0, -0.5) }));
  const lower = w.add(new PhysicsBody3D({ shape: box(0.3, 0.3, 0.3), mass: 1, position: v(0, 0.22) }));
  const upper = w.add(new PhysicsBody3D({ shape: box(0.3, 0.3, 0.3), mass: 1, position: v(0, 0.82) }));
  w.addJoint(new WeldJoint3D({ a: lower, b: upper, anchorA: v(0, 0.3), anchorB: v(0, -0.3) }));

  let maxAnchor = 0;
  let peakKE = 0;

  for (let i = 0; i < 60; i++) {
    w.step(1 / 60);
    maxAnchor = Math.max(maxAnchor, anchorSeparation(lower, v(0, 0.3), upper, v(0, -0.3)));
    peakKE = Math.max(peakKE, bodyEnergy(lower) + bodyEnergy(upper));
  }

  expect(maxAnchor).toBeLessThan(1e-3);
  expect(peakKE).toBeLessThan(0.05);
  expect(lower.position.y).toBeGreaterThan(0.295);

  // Over-constrained static anchor overlapping a static floor stays finite with zero injected velocity.
  const w2 = new PhysicsWorld3D({ gravity: v(0, -9.81), iterations: 12 });
  w2.add(new PhysicsBody3D({ type: 'static', shape: box(10, 0.5, 10), position: v(0, -0.5) }));
  const anchor = w2.add(new PhysicsBody3D({ type: 'static', shape: sphere(0.1), position: v(0, 0.25) }));
  const body = w2.add(new PhysicsBody3D({ shape: sphere(0.3), mass: 1, position: v(0, 0.25) }));
  w2.addJoint(new ConeTwistJoint3D({ a: anchor, b: body, axis: v(0, 1), swing: 0.5, min: -0.5, max: 0.5 }));
  body.teleport(v(0, 0.25), turnX(1));
  step(w2, 60);
  expect(Math.hypot(body.linearVelocity.x, body.linearVelocity.y, body.linearVelocity.z)).toBeLessThan(1e-6);
  expect(Math.hypot(body.angularVelocity.x, body.angularVelocity.y, body.angularVelocity.z)).toBeLessThan(1e-6);
});

it('couples bilateral angular locks during split recovery on misaligned anisotropic bodies', () => {
  const q0 = { x: 0, y: Math.sin(Math.PI / 8), z: 0, w: Math.cos(Math.PI / 8) };
  const localAxisB = new Vec().rotate(axis, new Rot().inverse(q0));

  for (const kind of ['hinge', 'cone0'] as const) {
    for (const [dynamicA, sign, iterations, substeps, maxTiltLimit, maxKELimit] of [
      [false, 1, 5, 4, 0.025, 0.3],
      [false, -1, 5, 4, 0.025, 0.3],
      [false, 1, 24, 4, 0.04, 1.5],
      [false, 1, 24, 1, 0.05, 1.5],
      [true, 1, 5, 4, 0.025, 0.05],
      [true, 1, 24, 4, 0.005, 0.005],
    ] as const) {
      const w = new PhysicsWorld3D({ gravity: v(), iterations, substeps });
      const a = w.add(new PhysicsBody3D({ type: dynamicA ? 'dynamic' : 'static', shape: box(0.2, 0.2, 0.2), mass: 5 }));
      const b = w.add(new PhysicsBody3D({ shape: box(2, 0.1, 0.1), mass: 1, rotation: q0 }));

      if (kind === 'hinge') {
        w.addJoint(new RevoluteJoint3D({ a, b, axis, min: -0.5, max: 0.5 }));
      } else {
        w.addJoint(new ConeTwistJoint3D({ a, b, axis, swing: 0, min: -0.5, max: 0.5 }));
      }

      const qViol = new Rot().mul(turnZ(sign * 1), q0);
      b.teleport(v(), qViol);

      let maxTilt = 0;
      let peakKE = 0;

      for (let i = 0; i < 120; i++) {
        w.step(1 / 60);
        const nA = new Vec().rotate(axis, a.rotation);
        const nB = new Vec().rotate(localAxisB, b.rotation);
        const tilt = Math.acos(Math.max(-1, Math.min(1, nA.x * nB.x + nA.y * nB.y + nA.z * nB.z)));
        maxTilt = Math.max(maxTilt, tilt);
        peakKE = Math.max(peakKE, bodyEnergy(a) + bodyEnergy(b));
      }

      expect(maxTilt).toBeLessThan(maxTiltLimit);
      expect(peakKE).toBeLessThan(maxKELimit);
      expect(Number.isFinite(b.angularVelocity.x + b.angularVelocity.y + b.angularVelocity.z)).toBe(true);
    }
  }

  // Anisotropic fixed and slider angular locks stay aligned when a neighbor undergoes split recovery.
  for (const lockType of ['fixed', 'slider'] as const) {
    const w = new PhysicsWorld3D({ gravity: v(), iterations: 24 });
    const a = w.add(new PhysicsBody3D({ type: 'static', shape: box(0.2, 0.2, 0.2), mask: 0 }));
    const b = w.add(new PhysicsBody3D({ shape: sphere(0.3), mass: 1, mask: 0 }));
    const c = w.add(new PhysicsBody3D({ shape: box(2, 0.1, 0.1), mass: 1, rotation: q0, mask: 0 }));
    w.addJoint(new ConeTwistJoint3D({ a, b, axis, swing: 0.6, min: -0.5, max: 0.5 }));
    const ref = new Rot().inverse(c.rotation);
    ref.mul(ref, b.rotation);

    if (lockType === 'fixed') {
      w.addJoint(new WeldJoint3D({ a: b, b: c }));
    } else {
      w.addJoint(new PrismaticJoint3D({ a: b, b: c, axis, min: -1, max: 1 }));
    }

    const qViol = turnZ(1);
    b.teleport(v(), qViol);
    c.teleport(v(), new Rot().mul(qViol, q0));
    let maxAngErr = 0;
    let peakKE = 0;

    for (let i = 0; i < 120; i++) {
      w.step(1 / 60);
      maxAngErr = Math.max(maxAngErr, relativeAngle(b, c, ref));
      peakKE = Math.max(peakKE, bodyEnergy(b) + bodyEnergy(c));
    }

    expect(maxAngErr).toBeLessThan(0.005);
    expect(peakKE).toBeLessThan(0.05);
  }
});
