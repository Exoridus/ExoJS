/** Stable descending depth order. Returns whichever caller-owned buffer holds the result. */
export const sortDepthIndices = (order: Uint32Array, scratch: Uint32Array, depths: Float64Array, count: number): Uint32Array => {
  let source = order;
  let destination = scratch;

  for (let width = 1; width < count; width *= 2) {
    for (let left = 0; left < count; left += width * 2) {
      const middle = Math.min(left + width, count);
      const right = Math.min(left + width * 2, count);
      let a = left;
      let b = middle;
      let output = left;

      while (a < middle && b < right) {
        destination[output++] = depths[source[a]!]! >= depths[source[b]!]! ? source[a++]! : source[b++]!;
      }

      while (a < middle) {
        destination[output++] = source[a++]!;
      }

      while (b < right) {
        destination[output++] = source[b++]!;
      }
    }

    const swap = source;
    source = destination;
    destination = swap;
  }

  return source;
};
