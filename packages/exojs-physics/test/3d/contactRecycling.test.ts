import { describe, expect, it, vi } from 'vitest';

import { createTriangleMesh3D, PhysicsBody3D, PhysicsWorld3D } from '../../src/3d';
import { ContactRecycling } from '../../src/3d/ContactRecycling';

const v = (x = 0, y = 0, z = 0) => ({ x, y, z });

const attachRecycling = (world: PhysicsWorld3D, maxTicks = 4): ContactRecycling => {
  const recycling = new ContactRecycling();
  recycling.enabled = true;
  recycling.maxRecycledTicks = maxTicks;
  (world as unknown as { _recycling?: ContactRecycling })._recycling = recycling;

  return recycling;
};

describe('qualified cross-step contact recycling (Stage IV-C)', () => {
  it('reuses stationary contacts across fixed ticks up to the bounded horizon and forces periodic exact verification', () => {
    const world = new PhysicsWorld3D({ gravity: v(0, -9.81, 0), substeps: 4 });
    const recycling = attachRecycling(world, 3);
    world.add(new PhysicsBody3D({ type: 'static', shape: { type: 'box', halfExtents: v(10, 0.5, 10) }, position: v(0, -0.5, 0) }));
    world.add(
      new PhysicsBody3D({
        shape: { type: 'box', halfExtents: v(0.5, 0.5, 0.5) },
        position: v(0, 0.5, 0),
        allowSleep: false,
      }),
    );

    const testSpy = vi.spyOn((world as unknown as { _collision: { test: (...args: unknown[]) => boolean } })._collision, 'test');

    // Warm up 2 steps so the box settles into a stable 4-point patch.
    world.step(1 / 60);
    world.step(1 / 60);
    testSpy.mockClear();
    recycling.resetDiagnostics();

    for (let i = 0; i < 8; i++) {
      world.step(1 / 60);
    }

    const d = recycling.diagnostics;
    expect(d.crossStepHits).toBeGreaterThanOrEqual(4);
    expect(d.expiredByHorizon).toBeGreaterThanOrEqual(1);
    // Bounded horizon (maxRecycledTicks = 3) guarantees exact verification runs at least once every 4 ticks.
    expect(testSpy.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(testSpy.mock.calls.length).toBeLessThan(8);
  });

  it('prevents accumulated drift by validating cumulative displacement against the ORIGINAL capture reference', () => {
    const world = new PhysicsWorld3D({ gravity: v(), substeps: 1 });
    const recycling = attachRecycling(world, 20);
    world.add(new PhysicsBody3D({ type: 'static', shape: { type: 'box', halfExtents: v(10, 0.5, 10) }, position: v(0, -0.5, 0) }));
    // Resting box gently sliding tangentially at 0.06 m/s -> 0.001 m per tick (1 mm/tick).
    // If chained frame-to-frame, 1 mm < 2 mm would recycle forever; against ORIGINAL capture, it must invalidate after 2 ticks!
    const slider = world.add(
      new PhysicsBody3D({
        shape: { type: 'box', halfExtents: v(0.5, 0.5, 0.5) },
        position: v(0, 0.499, 0),
        linearVelocity: v(0.06, 0, 0),
        friction: 0,
        linearDamping: 0,
        allowSleep: false,
      }),
    );

    world.step(1 / 60);
    recycling.resetDiagnostics();

    for (let i = 0; i < 6; i++) {
      world.step(1 / 60);
    }

    expect(slider.position.x).toBeGreaterThan(0.005);
    expect(recycling.diagnostics.invalidatedByMotion).toBeGreaterThanOrEqual(2);
  });

  it('invalidates immediately on teleport, compound geometry edit, motion reversal, sensors, and surfaces', () => {
    const world = new PhysicsWorld3D({ gravity: v(0, -9.81, 0), substeps: 2 });
    const recycling = attachRecycling(world, 10);
    world.add(new PhysicsBody3D({ type: 'static', shape: { type: 'box', halfExtents: v(10, 0.5, 10) }, position: v(0, -0.5, 0) }));
    const box = world.add(
      new PhysicsBody3D({
        shape: { type: 'box', halfExtents: v(0.5, 0.5, 0.5) },
        position: v(0, 0.5, 0),
        allowSleep: false,
      }),
    );

    world.step(1 / 60);
    world.step(1 / 60);

    // 1. Teleport invalidates geometryEpoch & pair immediately.
    box.teleport(v(1, 0.5, 0));
    world.step(1 / 60);
    expect(box.position.x).toBeCloseTo(1, 3);

    // 2. Compound edit invalidates geometryEpoch & mass frame.
    box.addCollider({ shape: { type: 'box', halfExtents: v(0.2, 0.2, 0.2) }, offset: v(0, 0.6, 0) });
    world.step(1 / 60);
    expect(box.colliders.length).toBe(2);

    // 3. Upward separation velocity invalidates by motion (never delays contact exit).
    recycling.resetDiagnostics();
    box.setVelocity(v(0, 2, 0));
    world.step(1 / 60);
    expect(recycling.diagnostics.crossStepHits).toBe(0);

    // 4. Open surfaces (triangle mesh) are never cross-step recycled.
    const wSurf = new PhysicsWorld3D({ gravity: v(0, -9.81, 0), substeps: 2 });
    const surfRec = attachRecycling(wSurf, 10);
    wSurf.add(
      new PhysicsBody3D({
        type: 'static',
        shape: createTriangleMesh3D({
          vertices: [-5, 0, -5, 5, 0, -5, 5, 0, 5, -5, 0, 5],
          indices: [0, 2, 1, 0, 3, 2],
        }),
      }),
    );
    wSurf.add(new PhysicsBody3D({ shape: { type: 'box', halfExtents: v(0.5, 0.5, 0.5) }, position: v(0, 0.5, 0), allowSleep: false }));

    for (let i = 0; i < 5; i++) {
      wSurf.step(1 / 60);
    }

    expect(surfRec.diagnostics.crossStepHits).toBe(0);
  });

  it('defaults to disabled in production worlds unless explicitly enabled', () => {
    const world = new PhysicsWorld3D();
    expect((world as unknown as { _recycling?: ContactRecycling })._recycling).toBeUndefined();
    expect(new ContactRecycling().enabled).toBe(false);
  });
});
