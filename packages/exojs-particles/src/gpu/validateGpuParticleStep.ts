/** Validate before consuming queued commands or changing frame state. @internal */
export const validateGpuParticleStep = (dt: number): void => {
  if (!Number.isFinite(dt) || dt < 0 || dt > 60) {
    throw new RangeError('GPU particle step must be finite and between zero and 60 seconds.');
  }
};
