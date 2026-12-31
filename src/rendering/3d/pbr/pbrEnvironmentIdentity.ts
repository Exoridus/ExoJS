import type { PbrEnvironment } from './PbrEnvironment';

const environments = new WeakSet();

/** Internal nominal identity keeps validation independent from environment construction and convolution. */
export const registerPbrEnvironment = (environment: PbrEnvironment): void => {
  environments.add(environment);
};

export const isPbrEnvironment = (value: unknown): value is PbrEnvironment =>
  typeof value === 'object' && value !== null && environments.has(value);
