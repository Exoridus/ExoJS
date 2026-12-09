/** Linear-light multipliers shared by descendants without their own modulation. @internal */
export interface VisualModulation {
  red: number;
  green: number;
  blue: number;
  alpha: number;
  revision: number;
}

let revision = 0;

/** @internal */
export const nextModulationRevision = (): number => ++revision;

/** Reject invalid authored opacity before changing any node state. @internal */
export const validateOpacity = (value: number, property: string): void => {
  if (!Number.isFinite(value) || value < 0 || value > 1) {
    throw new RangeError(`${property} must be a finite number between 0 and 1.`);
  }
};
