import { PhysicsBody3D, PhysicsWorld3D } from '@codexo/exojs/physics/3d';
import { describe, expect, it } from 'vitest';

import { box, capsule, floor, sphere, step, turnZ, v } from './fixtures';

describe('3D contact generation and resolution', () => {
  const primitives = [box(), sphere(), capsule()];

  for (const a of primitives) {
    for (const b of primitives) {
      it(`separates coincident ${a.type} / ${b.type} centers and rejects separated shapes`, () => {
        const world = new PhysicsWorld3D({ gravity: v() });
        const solid = world.add(new PhysicsBody3D({ shape: a, type: 'static' }));
        expect(world.overlapShape({ shape: b })).toEqual([solid]);
        expect(world.overlapShape({ shape: b, position: v(1.01) })).toHaveLength(0);
        const body = world.add(new PhysicsBody3D({ shape: b }));
        step(world, 60);
        const { x, y, z } = body.position;
        // Every orientation contains a sphere at its center with radius at least .25.
        expect(Math.hypot(x, y, z)).toBeGreaterThan(0.48);
        expect(Math.hypot(x, y, z)).toBeLessThan(8);
      });
    }
  }

  it('builds a multi-point face manifold with nearly parallel axes', () => {
    const world = new PhysicsWorld3D();
    floor(world);
    world.add(new PhysicsBody3D({ shape: box(), position: v(0, 0.499), rotation: turnZ(1e-10) }));
    world.step(1 / 60);
    const points: number[][] = [];
    world.forEachContact((a, b, p, n, depth) => {
      expect(Math.abs(n.y)).toBeCloseTo(1, 6);
      expect((b.position.y - a.position.y) * n.y).toBeGreaterThan(0);
      expect(depth).toBeGreaterThanOrEqual(0);
      points.push([Math.sign(p.x), Math.sign(p.z)]);
    });
    expect(new Set(points.map(p => p.join(','))).size).toBe(4);
  });

  it.each([
    { shape: sphere(), height: 0.5, angle: 0 },
    { shape: box(), height: 0.5, angle: 0 },
    { shape: capsule(), height: 0.75, angle: 0 },
    { shape: capsule(), height: 0.25, angle: Math.PI / 2 },
  ])('rests and sleeps at the support height $height of $shape.type', ({ shape, height, angle }) => {
    const world = new PhysicsWorld3D();
    floor(world);
    const body = world.add(new PhysicsBody3D({ shape, rotation: turnZ(angle), position: v(0, height + 0.1) }));
    step(world, 120);
    expect(body.position.y).toBeCloseTo(height, 2);
    expect(body.sleeping).toBe(true);
    const rest = body.position.y;
    step(world, 480);
    expect(body.position.y).toBe(rest);
  });

  it('recovers the kinetic friction stopping distance on a horizontal surface', () => {
    const world = new PhysicsWorld3D();
    floor(world, 'static', 0.4);
    const slider = world.add(new PhysicsBody3D({ shape: box(1, 0.25, 1), position: v(0, 0.25), linearVelocity: v(10), friction: 0.4 }));
    step(world, 200);
    const stop = 100 / (2 * 0.4 * 9.81);
    expect(Math.abs(slider.position.x - stop)).toBeLessThan(0.15);
    expect(Math.abs(slider.linearVelocity.x)).toBeLessThan(0.01);
  });

  it('charges both angular inverse masses to a tangential contact impulse', () => {
    const world = new PhysicsWorld3D({ gravity: v(), substeps: 1, iterations: 1 });
    const a = world.add(new PhysicsBody3D({ shape: sphere(), linearVelocity: v(1, 0.5, 0.25) }));
    const b = world.add(new PhysicsBody3D({ shape: sphere(), position: v(1) }));
    world.step(1 / 60);

    // Each unit mass contributes 1 + r^2 / (2/5 * r^2) to the row.
    expect(b.linearVelocity.y).toBeCloseTo(0.5 / 7, 12);
    expect(b.linearVelocity.z).toBeCloseTo(0.25 / 7, 12);
    expect(a.linearVelocity.y + b.linearVelocity.y).toBeCloseTo(0.5, 12);
    expect(a.linearVelocity.z + b.linearVelocity.z).toBeCloseTo(0.25, 12);
  });

  it('reconciles compound center-of-mass contacts, dynamic reach updates and zero-offset fast paths', () => {
    const world = new PhysicsWorld3D();
    floor(world);
    // Primary collider has zero offset; adding a heavy offset child shifts COM and expands BVH bounds.
    const body = world.add(new PhysicsBody3D({ shape: box(0.4, 0.4, 0.4), position: v(0, 0.4), mass: 1 }));
    step(world, 30);
    expect(body.position.y).toBeCloseTo(0.4, 2);

    const arm = body.addCollider({ shape: sphere(0.4), offset: v(1.6, 0, 0), mass: 3 });
    const target = world.add(new PhysicsBody3D({ shape: sphere(0.4), position: v(2.2, 0.4, 0) }));
    const events: string[] = [];
    world.onEvent(e => events.push(`${e.type}:${e.colliderA.id}:${e.colliderB.id}`));

    // Expanding a zero-offset body into a compound must update dynamic BVH neighbors and hit target via the child.
    body.setVelocity(v(3, 0, 0));
    step(world, 30);
    expect(target.position.x).toBeGreaterThan(2.5);
    expect(events.some(e => e.includes(String(arm.id)))).toBe(true);

    // Removing the child must cleanly revert to single-collider integration without corrupting contacts.
    arm.destroy();
    body.teleport(v(0, 0.4, 0));
    body.setVelocity(v(0, 0, 0), v(0, 0, 0));
    step(world, 90);
    expect(body.position.y).toBeCloseTo(0.4, 2);
    expect(body.sleeping).toBe(true);
  });

  it('applies friction and restitution cleanly when CCD impacts share world contact scratch', () => {
    const world = new PhysicsWorld3D({ gravity: v(), substeps: 1 });
    world.add(new PhysicsBody3D({ type: 'static', shape: box(10, 0.01, 10), position: v(0, -0.01), friction: 0.5, restitution: 0.5 }));
    // Resting discrete pair prepares contact scratch before _advanceSphere runs in the same tick.
    const resting = world.add(new PhysicsBody3D({ shape: box(0.5, 0.5, 0.5), position: v(-4, 0.5), friction: 0.5 }));
    const shot = world.add(
      new PhysicsBody3D({
        shape: sphere(0.1),
        ccd: 'static',
        position: v(2, 3),
        linearVelocity: v(10, -80),
        friction: 0.5,
        restitution: 0.5,
      }),
    );
    world.step(0.1);
    expect(resting.position.y).toBeCloseTo(0.5, 6);
    expect(shot.linearVelocity.y).toBeCloseTo(40, 6);
    expect(shot.linearVelocity.x).toBeLessThan(10);
    expect(shot.linearVelocity.x).toBeGreaterThan(0);
    expect(shot.angularVelocity.z).toBeLessThan(0);
  });

  it('wakes a sleeping dynamic body when a newly created static obstacle overlaps it', () => {
    const world = new PhysicsWorld3D();
    floor(world);
    const sleeper = world.add(new PhysicsBody3D({ shape: box(), position: v(0, 0.5) }));
    const bystander = world.add(new PhysicsBody3D({ shape: box(), position: v(5, 0.5) }));
    step(world, 120);
    expect(sleeper.sleeping).toBe(true);
    expect(bystander.sleeping).toBe(true);

    const events: string[] = [];
    world.onEvent(e => events.push(e.type));
    world.add(new PhysicsBody3D({ type: 'static', shape: box(), position: v(0.25, 0.5) }));
    world.step(1 / 60);
    expect(events).toEqual(['collisionenter']);
    expect(sleeper.sleeping).toBe(false);
    expect(bystander.sleeping).toBe(true);
    step(world, 30);
    expect(sleeper.position.x).toBeLessThan(-0.4);
  });

  it.each([25, 28])('respects the static friction limit on a %i degree incline', degrees => {
    const angle = (Math.PI * degrees) / 180;
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    const world = new PhysicsWorld3D();
    const options = { rotation: turnZ(angle), friction: 0.5 };
    world.add(new PhysicsBody3D({ ...options, type: 'static', shape: box(30, 0.5, 20), position: v(0.5 * s, -0.5 * c) }));
    const slider = world.add(new PhysicsBody3D({ ...options, shape: box(1, 0.25, 1), position: v(-0.25 * s, 0.25 * c) }));
    step(world, 300);
    const along = -slider.position.x * c - slider.position.y * s;

    // The critical angle is atan(.5) = 26.565 degrees, independent of body mass.
    if (degrees === 25) {
      expect(Math.abs(along)).toBeLessThan(0.01);
    } else {
      expect(along).toBeGreaterThan(1);
    }
  });

  it.each([10, 100, 500])('bounds compression at a mass ratio of %i:1', mass => {
    const world = new PhysicsWorld3D({ iterations: 12 });
    floor(world);
    const lower = world.add(new PhysicsBody3D({ shape: box(), position: v(0, 0.5) }));
    const upper = world.add(new PhysicsBody3D({ shape: box(), position: v(0, 1.5), mass }));
    step(world, 180);
    const tolerance = mass === 500 ? 0.2 : 0.05;
    expect(Math.abs(upper.position.y - 1.5)).toBeLessThan(tolerance);
    expect(Math.abs(lower.position.y - 0.5)).toBeLessThan(tolerance);
  });
});

describe('3D support, islands and wake propagation', () => {
  const tower = (count: number, type: 'kinematic' | 'static' = 'static') => {
    const world = new PhysicsWorld3D();
    const support = floor(world, type);
    const bodies = Array.from({ length: count }, (_, i) => world.add(new PhysicsBody3D({ shape: box(), position: v(0, 0.5 + i) })));

    return { world, support, bodies };
  };

  it('maintains a ten-box column through rest and wakes the column on support removal', () => {
    const { world, support, bodies } = tower(10);
    step(world, 600);

    for (const [i, body] of bodies.entries()) {
      expect(Math.abs(body.position.y - 0.5 - i)).toBeLessThan(0.05);
      expect(body.sleeping).toBe(true);
    }

    support.destroy();
    step(world, 20);

    for (const [i, body] of bodies.entries()) {
      expect(body.sleeping).toBe(false);
      expect(body.position.y).toBeLessThan(i + 0.1);
    }
  });

  it('propagates force and impulse wake through contacts without linking through a shared floor', () => {
    const { world, bodies } = tower(3);
    const other = world.add(new PhysicsBody3D({ shape: box(), position: v(4, 0.5) }));
    step(world, 180);
    expect(bodies.every(b => b.sleeping)).toBe(true);
    bodies[2].applyForce(v(1));
    world.step(1 / 60);
    expect(bodies.every(b => !b.sleeping)).toBe(true);
    step(world, 120);
    expect(bodies.every(b => b.sleeping)).toBe(true);
    bodies[0].applyImpulse(v(1));
    world.step(1 / 60);
    expect(bodies.every(b => !b.sleeping)).toBe(true);
    expect(other.sleeping).toBe(true);
  });

  it('splits a sleeping stack when a middle body is removed', () => {
    const { world, bodies } = tower(3);
    step(world, 120);
    expect(bodies.every(b => b.sleeping)).toBe(true);
    bodies[1].destroy();
    step(world, 180);
    expect(bodies[2].position.y).toBeCloseTo(1.5, 1);
    expect(bodies[0].position.y).toBeCloseTo(0.5, 2);
    expect(bodies[0].sleeping && bodies[2].sleeping).toBe(true);
  });

  it('moves a sleeping passenger using a kinematic target then stops', () => {
    const { world, support, bodies } = tower(1, 'kinematic');
    step(world, 120);
    expect(bodies[0].sleeping).toBe(true);

    for (let i = 1; i <= 60; i++) {
      support.setTarget(v(i / 60, -0.5 + i / 60));
      world.step(1 / 60);
    }

    expect(support.position.y).toBeCloseTo(0.5, 7);
    expect(bodies[0].position.y).toBeCloseTo(1.5, 1);
    expect(bodies[0].position.x).toBeGreaterThan(0.7);
    step(world, 120);
    expect(support.position.x).toBeCloseTo(1, 9);
    expect(bodies[0].sleeping).toBe(true);
  });

  it('settles a pyramid without collapsing', () => {
    const world = new PhysicsWorld3D();
    floor(world);

    for (let i = 0; i < 6; i++) {
      for (let j = 0; j < 6 - i; j++) {
        world.add(new PhysicsBody3D({ shape: box(), position: v((j - (5 - i) / 2) * 1.03, i + 0.5) }));
      }
    }

    step(world, 300);
    const peak = world.bodies[world.bodies.length - 1];
    expect(peak.position.y).toBeCloseTo(5.5, 1);
    expect(Math.abs(peak.position.x)).toBeLessThan(0.05);
    expect(peak.sleeping).toBe(true);
  });

  it('replays a mixed pile identically in separate worlds on this engine', () => {
    const run = () => {
      const world = new PhysicsWorld3D();
      floor(world);
      const shapes = [sphere(0.36), box(0.35, 0.35, 0.35), capsule(0.25, 0.25)];
      const pile = Array.from({ length: 24 }, (_, i) =>
        world.add(
          new PhysicsBody3D({
            shape: shapes[i % 3],
            position: v((i % 3) * 0.82, 1 + Math.floor(i / 6) * 1.05, (Math.floor(i / 3) % 2) * 0.82),
            rotation: turnZ(0.2 * i),
          }),
        ),
      );
      step(world, 180);

      return pile.map(({ position: p, rotation: q }) => {
        expect(p.y).toBeGreaterThan(0.2);
        expect(p.y).toBeLessThan(5);
        expect(Math.hypot(q.x, q.y, q.z, q.w)).toBeCloseTo(1, 10);

        return [p.x, p.y, p.z, q.x, q.y, q.z, q.w];
      });
    };

    expect(run()).toEqual(run());
  });
});
