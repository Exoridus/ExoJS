// Shared test helpers (not a *.test.ts file, so it is not collected as a suite).
import type { PointLike } from '@codexo/exojs/math';

import { Collider, type ColliderOptions } from '../../../src/physics/2d/Collider';
import { PhysicsBody } from '../../../src/physics/2d/PhysicsBody';
import { type PhysicsWorld } from '../../../src/physics/2d/PhysicsWorld';
import type { AnyShape } from '../../../src/physics/2d/shapes/AnyShape';
import type { BodyType } from '../../../src/physics/types';

/** Create a body with one collider at `position`/`angle`, returning the collider. */
export const colliderAt = (
  world: PhysicsWorld,
  shape: AnyShape,
  position: Readonly<PointLike>,
  angle = 0,
  type: `${BodyType}` = 'static',
  options: Partial<ColliderOptions> = {},
): Collider => {
  const collider = new Collider({ shape, ...options });

  world.add(new PhysicsBody({ type, position, angle, colliders: [collider] }));

  return collider;
};
