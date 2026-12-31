import { expect, it } from 'vitest';

import { BoxShape, CircleShape, Collider, PhysicsBody, PhysicsWorld } from '../../../src/physics/2d/index';
import { colliderAt } from './support';

const advance = (w: PhysicsWorld, n: number) => {
  for (let i = 0; i < n; i++) {
    w.step(1 / 60);
  }
};

const floor = (w: PhysicsWorld) => colliderAt(w, new BoxShape(1200, 20), { x: 0, y: 20 });
const box = (w: PhysicsWorld) => w.add(new PhysicsBody({ fixedRotation: true, colliders: [{ shape: new BoxShape(20, 20) }] }));

it.each([false, true])('combines explicit rules symmetrically in either order (%s)', reverse => {
  const w = new PhysicsWorld({ gravity: { x: 0, y: 1000 } });
  const values: number[] = [];

  w.contactModifier = c => {
    values.push(c.friction, c.restitution);
  };

  const a = reverse ? box(w).colliders[0]! : floor(w);
  const b = reverse ? floor(w) : box(w).colliders[0]!;
  a.setMaterial({ friction: 0.1, frictionCombine: 'average', restitution: 0.3, restitutionCombine: 'min' });
  b.setMaterial({ friction: 0.8, frictionCombine: 'max', restitution: 0.9 });
  advance(w, 4);
  expect(values.slice(0, 2)).toEqual([0.8, 0.3]);
});

it('keeps a slow conveyor moving below the sleep threshold', () => {
  const w = new PhysicsWorld({ gravity: { x: 0, y: 1000 } });
  floor(w).setMaterial({ surfaceVelocity: { x: 2, y: 0 } });
  const b = box(w);
  advance(w, 120);
  expect(b.linearVelocityX).toBeCloseTo(2, 5);
});

it('wakes a resting load after a belt edit and ignores surface motion along the normal', () => {
  const w = new PhysicsWorld({ gravity: { x: 0, y: 1000 } });
  const belt = floor(w),
    b = box(w);
  advance(w, 120);
  expect(b.isSleeping).toBe(true);
  const motion = { x: 60, y: -100 };
  belt.setMaterial({ surfaceVelocity: motion });
  motion.x = 0;
  advance(w, 60);
  expect(b.linearVelocityX).toBeCloseTo(60, 5);
  expect(b.y).toBeCloseTo(0, 0);
  expect(b.x).toBeGreaterThan(40);
});

it('holds below the static threshold and slides with the lower dynamic cap', () => {
  const simulate = (x: number) => {
    const w = new PhysicsWorld({ gravity: { x, y: 1000 } });
    const a = floor(w),
      b = box(w);

    for (const c of [a, b.colliders[0]!]) {
      c.setMaterial({ friction: 0.1, staticFriction: 0.5 });
    }

    advance(w, 30);

    return b.linearVelocityX;
  };

  expect(simulate(300)).toBeCloseTo(0, 4);
  expect(simulate(600)).toBeCloseTo(250, 0);
});

it('caps rolling torque by normal load even when sliding friction is zero', () => {
  const w = new PhysicsWorld({ gravity: { x: 0, y: 1000 } });
  floor(w).setMaterial({ rollingResistance: 0.5 });
  const b = colliderAt(w, new CircleShape(10), { x: 0, y: 0.01 }, 0, 'dynamic', { friction: 0 }).body;
  b.angularVelocity = 20;
  advance(w, 30);
  expect(b.angularVelocity).toBeCloseTo(15, 1);
  advance(w, 120);
  expect(b.angularVelocity).toBeCloseTo(0, 6);
});

it('rejects invalid coefficients without a partial edit', () => {
  const c = new Collider({ shape: new CircleShape(2) });
  expect(() => c.setMaterial({ friction: 0.6, staticFriction: 0.2 })).toThrow();
  expect(() => c.setMaterial({ rollingResistance: -1 })).toThrow();
  expect(() => c.setMaterial({ restitution: 1.2 })).toThrow();
  expect(() => c.setMaterial({ surfaceVelocity: { x: NaN, y: 0 } })).toThrow();
  expect(c.friction).toBe(0.2);
});

it('conserves spin of a frictionless disk on a fixed plane', () => {
  const w = new PhysicsWorld({ gravity: { x: 0, y: 1000 } });
  floor(w);
  const b = colliderAt(w, new CircleShape(10), { x: 0, y: 0.01 }, 0, 'dynamic', { friction: 0 }).body;
  b.angularVelocity = 20;
  advance(w, 30);
  expect(b.angularVelocity).toBeCloseTo(20, 9);
});
