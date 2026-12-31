import { describe, expect, it } from 'vitest';

import type { AdaptiveSolver } from '../../../../src/physics/3d/AdaptiveSolver';
import { PhysicsBody3D, PhysicsWorld3D, type PhysicsWorldOptions3D, SphericalJoint3D } from '../../../../src/physics/3d/index';

const box = { type: 'box', halfExtents: { x: 0.1, y: 0.1, z: 0.1 } } as const;

const settledJoint = (quality?: PhysicsWorldOptions3D['quality']) => {
  const world = new PhysicsWorld3D({ gravity: { x: 0, y: 0, z: 0 }, ...(quality === undefined ? {} : { quality }) });
  const a = world.add(new PhysicsBody3D({ type: 'static', shape: box }));
  const b = world.add(new PhysicsBody3D({ shape: box, position: { x: 1, y: 0, z: 0 } }));
  world.addJoint(new SphericalJoint3D({ a, b, anchorA: { x: 1, y: 0, z: 0 } }));
  world.step(1 / 60);
  const { diagnostics } = (world as unknown as { _adaptive: AdaptiveSolver })._adaptive;
  const result = { ...diagnostics, x: b.position.x, substeps: world.substeps, iterations: world.iterations };
  world.destroy();

  return result;
};

describe('3D simulation quality', () => {
  it('certifies independent constraints separately across a shared immovable anchor', () => {
    const world = new PhysicsWorld3D({ quality: 'performance', substeps: 1, gravity: { x: 0, y: 0, z: 0 } });
    const anchor = world.add(new PhysicsBody3D({ type: 'static', shape: box }));

    for (const x of [-1, 1]) {
      const body = world.add(new PhysicsBody3D({ shape: box, position: { x, y: 0, z: 0 } }));
      world.addJoint(new SphericalJoint3D({ a: anchor, b: body, anchorA: { x, y: 0, z: 0 } }));
    }

    world.step(1 / 60);
    const { diagnostics } = (world as unknown as { _adaptive: AdaptiveSolver })._adaptive;
    expect(diagnostics.substepsSolved).toBe(1);
    expect(diagnostics.earlyExits).toBe(2);
    world.destroy();
  });

  it('accepts custom convergence settings and rejects invalid settings before changing policy', () => {
    const custom = { checkInterval: 2, jointTolerance: 0.0001, contactTolerance: 0.00001 };
    expect(settledJoint(custom)).toEqual(settledJoint('performance'));
    const world = new PhysicsWorld3D({ quality: custom });
    const body = world.add(new PhysicsBody3D({ shape: box, position: { x: 2, y: 3, z: 0 } }));
    world.setQuality('balanced');
    const before = (world as unknown as { _adaptive: AdaptiveSolver })._adaptive;

    for (const invalid of [{ checkInterval: 1.5 }, { jointTolerance: NaN }, { contactTolerance: -1 }]) {
      expect(() => world.setQuality({ ...custom, ...invalid })).toThrow(RangeError);
      expect((world as unknown as { _adaptive: AdaptiveSolver })._adaptive).toBe(before);
    }

    expect(world.bodies[0]).toBe(body);
    expect(body.position.y).toBe(3);
    world.destroy();
    expect(() => world.setQuality('precision')).toThrow();
  });

  it('uses the established solver by default and for explicit precision', () => {
    expect(settledJoint('precision')).toEqual(settledJoint());
  });

  it('spends fewer iterations on a certified settled joint with the same nominal budget', () => {
    const precision = settledJoint('precision');
    const balanced = settledJoint('balanced');
    const performance = settledJoint('performance');

    expect(performance.iterations).toBe(precision.iterations);
    expect(balanced.iterations).toBe(precision.iterations);
    expect(balanced.totalIterations).toBeLessThan(precision.totalIterations);
    expect(performance.totalIterations).toBeLessThan(balanced.totalIterations);
    expect([balanced.x, performance.x]).toEqual([precision.x, precision.x]);
  });
});
