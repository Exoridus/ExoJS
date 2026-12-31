import { CharacterController3D, createHeightfield3D, createTriangleMesh3D, PhysicsBody3D, PhysicsWorld3D } from '@codexo/exojs/physics/3d';
import { describe, expect, it } from 'vitest';

import { box, floor, step, turnZ, v } from './fixtures';

const player = (world: PhysicsWorld3D, x = 0, y = 1) =>
  new CharacterController3D(world, { radius: 0.3, halfHeight: 0.5, position: v(x, y), stepHeight: 0.25, snapDistance: 0.12 });
describe('Upright capsule motion', () => {
  it('slides along walls, stops at corners and identifies a ceiling', () => {
    const w = new PhysicsWorld3D();
    floor(w);
    w.add(new PhysicsBody3D({ type: 'static', shape: box(0.1, 2, 10), position: v(2) }));
    w.add(new PhysicsBody3D({ type: 'static', shape: box(10, 2, 0.1), position: v(0, 0, 2) }));
    w.add(new PhysicsBody3D({ type: 'static', shape: box(10, 0.1, 10), position: v(0, 2.1) }));
    const c = player(w);
    c.move(v(0, -1), 1 / 60);
    expect(c.grounded).toBe(true);
    c.move(v(10, 0, 1), 1 / 60);
    expect(c.position.x).toBeCloseTo(1.6, 4);
    expect(c.position.z).toBeCloseTo(1, 4);
    c.move(v(1, 0, 1), 1 / 60);
    expect(c.position.z).toBeCloseTo(1.6, 4);
    c.move(v(0, 1), 1 / 60);
    expect(c.ceiling).toBe(true);
    expect(c.grounded).toBe(false);
    expect(c.position.y).toBeCloseTo(1.2, 4);
  });
  it('crosses a two-sided mesh seam and travels over gridded terrain', () => {
    const w = new PhysicsWorld3D();
    w.add(
      new PhysicsBody3D({
        type: 'static',
        shape: createTriangleMesh3D({ vertices: [-4, 0, -1, -4, 0, 1, 0, 0, 1, 0, 0, -1], indices: [0, 1, 2, 0, 2, 3] }),
      }),
    );
    w.add(
      new PhysicsBody3D({
        type: 'static',
        position: v(0, 0, -1),
        shape: createHeightfield3D({ columns: 21, rows: 3, heights: Array.from({ length: 63 }, (_, i) => (i % 21) * 0.05) }),
      }),
    );
    const c = player(w, -3);
    c.move(v(0, -1), 1 / 60);

    for (let i = 0; i < 400; i++) {
      c.move(v(0.05, -0.005), 1 / 60);
      expect(c.grounded).toBe(true);
      expect(c.position.y).toBeCloseTo(0.8 + Math.max(c.position.x, 0) * 0.05, 2);
    }

    expect(c.position.x).toBeGreaterThan(16);
  });
  it('climbs shallow ramps but cannot generate lift against steep walls', () => {
    for (const angle of [0.4, 1.1]) {
      const w = new PhysicsWorld3D();
      w.add(new PhysicsBody3D({ type: 'static', shape: box(10, 0.1, 3), position: v(0, -0.1 / Math.cos(angle)), rotation: turnZ(angle) }));
      const c = player(w, 0, 2);
      c.move(v(0, -1.5), 1 / 60);
      const x = c.position.x;

      for (let i = 0; i < 60; i++) {
        c.move(v(0.02), 1 / 60);
      }

      if (angle < 1) {
        expect(c.grounded).toBe(true);
        expect(c.position.x - x).toBeGreaterThan(0.9);
        expect(c.groundNormal.y).toBeCloseTo(Math.cos(angle), 5);
      } else {
        expect(c.grounded).toBe(false);
        expect(c.position.x - x).toBeLessThan(0.01);
      }
    }
  });
  it('climbs short steps at walking speed and refuses a tall riser', () => {
    const w = new PhysicsWorld3D();
    floor(w);

    for (let i = 0; i < 4; i++) {
      w.add(new PhysicsBody3D({ type: 'static', shape: box(0.5, 0.5, 3), position: v(1 + i, (i + 1) * 0.2 - 0.5 + (i === 3 ? 0.4 : 0)) }));
    }

    const c = player(w);
    c.move(v(0, -1), 1 / 60);

    for (let i = 0; i < 200; i++) {
      c.move(v(0.025, -0.005), 1 / 60);
      expect(c.grounded).toBe(true);
    }

    expect(c.position.x).toBeCloseTo(3.2, 3);
    expect(c.position.y).toBeCloseTo(1.4, 3);
  });
  it('carries the local point with a moving platform and detaches on jump, disable or teleport', () => {
    const w = new PhysicsWorld3D();
    const platform = floor(w, 'kinematic');
    const c = player(w, 1);
    c.move(v(0, -1), 1 / 60);
    platform.setTarget(v(1, 0.5), turnZ(0.01));
    w.step(1 / 60);
    c.move(v(), 1 / 60);
    expect(c.position.x).toBeCloseTo(1 + Math.cos(0.01) - 0.8 * Math.sin(0.01), 3);
    expect(c.groundBody).toBe(platform);
    c.move(v(0, 0.1), 1 / 60);
    expect(c.grounded).toBe(false);
    c.move(v(0, -0.2), 1 / 60);
    platform.setActive(false);
    expect(c.grounded).toBe(false);
    c.teleport(v(4, 2));
    expect(c.groundNormal.y).toBe(0);
  });
  it('drops a support removed and re-registered in either world', () => {
    const world = new PhysicsWorld3D();
    const other = new PhysicsWorld3D();
    const platform = floor(world, 'kinematic');
    const controller = player(world);
    controller.move(v(0, -1), 1 / 60);
    expect(controller.groundBody).toBe(platform);
    world.remove(platform);
    expect(controller.grounded).toBe(false);
    other.add(platform);
    expect(controller.grounded).toBe(false);
    other.remove(platform);
    world.add(platform);
    expect(controller.grounded).toBe(false);
    platform.teleport(v(2, -0.5));
    controller.move(v(), 1 / 60);
    expect(controller.position.x).toBe(0);
    expect(controller.groundBody).toBe(platform);
    world.destroy();
    other.destroy();
  });

  it.each([1 / 60, 1 / 120])('filters triggers and caps push by force times %i seconds', seconds => {
    const w = new PhysicsWorld3D({ gravity: v() });
    w.add(new PhysicsBody3D({ type: 'static', position: v(1), shape: box(), sensor: true }));
    w.add(new PhysicsBody3D({ type: 'static', position: v(2), shape: box(), mask: 2 }));
    const b = w.add(new PhysicsBody3D({ shape: box(), position: v(4), mass: 2 }));
    const c = new CharacterController3D(w, { radius: 0.3, halfHeight: 0.5, pushForce: 60 });
    c.move(v(10), seconds);
    expect(c.position.x).toBeCloseTo(3.2, 4);
    expect(b.linearVelocity.x).toBeCloseTo((60 * seconds) / 2, 6);
  });
});

it('rests at the slope limit and slides downhill beyond it under vertical loading', () => {
  for (const angle of [Math.PI / 4, 0.9]) {
    const w = new PhysicsWorld3D();
    w.add(new PhysicsBody3D({ type: 'static', shape: box(40, 0.1, 3), position: v(0, -0.1 / Math.cos(angle)), rotation: turnZ(angle) }));
    const c = player(w, 0, 2);
    c.move(v(0, -1.5), 1 / 60);
    const x = c.position.x;

    for (let i = 0; i < 120; i++) {
      c.move(v(0, -0.005), 1 / 60);
    }

    if (angle === Math.PI / 4) {
      expect(c.grounded).toBe(true);
      expect(c.position.x).toBeCloseTo(x, 6);
    } else {
      expect(c.grounded).toBe(false);
      expect(c.position.x).toBeLessThan(x - 0.2);
    }
  }
});

it('uses lower cap support while the platform tilts and returns', () => {
  const w = new PhysicsWorld3D();
  const lift = floor(w, 'kinematic'),
    c = player(w, 1);
  c.move(v(0, -1), 1 / 60);

  for (let i = 1; i <= 120; i++) {
    const angle = Math.min(i, 120 - i) * 0.01;
    lift.setTarget(v(0, -0.5), turnZ(angle));
    w.step(1 / 60);
    c.move(v(), 1 / 60);
    expect(c.grounded).toBe(true);
    expect(c.position.y * Math.cos(angle) - c.position.x * Math.sin(angle)).toBeGreaterThanOrEqual(0.8);
  }

  expect(c.position.x).toBeCloseTo(1, 4);
});

it('approaches a tread diagonally and checks clearance above the full capsule', () => {
  for (const clearance of [0.19, 0.21]) {
    const w = new PhysicsWorld3D();
    floor(w);
    w.add(new PhysicsBody3D({ type: 'static', shape: box(0.5, 0.5, 30), position: v(1, -0.3) }));
    w.add(new PhysicsBody3D({ type: 'static', shape: box(10, 0.1, 30), position: v(0, 1.7 + clearance) }));
    const c = player(w);
    c.move(v(0, -1), 1 / 60);

    for (let i = 0; i < 40; i++) {
      c.move(v(0.025, -0.005, 0.025), 1 / 60);
      expect(c.grounded).toBe(true);
    }

    if (clearance < 0.2) {
      expect(c.position.x).toBeLessThan(0.23);
    } else {
      expect(c.position.x).toBeGreaterThan(0.98);
    }

    expect(c.position.z).toBeCloseTo(1, 2);
  }
});

it('loses support when a platform child is removed even if its body survives', () => {
  const w = new PhysicsWorld3D();
  const platform = w.add(new PhysicsBody3D({ type: 'kinematic', shape: box(), position: v(10) }));
  const child = platform.addCollider({ shape: box(2, 0.2, 2), offset: v(-10) });
  const c = player(w);
  c.move(v(0, -0.01), 1 / 60);
  expect(c.grounded).toBe(true);
  child.destroy();
  expect(c.grounded).toBe(false);
  platform.setTarget(v(14));
  w.step(1 / 60);
  c.move(v(0, -0.01), 1 / 60);
  expect(c.position.x).toBe(0);
});

it.each([0.01, 1, 100])('recovers a stationary capsule at scale %d and preserves small jumps', scale => {
  const w = new PhysicsWorld3D();
  w.add(new PhysicsBody3D({ type: 'static', shape: box(scale * 0.5, scale * 2, scale * 2) }));
  w.add(new PhysicsBody3D({ type: 'static', shape: box(8 * scale, 0.5 * scale, 8 * scale), position: v(0, -0.5 * scale) }));
  const c = new CharacterController3D(w, { radius: 0.3 * scale, halfHeight: 0.5 * scale, position: v(0.75 * scale, 0.8 * scale) });
  c.move(v(), 1 / 60);
  expect(c.position.x / scale).toBeGreaterThanOrEqual(0.8);
  expect(c.stuck).toBe(false);
  expect(c.grounded).toBe(true);
  const y = c.position.y;
  c.move(v(0, scale * 1e-6), 1 / 60);
  expect(c.grounded).toBe(false);
  expect((c.position.y - y) / scale).toBeCloseTo(1e-6, 10);
});

it('guards recovery against an opposing wall and reports trapped configurations', () => {
  const w = new PhysicsWorld3D();
  w.add(new PhysicsBody3D({ type: 'static', shape: box(0.5, 2, 2) }));
  w.add(new PhysicsBody3D({ type: 'static', shape: box(0.005, 2, 2), position: v(1.065) }));
  const c = player(w, 0.75);
  c.move(v(), 1 / 60);
  expect(c.stuck).toBe(true);
  expect(c.position.x).toBeLessThanOrEqual(0.76);
});

it('drops filtered and teleported surfaces before applying support transport', () => {
  const w = new PhysicsWorld3D();
  const f = floor(w, 'kinematic');
  const c = player(w);
  c.move(v(0, -1), 1 / 60);
  f.collider.setFilter({ mask: 0 });
  expect(c.grounded).toBe(false);
  f.setTarget(v(1, -0.5));
  step(w, 1);
  c.move(v(), 1 / 60);
  expect(c.position.x).toBe(0);
  f.collider.setFilter({ mask: -1 });
  c.move(v(0, -0.01), 1 / 60);
  f.teleport(v(2, -0.5));
  c.move(v(), 1 / 60);
  expect(c.position.x).toBe(0);
});

it('exposes transport on departure for explicit velocity inheritance, including belt motion', () => {
  const w = new PhysicsWorld3D();
  const f = floor(w, 'kinematic');
  const c = player(w);
  f.setMaterial({ surfaceVelocity: v(1, 5) });
  c.move(v(0, -1), 1 / 60);
  f.setTarget(v(0.05, -0.5));
  step(w, 1);
  c.move(v(0, 0.1), 1 / 60);
  expect(c.grounded).toBe(false);
  expect(c.supportVelocity.x).toBeCloseTo(4, 8);
  expect(c.supportVelocity.y).toBeCloseTo(0, 8);
  expect(c.velocity.x).toBeCloseTo(4, 8);
  expect(c.velocity.y).toBeCloseTo(6, 8);
  c.move(v(c.supportVelocity.x / 60), 1 / 60);
  expect(c.position.x).toBeCloseTo(8 / 60, 8);
  expect(c.supportVelocity.x).toBe(0);
});

it('resolves two orthogonal penetrating starts without a movement request', () => {
  const w = new PhysicsWorld3D();
  w.add(new PhysicsBody3D({ type: 'static', shape: box(0.5, 2, 2) }));
  w.add(new PhysicsBody3D({ type: 'static', shape: box(2, 2, 0.5) }));
  const c = new CharacterController3D(w, { radius: 0.3, halfHeight: 0.5, position: v(0.75, 0, 0.75) });
  c.move(v(), 1 / 60);
  expect(c.stuck).toBe(false);
  expect(c.position.x).toBeGreaterThanOrEqual(0.8);
  expect(c.position.z).toBeGreaterThanOrEqual(0.8);
});
