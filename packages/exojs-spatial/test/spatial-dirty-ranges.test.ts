import { describe, expect, test } from 'vitest';

import { DirtyRangeTracker } from '#DirtyRangeTracker';

interface Range {
  start: number;
  count: number;
}

const reference = (slots: readonly number[], count: number, blockSize: number, maximum: number): Range[] => {
  const blocks = [...new Set(slots.map(slot => Math.floor(slot / blockSize)))]
    .filter(block => block * blockSize < count)
    .sort((a, b) => a - b);
  const ranges: Range[] = [];

  for (const block of blocks) {
    const start = block * blockSize;
    const end = Math.min(start + blockSize, count);
    const previous = ranges.at(-1);

    if (previous !== undefined && previous.start + previous.count === start) {
      previous.count = end - previous.start;
    } else {
      ranges.push({ start, count: end - start });
    }
  }

  if (ranges.length > maximum) {
    const start = ranges[0]!.start;
    const last = ranges.at(-1)!;

    return [{ start, count: last.start + last.count - start }];
  }

  return ranges;
};

describe('allocation-bounded native dirty ranges', () => {
  test.each([
    { count: 0, block: 1, maximum: 256, slots: [] },
    { count: 1, block: 1, maximum: 256, slots: [0] },
    { count: 65, block: 1, maximum: 4, slots: [31, 32, 63, 64] },
    { count: 1_000_000, block: 1, maximum: 256, slots: [0, 999_999] },
    { count: 1_000_000, block: 1, maximum: 4, slots: [32, 33, 63, 64, 95, 96, 999_999] },
    { count: 257, block: 64, maximum: 256, slots: [0, 127, 256] },
    { count: 1_000_000, block: 1, maximum: 4, slots: [0, 32, 64, 96, 128] },
    { count: 65, block: 1, maximum: 256, slots: [100] },
  ])('matches an independent sorted-set reference across empty bitmap words: %j', ({ count, block, maximum, slots }) => {
    const tracker = new DirtyRangeTracker(block, maximum);
    tracker.ensureCapacity(count);

    for (const slot of slots) {
      tracker.markSlot(slot);
    }

    const result = tracker.consume(count);
    expect(result.ranges.slice(0, result.count)).toEqual(reference(slots, count, block, maximum));
    const epoch = tracker.consumptionVersion;
    expect(epoch).toBe(slots.length === 0 ? 0 : 1);
    const empty = tracker.consume(count);
    expect(empty).toBe(result);
    expect(empty.count).toBe(0);
    expect(tracker.consumptionVersion).toBe(epoch);
  });

  test('range marking across word boundaries retains disjoint runs and clears reusable words', () => {
    const tracker = new DirtyRangeTracker(1, 256);
    tracker.ensureCapacity(2048);
    tracker.markRange(31, 3);
    tracker.markRange(1024, 67);
    const first = tracker.consume(2048);
    expect(first.ranges.slice(0, first.count)).toEqual([
      { start: 31, count: 3 },
      { start: 1024, count: 67 },
    ]);
    tracker.markSlot(33);
    const second = tracker.consume(2048);
    expect(second.ranges.slice(0, second.count)).toEqual([{ start: 33, count: 1 }]);
    expect(tracker.consumptionVersion).toBe(2);
  });
});
