import { PhysicsBody3D, PhysicsWorld3D } from '@codexo/exojs/physics/3d';
import { expect, it } from 'vitest';

import { box, floor, sphere, step, v } from './fixtures';

it('keeps a slow conveyor moving below the sleep threshold', () => {
  const w = new PhysicsWorld3D();
  floor(w).setMaterial({ surfaceVelocity: v(0.02) });
  const b = w.add(new PhysicsBody3D({ shape: box(0.5, 0.5, 0.5), position: v(0, 0.5) }));
  step(w, 240);
  expect(b.linearVelocity.x).toBeCloseTo(0.02, 4);
});

it('wakes a sleeping box and transfers only tangential belt speed after an edit', () => {
  const w = new PhysicsWorld3D();
  const belt = floor(w);
  const b = w.add(new PhysicsBody3D({ shape: box(1, 0.25, 1), position: v(0, 0.25) }));
  const events: string[] = [];
  w.onEvent(e => events.push(e.type));
  step(w, 120);
  expect(b.sleeping).toBe(true);
  const speed = v(1, 6, -0.5);
  belt.setMaterial({ surfaceVelocity: speed });
  speed.x = 0;
  expect(b.sleeping).toBe(false);
  step(w, 60);
  expect(b.linearVelocity.x).toBeCloseTo(1, 4);
  expect(b.linearVelocity.z).toBeCloseTo(-0.5, 4);
  expect(b.position.y).toBeCloseTo(0.25, 2);
  expect(events).toEqual(['collisionenter']);
});

it('limits isotropic angular rolling resistance while a point cannot resist torsion', () => {
  const w = new PhysicsWorld3D({ gravity: v(0, -10) });
  floor(w).setMaterial({ rollingResistance: 0.02, torsionalFriction: 1 });
  const b = w.add(
    new PhysicsBody3D({ shape: sphere(), position: v(0, 0.5), angularVelocity: v(3, 8, 4), friction: 0, torsionalFriction: 1 }),
  );
  step(w, 30);
  expect(b.angularVelocity.x).toBeCloseTo(2.4, 6);
  expect(b.angularVelocity.z).toBeCloseTo(3.2, 6);
  expect(b.angularVelocity.y).toBeCloseTo(8, 6);
});

it.each([0, 1])('resists patch spin independently of sliding friction at coefficient %d', torsionalFriction => {
  const w = new PhysicsWorld3D();
  floor(w).setMaterial({ torsionalFriction });
  const b = w.add(new PhysicsBody3D({ shape: box(), position: v(0, 0.5), angularVelocity: v(0, 3), friction: 0, torsionalFriction }));
  step(w, 30);
  expect(b.angularVelocity.y).toBeCloseTo(torsionalFriction ? 0 : 3, 4);
});

it.each([false, true])('resolves symmetric material rules and protects world writes in either order (%s)', reverse => {
  const seen: number[][] = [];
  const w: PhysicsWorld3D = new PhysicsWorld3D({
    contactModifier: c => {
      seen.push([c.friction, c.staticFriction, c.restitution, c.rollingResistance, c.torsionalFriction]);
      expect(() => w.bodies[0]!.setMaterial({ friction: 0 })).toThrow();
      expect(() => w.step(1 / 60)).toThrow();
      expect(() => w.onDetach()).toThrow();
      c.friction = c.staticFriction = 0;
    },
  });
  const a = reverse ? w.add(new PhysicsBody3D({ shape: box(), position: v(0, 0.5) })) : floor(w);
  const b = reverse ? floor(w) : w.add(new PhysicsBody3D({ shape: box(), position: v(0, 0.5) }));
  a.setMaterial({
    friction: 0.4,
    staticFriction: 0.9,
    restitution: 0.1,
    frictionCombine: 'average',
    rollingResistance: 0.02,
    torsionalFriction: 0.7,
    torsionCombine: 'max',
  });
  b.setMaterial({ friction: 0.6, restitution: 0.5, restitutionCombine: 'min', frictionCombine: 'max', rollingCombine: 'average' });
  step(w, 1);
  expect(seen.length).toBeGreaterThan(0);

  for (const values of seen) {
    expect(values).toEqual([0.6, 0.9, 0.1, 0.01, 0.7]);
  }
});

it.each(['static', 'discrete'] as const)('applies material override at confirmed %s impacts only', ccd => {
  let calls = 0;
  const w = new PhysicsWorld3D({
    gravity: v(),
    contactModifier: c => {
      calls++;
      c.restitution = 1;
    },
  });
  w.add(new PhysicsBody3D({ type: 'static', shape: box(0.01) }));
  const b = w.add(new PhysicsBody3D({ shape: sphere(0.1), position: v(-2), linearVelocity: v(300), ccd }));
  w.add(new PhysicsBody3D({ type: 'static', shape: sphere(), position: v(-2), sensor: true }));
  step(w, 1);
  expect(calls).toBeGreaterThan(0);
  expect(b.linearVelocity.x).toBeCloseTo(-300, 6);
});

it('reports rejected edits and callback failures without leaving the world locked', () => {
  let fail = true;
  const w = new PhysicsWorld3D({
    contactModifier: c => {
      if (fail) {
        c.restitution = NaN;
      }
    },
  });
  const a = floor(w);
  expect(() => a.setMaterial({ staticFriction: 0.1 })).toThrow();
  expect(() => a.setMaterial({ rollingResistance: -0.1 })).toThrow();
  expect(() => a.setMaterial({ surfaceVelocity: v(0, Infinity) })).toThrow();
  const b = w.add(new PhysicsBody3D({ shape: box(), position: v(0, 0.5) }));
  expect(() => w.step(1 / 60)).toThrow(RangeError);
  fail = false;
  step(w, 10);
  expect(b.position.y).toBeCloseTo(0.5, 3);
});

it.each([3, 6])('holds or slides under an inclined load of %d m/s^2', x => {
  const w = new PhysicsWorld3D({ gravity: v(x, -10) });
  floor(w, 'static', 0.1).setMaterial({ staticFriction: 0.5 });
  const b = w.add(new PhysicsBody3D({ shape: box(1, 0.2, 1), position: v(0, 0.2), friction: 0.1, staticFriction: 0.5 }));
  step(w, 30);
  expect(b.linearVelocity.x).toBeCloseTo(x === 3 ? 0 : 2.5, 2);
});

it('does not expose speculative gaps or sensor overlaps to a modifier', () => {
  let calls = 0;
  const w = new PhysicsWorld3D({
    gravity: v(),
    contactModifier: () => {
      calls++;
    },
  });
  floor(w);
  w.add(new PhysicsBody3D({ shape: sphere(), position: v(0, 0.51), linearVelocity: v(0, -0.01) }));
  w.add(new PhysicsBody3D({ shape: box(), position: v(0, 0.6), sensor: true }));
  step(w, 2);
  expect(calls).toBe(0);
});
