import { describe, expect, it } from 'vitest';

import { PhysicsBody3D, PhysicsWorld3D, RevoluteJoint3D, SphericalJoint3D } from '../../../../src/physics/3d/index';
import type { AdaptiveSolver } from '../../../../src/physics/3d/AdaptiveSolver';

const v = (x = 0, y = 0, z = 0) => ({ x, y, z });

const getAdaptive = (world: PhysicsWorld3D): AdaptiveSolver => (world as unknown as { _adaptive: AdaptiveSolver })._adaptive;

describe('residual-gated adaptive solver budgets (Stage IV-D)', () => {
  it('preserves exact fixed budgets on default 4x5 worlds with zero early exits', () => {
    const world = new PhysicsWorld3D();
    world.add(new PhysicsBody3D({ type: 'static', shape: { type: 'box', halfExtents: v(10, 0.5, 10) }, position: v(0, -0.5, 0) }));
    world.add(new PhysicsBody3D({ shape: { type: 'box', halfExtents: v(0.5, 0.5, 0.5) }, position: v(0, 0.5, 0), allowSleep: false }));

    for (let i = 0; i < 10; i++) {
      world.step(1 / 60);
    }

    const d = getAdaptive(world).diagnostics;
    expect(d.earlyExits).toBe(0);
    expect(d.totalIterations).toBe(d.substepsSolved * world.iterations);
  });

  it('converges early on settled high-budget articulated worlds while preserving anchor accuracy', () => {
    const run = (enabled: boolean) => {
      const world = new PhysicsWorld3D({ gravity: v(0, -9.81, 0), substeps: 4, iterations: 24 });
      getAdaptive(world).enabled = enabled;
      const anchor = world.add(new PhysicsBody3D({ type: 'static', shape: { type: 'sphere', radius: 0.1 }, position: v(0, 5, 0) }));
      let prev = anchor;
      const links: PhysicsBody3D[] = [];

      for (let i = 0; i < 6; i++) {
        const link = world.add(
          new PhysicsBody3D({
            shape: { type: 'sphere', radius: 0.15 },
            position: v(0, 4.5 - i * 0.5, 0),
            linearDamping: 1,
            allowSleep: false,
          }),
        );
        world.addJoint(new SphericalJoint3D({ a: prev, b: link, anchorA: v(0, -0.25, 0), anchorB: v(0, 0.25, 0) }));
        links.push(link);
        prev = link;
      }

      for (let s = 0; s < 120; s++) {
        world.step(1 / 60);
      }

      const d = getAdaptive(world).diagnostics;

      return {
        endY: links[links.length - 1]!.position.y,
        avgIt: d.totalIterations / Math.max(1, d.substepsSolved),
        earlyExits: d.earlyExits,
      };
    };

    const fixed = run(false);
    const adapt = run(true);

    expect(adapt.earlyExits).toBeGreaterThan(100);
    expect(adapt.avgIt).toBeLessThan(fixed.avgIt);
    expect(Math.abs(adapt.endY - fixed.endY)).toBeLessThan(1e-4);
  });

  it('does not exit early when one single constraint remains unconverged alongside many settled bodies', () => {
    const world = new PhysicsWorld3D({ gravity: v(0, -9.81, 0), substeps: 4, iterations: 16 });
    world.add(new PhysicsBody3D({ type: 'static', shape: { type: 'box', halfExtents: v(30, 0.5, 30) }, position: v(0, -0.5, 0) }));

    // 10 quiet resting boxes
    for (let i = 0; i < 10; i++) {
      world.add(
        new PhysicsBody3D({ shape: { type: 'box', halfExtents: v(0.4, 0.4, 0.4) }, position: v(i * 2 - 10, 0.4, 5), allowSleep: false }),
      );
    }

    // 1 active high-mass-ratio driven hinge shock
    const base = world.add(new PhysicsBody3D({ type: 'static', shape: { type: 'sphere', radius: 0.1 }, position: v(0, 4, -5) }));
    const heavy = world.add(
      new PhysicsBody3D({
        shape: { type: 'box', halfExtents: v(0.5, 0.2, 0.2) },
        mass: 50,
        position: v(0.5, 4, -5),
        angularVelocity: v(0, 0, 25),
      }),
    );
    const tip = world.add(
      new PhysicsBody3D({
        shape: { type: 'box', halfExtents: v(0.5, 0.2, 0.2) },
        mass: 0.1,
        position: v(1.5, 4, -5),
      }),
    );
    world.addJoint(
      new RevoluteJoint3D({
        a: base,
        b: heavy,
        anchorA: v(0, 0, 0),
        anchorB: v(-0.5, 0, 0),
        axis: v(0, 0, 1),
        motorSpeed: 20,
        maxForce: 500,
      }),
    );
    world.addJoint(
      new RevoluteJoint3D({ a: heavy, b: tip, anchorA: v(0.5, 0, 0), anchorB: v(-0.5, 0, 0), axis: v(0, 0, 1), min: -0.2, max: 0.2 }),
    );

    world.step(1 / 60);
    const d = getAdaptive(world).diagnostics;

    // Worst-case infinity-norm check must keep iterating on the active coupled hinge rather than averaging over quiet boxes.
    expect(d.maxIterationsUsed).toBe(16);
  });

  it('produces bitwise-deterministic trajectories across separate adaptive worlds', () => {
    const run = () => {
      const world = new PhysicsWorld3D({ gravity: v(0, -9.81, 0), substeps: 4, iterations: 16 });
      const root = world.add(new PhysicsBody3D({ type: 'static', shape: { type: 'sphere', radius: 0.1 }, position: v(0, 4, 0) }));
      const a = world.add(new PhysicsBody3D({ shape: { type: 'box', halfExtents: v(0.3, 0.1, 0.1) }, position: v(0.3, 4, 0) }));
      const b = world.add(new PhysicsBody3D({ shape: { type: 'box', halfExtents: v(0.3, 0.1, 0.1) }, position: v(0.9, 4, 0) }));
      world.addJoint(new SphericalJoint3D({ a: root, b: a, anchorA: v(0, 0, 0), anchorB: v(-0.3, 0, 0) }));
      world.addJoint(new SphericalJoint3D({ a, b, anchorA: v(0.3, 0, 0), anchorB: v(-0.3, 0, 0) }));

      for (let i = 0; i < 60; i++) {
        world.step(1 / 60);
      }

      return [a.position.x, a.position.y, a.position.z, b.position.x, b.position.y, b.position.z, b.linearVelocity.y];
    };

    expect(run()).toEqual(run());
  });
});
