import { describe, expect, test } from 'vitest';

import { DirtyRangeTracker } from '#rendering/3d/DirtyRangeTracker';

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

  test.each([
    { count: 100000, block: 1, maximum: 256, gap: 16, slots: Array.from({ length: 1000 }, (_, index) => index * 100) },
    { count: 65, block: 1, maximum: 1, gap: 0, slots: [0, 31, 32, 63, 64] },
    { count: 65, block: 1, maximum: 2, gap: 1, slots: [0, 2, 31, 32, 63, 64, 100] },
    { count: 1100, block: 64, maximum: 2, gap: 64, slots: [0, 128, 384, 640, 1024, 1216] },
  ])('drains bounded chunks: count=$count block=$block maximum=$maximum gap=$gap', ({ count, block, maximum, gap, slots }) => {
    const tracker = new DirtyRangeTracker(block, maximum);
    tracker.ensureCapacity(count);

    for (const slot of slots) {
      tracker.markSlot(slot);
    }

    const expected: Range[] = [];

    for (const range of reference(slots, count, block, Infinity)) {
      const previous = expected.at(-1);

      if (previous !== undefined && range.start - previous.start - previous.count <= gap) {
        previous.count = range.start + range.count - previous.start;
      } else {
        expected.push({ ...range });
      }
    }

    const actual: Range[] = [];
    let result: ReturnType<DirtyRangeTracker['consumeNext']> | undefined;
    let batches = 0;

    do {
      const next = tracker.consumeNext(count, gap);

      if (result !== undefined) {
        expect(next).toBe(result);
        expect(next.ranges).toBe(result.ranges);
      }

      result = next;
      expect(next.count).toBeGreaterThan(0);
      expect(next.count).toBeLessThanOrEqual(maximum);
      expect(next.ranges).toHaveLength(maximum);
      actual.push(...next.ranges.slice(0, next.count).map(range => ({ ...range })));
      batches++;
      expect(batches).toBeLessThanOrEqual(expected.length);
    } while (tracker.hasDirty);

    expect(actual).toEqual(expected);
    expect(tracker.consumptionVersion).toBe(batches);
    const empty = tracker.consumeNext(count, gap);
    expect(empty).toBe(result);
    expect(empty.count).toBe(0);
    expect(tracker.consumptionVersion).toBe(batches);
  });

  test('dense spans, clipped final words and edits between consumed chunks preserve their epochs', () => {
    const tracker = new DirtyRangeTracker(1, 2);
    tracker.markRange(7, 100000);
    const dense = tracker.consumeNext(100003, 16);
    expect(dense.ranges.slice(0, dense.count)).toEqual([{ start: 7, count: 99996 }]);
    expect(tracker.hasDirty).toBe(false);
    tracker.markSlot(0);
    tracker.markSlot(31);
    tracker.markSlot(32);
    tracker.markSlot(64);
    const first = tracker.consumeNext(65, 0);
    expect(first.ranges.slice(0, first.count)).toEqual([
      { start: 0, count: 1 },
      { start: 31, count: 2 },
    ]);
    expect(tracker.hasDirty).toBe(true);
    const epoch = tracker.consumptionVersion;
    tracker.markSlot(1);
    expect(tracker.consumptionVersion).toBe(epoch);
    const last = tracker.consumeNext(65, 0);
    expect(last.ranges.slice(0, last.count)).toEqual([
      { start: 1, count: 1 },
      { start: 64, count: 1 },
    ]);
    expect(tracker.hasDirty).toBe(false);
    tracker.markAll(65);
    const full = tracker.consumeNext(65, 0);
    expect(full.ranges.slice(0, full.count)).toEqual([{ start: 0, count: 65 }]);
    expect(tracker.hasDirty).toBe(false);
  });

  test('range storage grows only to consumed demand and reuses each struct', () => {
    const tracker = new DirtyRangeTracker(1, 256);
    const storage = tracker.consumeNext(1000, 32).ranges;
    expect(storage).toHaveLength(1);
    const first = storage[0];
    tracker.markAll(1000);
    const initial = tracker.consumeNext(1000, 32);
    expect(initial.ranges).toBe(storage);
    expect(initial.count).toBe(1);
    expect(storage).toHaveLength(1);
    expect(storage[0]).toBe(first);
    tracker.markSlot(0);
    tracker.markSlot(100);
    tracker.markSlot(200);
    const sparse = tracker.consumeNext(1000, 32);
    expect(sparse.ranges).toBe(storage);
    expect(sparse.count).toBe(3);
    expect(storage).toHaveLength(3);
    const records = [...storage];

    for (let repeat = 0; repeat < 3; repeat++) {
      tracker.markSlot(0);
      tracker.markSlot(100);
      tracker.markSlot(200);
      const next = tracker.consumeNext(1000, 32);
      expect(next.ranges).toBe(storage);
      expect(storage).toHaveLength(3);

      for (let index = 0; index < records.length; index++) {
        expect(storage[index]).toBe(records[index]);
      }
    }
  });
});
