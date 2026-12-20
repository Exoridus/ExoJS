import {
  createConvexHull3D,
  createHeightfield3D,
  createTriangleMesh3D,
  DistanceJoint3D,
  PhysicsBody3D,
  PhysicsWorld3D,
} from '@codexo/exojs/physics/3d';
import { describe, expect, it } from 'vitest';

import { box, capsule, sphere, step, v } from './fixtures';

const scene = () => new PhysicsWorld3D({ gravity: v(), substeps: 1 });
const moving = { shape: sphere(0.1), ccd: 'static', position: v(0, 3), linearVelocity: v(0, -80), friction: 0 } as const;
describe('Time of impact against the static scene', () => {
  it('keeps dynamic pairs discrete when one sphere uses static-only CCD', () => {
    const w = scene();
    const a = w.add(new PhysicsBody3D({ ...moving, position: v(), linearVelocity: v(60), restitution: 1 }));
    const b = w.add(new PhysicsBody3D({ shape: sphere(0.1), position: v(-2), linearVelocity: v(240), restitution: 1 }));
    w.step(1 / 60);
    expect((a.position.x + b.position.x) / 2).toBeCloseTo(1.5, 8);
    expect(a.position.x).toBeCloseTo(1, 8);
  });

  it('does not drift a static-only sphere twice when a joint neighbor impacts a wall', () => {
    const w = scene();
    const a = w.add(new PhysicsBody3D({ ...moving, linearVelocity: v(60) }));
    const b = w.add(new PhysicsBody3D({ shape: sphere(0.1), position: v(-2), linearVelocity: v(240), restitution: 1 }));
    w.add(new PhysicsBody3D({ type: 'static', shape: box(0.05, 1, 1), restitution: 1 }));
    w.addJoint(new DistanceJoint3D({ a, b, maxLength: 10 }));
    w.step(1 / 60);
    expect(b.linearVelocity.x).toBeLessThan(0);
    expect(a.position.x).toBeCloseTo(1, 8);
  });

  it('matches an analytic ballistic reflection on a thin plate, retaining tangential speed and spin', () => {
    const w = scene();
    const b = w.add(new PhysicsBody3D({ ...moving, linearVelocity: v(2, -80), angularVelocity: v(0, 0, 300) }));
    const plate = w.add(new PhysicsBody3D({ type: 'static', shape: box(5, 0.005, 5), restitution: 0.5 }));
    const events: string[] = [];
    w.onEvent(e => events.push(e.type));
    w.step(0.1);
    const t = (3 - 0.105) / 80;
    expect(b.position.y).toBeCloseTo(0.105 + 40 * (0.1 - t), 8);
    expect(b.position.x).toBeCloseTo(0.2, 9);
    expect(b.linearVelocity.y).toBeCloseTo(40, 9);
    expect(b.angularVelocity.z).toBeCloseTo(300, 8);
    expect(events).toEqual(['collisionenter']);
    plate.destroy();
    w.step(0.1);
    expect(events).toEqual(['collisionenter', 'collisionexit']);
  });
  it('resolves repeated impacts during one substep and bounds the pathological case', () => {
    const w = scene();

    for (const y of [-1.11, 1.11]) {
      w.add(new PhysicsBody3D({ type: 'static', shape: box(1, 0.01, 1), position: v(0, y), restitution: 1 }));
    }

    const b = w.add(new PhysicsBody3D({ ...moving, position: v(), linearVelocity: v(0, 76) }));
    w.step(0.1);
    expect(b.position.y).toBeCloseTo(-0.4, 7);
    expect(b.linearVelocity.y).toBeCloseTo(76, 7);
    b.setVelocity(v(0, 5000));
    step(w, 5, 0.1);
    expect(Math.abs(b.position.y)).toBeLessThanOrEqual(1.00001);
  });
  it('respects masks, sensors and child identity', () => {
    const w = scene();
    const base = w.add(new PhysicsBody3D({ type: 'static', shape: box(), position: v(0, 2), mask: 2 }));
    base.addCollider({ shape: box(), sensor: true, mask: 1, offset: v(0, -1) });
    const plate = base.addCollider({ shape: box(2, 0.01, 2), mask: 1, offset: v(0, -2) });
    const b = w.add(new PhysicsBody3D(moving));
    const seen: number[] = [];
    w.onEvent(e => seen.push(e.colliderA.id));
    w.step(0.1);
    expect(seen).toEqual([plate.id]);
    expect(b.position.y).toBeCloseTo(0.11, 8);
  });
  it('stops at curved, faceted and zero-thickness obstacles', () => {
    for (const [shape, y] of [
      [sphere(0.4), 0.5],
      [capsule(0.2, 0.7), 1],
      [createConvexHull3D([-1, 1].flatMap(x => [-0.01, 0.01].flatMap(h => [-1, 1].map(z => v(x, h, z))))), 0.11],
      [createTriangleMesh3D({ vertices: [-1, 0, -1, 0, 0, 1, 1, 0, -1], indices: [0, 1, 2] }), 0.1],
      [createHeightfield3D({ columns: 3, rows: 3, heights: new Float64Array(9) }), 0.1],
    ] as const) {
      const w = scene();
      w.add(new PhysicsBody3D({ type: 'static', shape, position: shape.type === 'heightfield' ? v(-1, 0, -1) : v() }));
      const b = w.add(new PhysicsBody3D(moving));
      w.step(0.1);
      expect(b.position.y).toBeCloseTo(y, 7);
      expect(b.linearVelocity.y).toBeCloseTo(0, 7);
    }
  });
  it('permits separation from an initial penetration and grazing travel past a sphere', () => {
    const w = scene();
    w.add(new PhysicsBody3D({ type: 'static', shape: sphere(0.9) }));
    const b = w.add(new PhysicsBody3D({ ...moving, position: v(0, -0.98) }));
    w.step(0.1);
    expect(b.position.y).toBeLessThan(-8);
    b.teleport(v(1.00001, 3));
    b.setVelocity(moving.linearVelocity);
    w.step(0.1);
    expect(b.position.y).toBeCloseTo(-5);
  });
  it('refuses unsupported modes without corrupting the existing world', () => {
    const w = scene();
    expect(() => w.add(new PhysicsBody3D({ ...moving, shape: box() }))).toThrow();
    expect(() => w.add(new PhysicsBody3D({ ...moving, type: 'kinematic' }))).toThrow();
    expect(() => w.add(new PhysicsBody3D({ ...moving, sensor: true }))).toThrow();
    const b = w.add(new PhysicsBody3D(moving));
    expect(() => b.addCollider({ shape: sphere() })).toThrow();
    expect(w.bodies).toEqual([b]);
  });
});

it('retains resting pairs through numerical roundoff and sleeps', () => {
  const w = new PhysicsWorld3D();
  w.add(new PhysicsBody3D({ type: 'static', shape: box(20, 0.1, 20), position: v(0, -0.1) }));
  const b = w.add(new PhysicsBody3D({ shape: sphere(0.2), ccd: 'static', position: v(0, 5) }));
  const events: string[] = [];
  w.onEvent(e => events.push(e.type));
  step(w, 240);
  expect(events).toEqual(['collisionenter']);
  expect(b.sleeping).toBe(true);
  expect(b.position.y).toBeCloseTo(0.2, 6);
});
it('preserves discrete correction at coincident centers in either creation order', () => {
  for (const reverse of [true, false]) {
    const w = new PhysicsWorld3D({ gravity: v() });
    const obstacle = () => w.add(new PhysicsBody3D({ type: 'static', shape: sphere(0.25) }));

    if (reverse) {
      obstacle();
    }

    const b = w.add(new PhysicsBody3D({ ccd: 'static', shape: sphere(0.25) }));

    if (!reverse) {
      obstacle();
    }

    step(w, 120);
    expect(Math.hypot(b.position.x, b.position.y, b.position.z)).toBeGreaterThan(0.498);
  }
});
it('does not bounce at an exact tangency', () => {
  const w = new PhysicsWorld3D({ gravity: v(), substeps: 1 });
  w.add(new PhysicsBody3D({ shape: sphere(), type: 'static', position: v(5, 1) }));
  const b = w.add(new PhysicsBody3D({ shape: sphere(), ccd: 'static', linearVelocity: v(600), restitution: 1, friction: 0 }));
  w.step(1 / 60);
  expect(b.linearVelocity.y).toBeCloseTo(0, 6);
});
