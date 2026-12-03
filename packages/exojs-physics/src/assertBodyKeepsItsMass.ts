import type { Collider } from './Collider';

/**
 * Reject removing the last collider a dynamic body's mass rests on while it still
 * holds others. Such a body keeps colliding but has `invMass === 0`, which the
 * solver cannot tell apart from a static body - the same state `PhysicsBody`
 * refuses to be constructed in.
 *
 * Removing the body's *only* collider is fine: a body with no geometry at all is
 * a body still being assembled, not a silently broken one.
 */
export const assertBodyKeepsItsMass = (collider: Collider, pendingRemovals: ReadonlySet<Collider>): void => {
  const body = collider.body;

  if (body.type !== 'dynamic' || collider.shape.massProperties === null || collider.density <= 0) {
    return;
  }

  let remaining = 0;

  for (const other of body.colliders) {
    // A collider already queued for removal in this same dispatch is as good as
    // gone: without this, two `destroyCollider` calls in one callback each pass
    // the check against the pre-deferral set, and both deferred removals then
    // apply, leaving the body massless.
    if (other === collider || pendingRemovals.has(other)) {
      continue;
    }

    if (other.shape.massProperties !== null && other.density > 0) {
      return;
    }

    remaining++;
  }

  if (remaining === 0) {
    return;
  }

  throw new Error(
    'PhysicsWorld.destroyCollider: this is the only collider carrying mass for a dynamic body — removing it would leave the body colliding but massless. Destroy the body instead, or give it another solid collider first.',
  );
};
