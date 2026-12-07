/** Codec table and scratch accesses fail closed if an invariant is violated. */
export const checkedValue = <T>(value: T | undefined): T => {
  if (value === undefined) {
    throw new Error('ETC1S indexed data is outside its validated range.');
  }

  return value;
};
