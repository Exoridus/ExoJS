/**
 * Positive log-spectral difference against a bounded temporal maximum. A
 * frequency radius also follows neighbouring spectral trajectories to suppress
 * vibrato. Scratch storage belongs to the caller; this function never allocates.
 */
export const spectralFlux = (
  current: Float32Array,
  history: readonly Float32Array[],
  frequencyRadius = 0,
  bands?: Float64Array,
  lowEnd = Math.round(current.length * 0.25),
  midEnd = Math.round(current.length * 0.6),
): number => {
  let flux = 0;
  bands?.fill(0);

  for (let bin = 0; bin < current.length; bin++) {
    let maximum = 0;
    const first = Math.max(0, bin - frequencyRadius);
    const last = Math.min(current.length - 1, bin + frequencyRadius);

    for (let frame = 0; frame < history.length; frame++) {
      for (let previous = first; previous <= last; previous++) {
        maximum = Math.max(maximum, history[frame]![previous]!);
      }
    }

    const difference = Math.max(0, current[bin]! - maximum);
    flux += difference;

    if (bands) {
      const band = bin < lowEnd ? 0 : Number(bin >= midEnd) + 1;
      bands[band] = bands[band]! + difference;
    }
  }

  return flux;
};
