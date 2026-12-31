// Shared value types for the physics package. Kept dependency-light so the
// shapes, colliders and world modules can all reference them without cycles.

/**
 * Simulation role of a {@link PhysicsBody}.
 *
 * - `dynamic` - fully simulated: finite mass, integrated under gravity, forces
 *   and contact impulses.
 * - `static` - never integrated; infinite mass. Ground, walls, level geometry.
 * - `kinematic` - moved only by its game-driven velocity (teleported with
 *   `setTransform`); infinite mass, unaffected by contacts. Platforms, doors.
 */
export enum BodyType {
  Static = 'static',
  Dynamic = 'dynamic',
  Kinematic = 'kinematic',
}

/**
 * Per-collider collision filter. A pair is considered for collision only when
 * each collider's {@link mask} includes the other's {@link category}. A
 * non-zero {@link group} overrides category/mask: identical positive groups
 * always collide, identical negative groups never do.
 */
export interface CollisionFilter {
  /** Category bits this collider belongs to. Default `0x0001`. */
  category: number;
  /** Categories this collider collides with. Default `0xffff`. */
  mask: number;
  /** Signed override group; `0` defers to category/mask. Default `0`. */
  group: number;
}

/** The default collider filter: category 1, collides with everything, no group. */
export const defaultFilter: Readonly<CollisionFilter> = Object.freeze({
  category: 0x0001,
  mask: 0xffff,
  group: 0,
});

/**
 * Normalise `filter` into `target`, so a hot path can reuse one record instead
 * of allocating a filter per query. Returns `target` for chaining.
 */
export const resolveFilterInto = (filter: Partial<CollisionFilter> | undefined, target: CollisionFilter): CollisionFilter => {
  target.category = filter?.category ?? defaultFilter.category;
  target.mask = filter?.mask ?? defaultFilter.mask;
  target.group = filter?.group ?? defaultFilter.group;

  return target;
};

/** Normalise a partial filter against {@link defaultFilter}. */
export const resolveFilter = (filter?: Partial<CollisionFilter>): CollisionFilter =>
  resolveFilterInto(filter, { category: defaultFilter.category, mask: defaultFilter.mask, group: defaultFilter.group });

/**
 * Decide whether two filters permit a collision/overlap. Implements the
 * standard category/mask rule with the signed-group override (Box2D/Matter
 * semantics).
 */
export const shouldCollide = (a: CollisionFilter, b: CollisionFilter): boolean => {
  if (a.group !== 0 && a.group === b.group) {
    return a.group > 0;
  }

  return (a.mask & b.category) !== 0 && (b.mask & a.category) !== 0;
};
