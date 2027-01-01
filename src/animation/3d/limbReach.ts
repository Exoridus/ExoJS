/** World distance at a given flexion, stable for nearly folded unequal bones. */
export const limbReach = (first: number, second: number, bend: number): number =>
  Math.hypot(first - second, 2 * Math.sqrt(first * second) * Math.cos(bend / 2));
