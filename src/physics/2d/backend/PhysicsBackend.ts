import type { CandidatePair } from '#physics/2d/broadphase/BroadPhase';
import type { Collider } from '#physics/2d/Collider';
import type { ContactGraph } from '#physics/2d/ContactGraph';
import type { ContactModifier } from '#physics/2d/ContactModifier';
import type { ContactSolvedEvent } from '#physics/2d/ContactSolvedEvent';
import type { SpatialIndex } from '#physics/2d/query/SpatialIndex';

/**
 * Internal world-level backend seam. The frontend {@link PhysicsWorld} delegates
 * collision detection to a single backend; binding, debug draw and queries stay
 * in the frontend so they work over any backend. In the MVP the only backend is
 * {@link NativePhysicsBackend}. This boundary is intentionally **not** a public,
 * stable contract - promoting it (or adding a Rapier backend) is a deliberate
 * later decision, so it lives outside the published surface.
 */
export interface PhysicsBackend {
  /** The persistent contact set, source of the begin/end/sensor events. */
  readonly contactGraph: ContactGraph;
  /** The latest broad-phase candidate pairs (read-only; for debug draw). */
  readonly candidatePairs: readonly CandidatePair[];
  /** Accelerated AABB-overlap query, if this backend provides one (used by {@link QueryEngine} to narrow its scan). */
  readonly spatialIndex?: SpatialIndex;
  /** Run one detection pass over `colliders`, refreshing the contact graph. Once per frame (TGS reuses the manifolds across sub-steps). */
  detect(colliders: readonly Collider[]): void;
  /** Run the world's contact modifier over this pass's solid contacts. Call between {@link detect} and island building. */
  applyContactModifier(modifier: ContactModifier): void;
  /** Build the per-frame contact constraints from the solid contacts. `h` is the sub-step duration; the soft factors derive from it plus `contactHertz`/`dampingRatio`. Call once per frame after {@link detect}. */
  prepareSolve(h: number, contactHertz: number, dampingRatio: number): void;
  /** Re-apply the cached warm-start impulses to the contacting bodies each sub-step. */
  warmStart(): void;
  /** One velocity pass over the solid contacts. `useBias` selects the main soft-bias pass; `false` is the relax pass. */
  solveVelocities(useBias: boolean): void;
  /** Restitution pass, run once per frame after the sub-step loop. */
  applyRestitution(): void;
  /** Append owned solved snapshots after restitution and before transform finalization. Opt-in observation only. */
  captureSolvedContacts(step: Seconds, output: ContactSolvedEvent[]): void;
  /** Forget any state referencing `collider` (called on destruction). */
  removeCollider(collider: Collider): void;
  /** Release all backend state. */
  destroy(): void;
}
import type { Seconds } from '#core/units';
