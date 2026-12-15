/** Internal initialization/layout invariant, retained in production for deterministic resource failures. */
export const requireSpatialValue = <T>(value: T | null | undefined): T => {
  if (value === null || value === undefined) {
    throw new Error('Spatial VFX resource or storage layout is unavailable.');
  }

  return value;
};
