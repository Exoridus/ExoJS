import type { Seconds } from '@codexo/exojs';

import type { CollisionEvent, ContactPoint } from './events';

/** An owned observation of one discrete solver contact point. */
export interface SolvedContactPoint extends ContactPoint {
  /** Geometric feature identifier, stable while this manifold's contacting features remain unchanged. */
  readonly featureId: number;
  /**
   * Relative contact-point velocity of B minus A along the A-to-B normal, in
   * px/s. Negative means closing. Includes angular velocity at the original
   * contact arms; sampled before this fixed step's forces and warm starting.
   */
  readonly incomingNormalVelocity: number;
  /**
   * Relative normal velocity in px/s after the final restitution pass, using
   * the solver's rotated contact arms. Positive means separating. Sampled
   * before CCD and movement follower correction, not during event dispatch.
   */
  readonly outgoingNormalVelocity: number;
  /**
   * Final nonnegative normal warm-start accumulator, in mass-unit * px/s.
   * This is the last substep's accumulated value plus the restitution change,
   * NOT total impulse over the fixed step. Warm starts reapply it per substep;
   * for a resting load it is approximately mass * gravity * substep duration.
   */
  readonly accumulatedNormalImpulse: number;
  /**
   * Final signed tangent warm-start accumulator, in mass-unit * px/s, with
   * the same substep meaning as accumulatedNormalImpulse. Tangent direction
   * is (-normal.y, normal.x); a positive impulse acts along it on B and
   * against it on A. It includes friction, not joint or CCD impulses.
   */
  readonly accumulatedTangentImpulse: number;
}

/**
 * Frozen observation of a solved discrete manifold, captured after restitution
 * and dispatched after the fixed step's collision/sensor notifications.
 * Positions, penetration and normal come from detection at step start; the
 * velocities and impulses have the sampling phases documented on each point.
 *
 * Body and collider references are borrowed live objects, while all numeric
 * values and the points array are owned immutable snapshots. A chain may
 * produce several observations with the same authored colliders: the identity
 * of one manifold is (colliderA, partA, colliderB, partB), and featureId identifies
 * a point only within that manifold. No pooled records or edge proxies escape.
 *
 * Sensors, disabled or sleeping contacts, and CCD-only impacts do not produce
 * observations. The latter have no discrete solver manifold for this step.
 */
export interface ContactSolvedEvent extends CollisionEvent {
  /** Zero-based chain edge index on colliderA, or null for a whole shape. */
  readonly partA: number | null;
  /** Zero-based chain edge index on colliderB, or null for a whole shape. */
  readonly partB: number | null;
  readonly points: readonly SolvedContactPoint[];
  /** Whether this discrete manifold began touching this step, independent of authored-chain aggregation. */
  readonly began: boolean;
  /** Duration of this complete fixed step in seconds, not one solver substep. */
  readonly step: Seconds;
}
