// #region guide:worker-helper
export const GENERATOR_TAG = 'generator';

export interface GeneratorReply {
  tag: typeof GENERATOR_TAG;
  value: number;
}

export const fibonacci = (n: number): number => {
  let previous = 0;
  let current = 1;

  for (let step = 0; step < n; step++) {
    [previous, current] = [current, previous + current];
  }

  return previous;
};
// #endregion guide:worker-helper
