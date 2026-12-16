import { PhysicsWorld3D } from '@codexo/exojs/physics/3d';
import { expect, it } from 'vitest';

import { createRagdoll } from '../../examples/shared/ragdoll';

it('collides, collapses and reassembles two full mannequins without orphan bodies', () => {
  const world = new PhysicsWorld3D({ iterations: 24 });
  const floor = world.createBody({
    type: 'static',
    shape: { type: 'box', halfExtents: { x: 6, y: 0.15, z: 5 } },
    position: { x: 0, y: -0.15, z: 0 },
  });

  for (let cycle = 0; cycle < 2; cycle++) {
    const left = createRagdoll(world, -0.85);
    const right = createRagdoll(world, 0.85);
    let collided = false;
    const off = world.onEvent(({ a, b, type }) => {
      if (type === 'collisionenter' && left.bodies.includes(a) && right.bodies.includes(b)) {
        collided = true;
      }
    });

    for (const doll of [left, right]) {
      expect(doll.bodies).toHaveLength(12);
      expect(doll.head.position.y).toBe(1.69);
      const side = doll === left ? 1 : -1;
      doll.torso.applyImpulse({ x: 85 * side, y: 54, z: 9 * side });
      doll.head.applyAngularImpulse({ x: 0, y: 0.65, z: -side * 1.6 });
    }

    for (let frame = 0; frame < 300; frame++) {
      world.step();
    }

    expect(collided).toBe(true);
    off();

    for (const doll of [left, right]) {
      expect(doll.head.position.y).toBeLessThan(0.65);

      for (const body of doll.bodies) {
        expect(body.bounds.min.y).toBeGreaterThan(-0.02);
        expect(Math.hypot(body.linearVelocity.x, body.linearVelocity.y, body.linearVelocity.z)).toBeLessThan(0.15);
        body.destroy();
      }
    }

    expect(world.bodies).toEqual([floor]);
  }

  world.destroy();
});
