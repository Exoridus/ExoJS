import { describe, expect, it, vi } from 'vitest';

import { createTriangleMesh3D, PhysicsBody3D, PhysicsWorld3D } from '../../../../src/physics/3d/index';

const v = (x = 0, y = 0, z = 0) => ({ x, y, z });

const observe = (world: PhysicsWorld3D) =>
  vi.spyOn((world as unknown as { _collision: { test: (...args: unknown[]) => boolean } })._collision, 'test');

describe('contact verification at fixed step boundaries', () => {
  it('verifies a resting patch once per tick and transports it across substeps', () => {
    const world = new PhysicsWorld3D({ gravity: v(0, -9.81, 0), substeps: 4 });
    world.add(new PhysicsBody3D({ type: 'static', shape: { type: 'box', halfExtents: v(10, 0.5, 10) }, position: v(0, -0.5, 0) }));
    world.add(
      new PhysicsBody3D({
        shape: { type: 'box', halfExtents: v(0.5, 0.5, 0.5) },
        position: v(0, 0.5, 0),
        allowSleep: false,
      }),
    );

    const testSpy = observe(world);
    const events: string[] = [];
    world.onEvent(e => events.push(e.type));

    // Warm up 2 steps so the box settles into a stable 4-point patch.
    world.step(1 / 60);
    world.step(1 / 60);
    testSpy.mockClear();

    for (let i = 0; i < 8; i++) {
      world.step(1 / 60);
    }

    expect(testSpy).toHaveBeenCalledTimes(8);
    expect(events).toEqual(['collisionenter']);
  });

  it('regenerates sliding witnesses after each millimeter of motion', () => {
    const world = new PhysicsWorld3D({ gravity: v(), substeps: 1 });
    const testSpy = observe(world);
    world.add(new PhysicsBody3D({ type: 'static', shape: { type: 'box', halfExtents: v(10, 0.5, 10) }, position: v(0, -0.5, 0) }));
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
    testSpy.mockClear();

    for (let i = 0; i < 6; i++) {
      world.step(1 / 60);
    }

    expect(slider.position.x).toBeGreaterThan(0.005);
    expect(testSpy).toHaveBeenCalledTimes(6);
  });

  it('invalidates immediately on teleport, compound geometry edit, and motion reversal', () => {
    const world = new PhysicsWorld3D({ gravity: v(0, -9.81, 0), substeps: 2 });
    const events: string[] = [];
    world.onEvent(e => events.push(e.type));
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

    box.teleport(v(1, 0.5, 0));
    world.step(1 / 60);
    expect(box.position.x).toBeCloseTo(1, 3);

    box.addCollider({ shape: { type: 'box', halfExtents: v(0.2, 0.2, 0.2) }, offset: v(0, 0.6, 0) });
    world.step(1 / 60);
    expect(box.colliders.length).toBe(2);

    events.length = 0;
    box.setVelocity(v(0, 2, 0));
    world.step(1 / 60);
    expect(events).toEqual(['collisionexit']);
  });

  it('checks mesh contacts on each substep', () => {
    const wSurf = new PhysicsWorld3D({ gravity: v(0, -9.81, 0), substeps: 2 });
    const testSpy = observe(wSurf);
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

    expect(testSpy).toHaveBeenCalledTimes(10);
  });

  it('ends a trigger episode when the body leaves without generating solver contacts', () => {
    const world = new PhysicsWorld3D({ gravity: v() });
    const shape = { type: 'sphere', radius: 0.5 } as const;
    const events: string[] = [];
    world.onEvent(e => events.push(e.type));
    world.add(new PhysicsBody3D({ type: 'static', shape, sensor: true }));
    const b = world.add(new PhysicsBody3D({ shape, position: v(0.99) }));
    world.step(1 / 60);
    b.setVelocity(v(2));
    world.step(1 / 60);
    expect(events).toEqual(['triggerenter', 'triggerexit']);
    expect(b.linearVelocity.x).toBeCloseTo(2, 2);
  });
});
