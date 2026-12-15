import type { Signal } from '@codexo/exojs';

/** Notify all independent GPU owners, then propagate the first observer error. */
export const dispatchResourceSignal = (signal: Signal): void => {
  const errors: unknown[] = [];
  signal.dispatchIsolated(error => errors.push(error));

  if (errors.length > 0) {
    throw errors[0];
  }
};
