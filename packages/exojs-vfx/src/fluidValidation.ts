/** Reject non-finite values before they can poison persistent GPU history. @internal */
export const validateFluidNumber = (value: number, name: string, minimum = -1e6, maximum = 1e6): number => {
  if (!Number.isFinite(value) || value < minimum || value > maximum) {
    throw new RangeError(`FluidField ${name} must be finite and in [${minimum}, ${maximum}].`);
  }

  return value;
};

/** Simulation dimensions are bounded independently of presentation resolution. @internal */
export const validateFluidResolution = (value: number): number => {
  validateFluidNumber(value, 'resolution', 16, 512);

  if (!Number.isInteger(value)) {
    throw new RangeError('FluidField resolution must be an integer.');
  }

  return value;
};
