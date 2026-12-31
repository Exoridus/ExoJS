/** Internal finite-number checks for authored music data and derived clock positions. */
export const finite = (value: number, label: string): number => {
  if (!Number.isFinite(value)) {
    throw new RangeError(`${label} must be finite.`);
  }

  return value;
};
