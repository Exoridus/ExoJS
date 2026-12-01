import type { Collider } from './Collider';
import type { PhysicsBody } from './PhysicsBody';

/** Mark every owned collider before its body, including deferred registrations. */
export const destroyWorldBodies = (bodies: PhysicsBody[], colliders: Collider[], detectionColliders: Collider[]): void => {
  for (const body of bodies) {
    for (const collider of body.colliders) {
      collider._markDestroyed();
    }

    body._markDestroyed();
  }

  bodies.length = 0;
  colliders.length = 0;
  detectionColliders.length = 0;
};
