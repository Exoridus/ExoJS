/** Disjoint, ordered slices of the already selected catalog; each runner stays serial. */
export const selectSmokeShard = <T>(entries: readonly T[], shard?: string): T[] => {
  if (entries.length === 0) {
    throw new Error('Empty smoke selection. Check the example path and filters.');
  }

  if (shard === undefined) {
    return [...entries];
  }

  const match = /^([1-9]\d*)\/([1-9]\d*)$/.exec(shard);
  const index = Number(match?.[1]);
  const count = Number(match?.[2]);

  if (!match || !Number.isSafeInteger(index) || !Number.isSafeInteger(count) || index > count) {
    throw new Error(`Invalid smoke shard ${JSON.stringify(shard)}; use a one-based index/count.`);
  }

  if (count > entries.length) {
    throw new Error(`Smoke shard ${shard} would produce an empty catalog partition (${entries.length} entries).`);
  }

  return entries.filter((_entry, position) => position % count === index - 1);
};

// Full-resolution radiance can keep the GPU busy after page close. No other preview should
// mount during or immediately after that work. Preserve shard membership and report indices.
export const scheduleSmokeShard = (entries: ReadonlyArray<{ path: string }>): number[][] => {
  const ordinary: number[] = [];
  const isolated: number[] = [];

  entries.forEach((entry, index) => {
    const batch = entry.path === 'lighting/radiance-rooms-next.js' ? isolated : ordinary;
    batch.push(index);
  });

  return [ordinary, isolated].filter(batch => batch.length > 0);
};
