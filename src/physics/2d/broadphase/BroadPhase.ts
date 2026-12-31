import type { Collider } from '#physics/2d/Collider';

/** An unordered pair of colliders whose AABBs the broad phase reports as overlapping. */
export interface CandidatePair {
  a: Collider;
  b: Collider;
}

/**
 * Broad-phase contract: reduce the O(n²) all-pairs test to a candidate set of
 * AABB-overlapping pairs. The candidate set must contain **every** truly
 * overlapping pair of colliders on *different* bodies (zero false negatives);
 * false positives are resolved by the narrow phase. Two colliders of the same
 * body form a compound shape and must never be paired. This interface is the
 * seam behind which broad-phase implementations (currently the
 * dynamic-AABB-tree-backed `AabbTreeBroadPhase`) can be swapped without
 * touching callers.
 */
export interface BroadPhase {
  /**
   * Fill `out` with the candidate pairs for the current collider set and return
   * it. Each pair is ordered `a.id < b.id`, and the array is sorted by
   * `(a.id, b.id)` for deterministic downstream processing.
   */
  computePairs(colliders: readonly Collider[], out: CandidatePair[]): CandidatePair[];
}
