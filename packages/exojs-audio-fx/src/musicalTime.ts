/** Internal finite-number checks for authored music data and derived clock positions. */
export const finite = (value: number, label: string): number => {
  if (!Number.isFinite(value)) {
    throw new RangeError(`${label} must be finite.`);
  }

  return value;
};

export const positive = (value: number, label: string): number => {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${label} must be finite and positive.`);
  }

  return value;
};

/** Last entry whose sorted numeric field is <= value, or -1 before the first. */
export const lastAtOrBefore = <K extends string>(entries: ReadonlyArray<Record<K, number>>, field: K, value: number): number => {
  let low = 0;
  let high = entries.length;

  while (low < high) {
    const middle = low + Math.floor((high - low) / 2);

    if (entries[middle]![field] <= value) {
      low = middle + 1;
    } else {
      high = middle;
    }
  }

  return low - 1;
};
