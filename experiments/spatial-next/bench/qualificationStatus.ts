/** A missing or failing backend report cannot qualify a dual-backend run. */
export const correctnessExitCode = (reports: unknown): 0 | 1 => {
  if (reports === null || typeof reports !== 'object') {
    return 1;
  }

  const backends = reports as Record<string, unknown>;

  for (const backend of ['webgl2', 'webgpu']) {
    const report = backends[backend];

    if (report === null || typeof report !== 'object' || (report as { allPassed?: unknown }).allPassed !== true) {
      return 1;
    }
  }

  return 0;
};
