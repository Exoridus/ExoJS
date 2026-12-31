import { describe, expect, it, vi } from 'vitest';

import type { Body } from '../../../../src/physics/3d/Body';
import type { ContactRefresh } from '../../../../src/physics/3d/ContactRefresh';
import { createConvexHull3D, PhysicsBody3D, PhysicsWorld3D } from '../../../../src/physics/3d/index';

const v = (x = 0, y = 0, z = 0) => ({ x, y, z });

const getRefresh = (world: PhysicsWorld3D): ContactRefresh => (world as unknown as { _refresh: ContactRefresh })._refresh;

describe('speculative contacts and reduced collision refresh (Stage IV-B)', () => {
  it('enforces vn >= -g/H on inelastic convex approach with zero friction, split, restitution, or false events', () => {
    const world = new PhysicsWorld3D({ gravity: v(), substeps: 1 });
    world.add(
      new PhysicsBody3D({
        type: 'static',
        shape: { type: 'box', halfExtents: v(1, 5, 5) },
        position: v(1, 0, 0),
        friction: 1,
        restitution: 0,
      }),
    );
    // Box approaches wall at x = 0 from x = -1.5 (halfExtent 0.5 -> gap = 1.0 m) with tangential vy = 10 m/s and closing vx = 120 m/s.
    const mover = world.add(
      new PhysicsBody3D({
        shape: { type: 'box', halfExtents: v(0.5, 0.5, 0.5) },
        position: v(-1.5, 0, 0),
        linearVelocity: v(120, 10, 0),
        friction: 1,
        restitution: 0,
        linearDamping: 0,
        angularDamping: 0,
      }),
    ) as Body;

    const events: string[] = [];
    world.onEvent(e => events.push(e.type));
    const epochBefore = mover.motionEpoch;

    world.step(1 / 60);

    // Speculative contact caps normal approach at gap/h = 60 m/s, arriving at x = -0.5 with zero penetration.
    expect(mover.position.x).toBeCloseTo(-0.5, 6);
    // Zero speculative friction or torsional friction: tangential vy and spin must remain untouched.
    expect(mover.linearVelocity.y).toBeCloseTo(10, 10);
    expect(Math.hypot(mover.angularVelocity.x, mover.angularVelocity.y, mover.angularVelocity.z)).toBeLessThan(1e-10);
    // Zero confirmed events or contacts published during speculative proximity.
    expect(events).toEqual([]);
    world.forEachContact(() => {
      throw new Error('Speculative contact must not publish confirmed contacts.');
    });
    // Speculative velocity change invalidates motion epoch.
    expect(mover.motionEpoch).toBeGreaterThan(epochBefore);
    expect(getRefresh(world).diagnostics.speculativeEmitted).toBeGreaterThanOrEqual(1);
    world.remove(mover);
    expect(getRefresh(world)).toMatchObject({ _specPool: [] });
  });

  it('does not allow speculative contacts to form false support or sleep-graph edges', () => {
    const world = new PhysicsWorld3D({ gravity: v(0, -10, 0), substeps: 1, sleepTime: 0.01 });
    world.add(new PhysicsBody3D({ type: 'static', shape: { type: 'sphere', radius: 0.5 }, position: v(0, 0, 0) }));
    const ball = world.add(
      new PhysicsBody3D({
        shape: { type: 'sphere', radius: 0.5 },
        position: v(0, 1.05, 0),
        linearVelocity: v(0, -10, 0),
        restitution: 0,
      }),
    );

    world.step(1 / 60);

    expect(ball.sleeping).toBe(false);
    expect(world.activeCount).toBe(1);
  });

  it('preserves full elastic restitution by bypassing speculative slowdown for elastic pairs', () => {
    const world = new PhysicsWorld3D({ gravity: v(), substeps: 4 });
    world.add(
      new PhysicsBody3D({
        type: 'static',
        shape: { type: 'box', halfExtents: v(0.5, 5, 5) },
        position: v(0.5, 0, 0),
        restitution: 1,
        friction: 0,
      }),
    );
    const ball = world.add(
      new PhysicsBody3D({
        shape: { type: 'sphere', radius: 0.2 },
        position: v(-1, 0, 0),
        linearVelocity: v(60, 0, 0),
        restitution: 1,
        friction: 0,
        linearDamping: 0,
      }),
    );

    for (let i = 0; i < 3; i++) {
      world.step(1 / 60);
    }

    expect(getRefresh(world).diagnostics.speculativeEmitted).toBe(0);
    expect(ball.linearVelocity.x).toBeCloseTo(-60, 6);
  });

  it('reuses settled intra-step full patches while regenerating on lift-off, partial patches, teleports, and sensors', () => {
    const world = new PhysicsWorld3D({ gravity: v(0, -9.81, 0), substeps: 4 });
    world.add(new PhysicsBody3D({ type: 'static', shape: { type: 'box', halfExtents: v(10, 0.5, 10) }, position: v(0, -0.5, 0) }));
    const box = world.add(
      new PhysicsBody3D({
        shape: { type: 'box', halfExtents: v(0.5, 0.5, 0.5) },
        position: v(0, 0.5, 0),
        allowSleep: false,
      }),
    );
    const sensor = world.add(
      new PhysicsBody3D({
        type: 'static',
        sensor: true,
        shape: { type: 'box', halfExtents: v(0.5, 0.5, 0.5) },
        position: v(3, 0.5, 0),
      }),
    );

    const events: string[] = [];
    world.onEvent(e => events.push(e.type));

    // Step settled resting box: full refresh on substep 0, reused on substeps 1..3 (3 reuses per step).
    const testSpy = vi.spyOn((world as unknown as { _collision: { test: (...args: unknown[]) => boolean } })._collision, 'test');

    for (let i = 0; i < 10; i++) {
      world.step(1 / 60);
    }

    const diag = getRefresh(world).diagnostics;
    expect(diag.intraStepReuses).toBeGreaterThanOrEqual(25);
    expect(testSpy.mock.calls.length).toBeLessThan(20);

    // Teleport into sensor -> must immediately detect triggerenter without stale cache masking it.
    box.teleport(v(3, 0.5, 0));
    world.step(1 / 60);
    expect(events).toContain('triggerenter');

    // Teleport out of sensor -> must immediately emit triggerexit.
    box.teleport(v(0, 0.5, 0));
    world.step(1 / 60);
    expect(events).toContain('triggerexit');
    expect(sensor.active).toBe(true);
  });

  it('matches full-refresh reference closely on settled compound and convex hull stacks', () => {
    const makeHull = () =>
      createConvexHull3D([
        v(-0.4, -0.4, -0.4),
        v(0.4, -0.4, -0.4),
        v(0.4, 0.4, -0.4),
        v(-0.4, 0.4, -0.4),
        v(-0.4, -0.4, 0.4),
        v(0.4, -0.4, 0.4),
        v(0.4, 0.4, 0.4),
        v(-0.4, 0.4, 0.4),
      ]);

    const run = (reduced: boolean) => {
      const w = new PhysicsWorld3D({ gravity: v(0, -9.81, 0), substeps: 4 });
      getRefresh(w).enabled = reduced;
      w.add(new PhysicsBody3D({ type: 'static', shape: { type: 'box', halfExtents: v(10, 0.5, 10) }, position: v(0, -0.5, 0) }));
      const hull = makeHull();
      const b1 = w.add(new PhysicsBody3D({ shape: hull, position: v(0, 0.41, 0) }));
      const b2 = w.add(new PhysicsBody3D({ shape: hull, position: v(0, 1.22, 0) }));
      const comp = w.add(new PhysicsBody3D({ shape: { type: 'box', halfExtents: v(0.3, 0.3, 0.3) }, position: v(3, 0.31, 0) }));
      comp.addCollider({ shape: { type: 'box', halfExtents: v(0.3, 0.3, 0.3) }, offset: v(0.6, 0, 0) });

      for (let i = 0; i < 180; i++) {
        w.step(1 / 60);
      }

      return {
        b1y: b1.position.y,
        b2y: b2.position.y,
        cy: comp.position.y,
        active: w.activeCount,
        reuses: getRefresh(w).diagnostics.intraStepReuses,
      };
    };

    const full = run(false);
    const reduced = run(true);

    expect(reduced.active).toBe(0);
    expect(reduced.reuses).toBeGreaterThan(100);
    expect(Math.abs(reduced.b1y - full.b1y)).toBeLessThan(0.002);
    expect(Math.abs(reduced.b2y - full.b2y)).toBeLessThan(0.004);
    expect(Math.abs(reduced.cy - full.cy)).toBeLessThan(0.002);
  });
});
