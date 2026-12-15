/** A validated resource index must remain in range even when its implementation changes. */
export const requireValue = <T>(value: T | undefined): T => {
  if (value === undefined) {
    throw new RangeError('Spatial deformation data access exceeded its validated capacity.');
  }

  return value;
};
