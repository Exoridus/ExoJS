import assert from 'node:assert/strict';
import type { Profiler } from 'node:inspector';

export interface CpuProfileWindow {
  readonly startMs: number;
  readonly endMs: number;
}

export interface CpuProfileFunction {
  readonly functionName: string;
  readonly url: string;
  readonly lineNumber: number;
  readonly columnNumber: number;
  selfMs: number;
  inclusiveMs: number;
}

export interface CpuProfileClock {
  readonly status: 'unmodified' | 'adjusted' | 'unreliable';
  readonly backwardDeltas: number;
  readonly totalBackwardUs: number;
  readonly maxRetreatUs: number;
  readonly skippedSamples: number;
  readonly effectiveIntervalUs: number;
  readonly unobservedTailUs: number;
}

/** Time-weight sampled stacks. Inclusive rows overlap; samples are not exact function timers. */
export const summarizeCpuProfile = (
  profile: Profiler.Profile,
  windows?: readonly CpuProfileWindow[],
  navigationStartUs = 0,
): { sampledMs: number; functions: CpuProfileFunction[]; clock: CpuProfileClock } => {
  const samples = profile.samples ?? [];
  const deltas = profile.timeDeltas ?? [];
  assert(Array.isArray(samples) && Array.isArray(deltas), 'Invalid CPU sample arrays.');
  assert(samples.length === deltas.length, 'CPU profile samples and time deltas differ in length.');
  assert(
    Number.isFinite(profile.startTime) && Number.isFinite(profile.endTime) && profile.endTime >= profile.startTime,
    'Invalid CPU profile clock.',
  );
  const nodes = new Map(profile.nodes.map(node => [node.id, node]));
  const parents = new Map<number, number>();
  const keys = new Map<number, string>();
  const functions = new Map<string, CpuProfileFunction>();

  for (const node of profile.nodes) {
    for (const child of node.children ?? []) {
      assert(!parents.has(child), 'CPU profile node has multiple parents.');
      parents.set(child, node.id);
    }

    const { functionName, url, lineNumber, columnNumber } = node.callFrame;
    const key = JSON.stringify([functionName, url, lineNumber, columnNumber]);
    keys.set(node.id, key);

    if (!functions.has(key)) {
      functions.set(key, { functionName, url, lineNumber, columnNumber, selfMs: 0, inclusiveMs: 0 });
    }
  }

  const intervals = windows?.map(window => ({
    start: navigationStartUs + window.startMs * 1000,
    end: navigationStartUs + window.endMs * 1000,
  }));

  if (intervals !== undefined) {
    for (let index = 0; index < intervals.length; index++) {
      const interval: { start: number; end: number } = intervals[index];
      assert(
        Number.isFinite(interval.start) && Number.isFinite(interval.end) && interval.end >= interval.start,
        'Invalid CPU profile window.',
      );
      assert(index === 0 || interval.start >= intervals[index - 1].end, 'CPU profile windows overlap or are unordered.');
      assert(interval.start >= profile.startTime && interval.end <= profile.endTime, 'CPU profile window is outside the sampled clock.');
    }
  }

  let time = profile.startTime;
  let highWater = time;
  let backwardDeltas = 0;
  let totalBackwardUs = 0;
  let maxRetreatUs = 0;
  let skippedSamples = 0;
  let windowIndex = 0;
  let sampledMs = 0;

  for (let index = 0; index < samples.length; index++) {
    const delta = deltas[index];
    assert(Number.isFinite(delta), 'Invalid CPU sampling interval.');
    const start = highWater;
    time += delta;
    assert(time >= profile.startTime && time <= profile.endTime, 'CPU sample timestamp is outside the captured clock.');

    if (delta < 0) {
      backwardDeltas++;
      totalBackwardUs -= delta;
    }

    maxRetreatUs = Math.max(maxRetreatUs, highWater - time);
    highWater = Math.max(highWater, time);
    let duration = highWater - start;

    if (duration === 0) {
      skippedSamples++;
    }

    if (intervals !== undefined) {
      duration = 0;

      while (windowIndex < intervals.length && intervals[windowIndex].end <= start) {
        windowIndex++;
      }

      for (let cursor = windowIndex; cursor < intervals.length && intervals[cursor].start < highWater; cursor++) {
        duration += Math.max(0, Math.min(highWater, intervals[cursor].end) - Math.max(start, intervals[cursor].start));
      }
    }

    const sample = samples[index];
    assert(nodes.has(sample), 'CPU profile sample references a missing node.');

    if (duration === 0) {
      continue;
    }

    const ms = duration / 1000;
    sampledMs += ms;
    functions.get(keys.get(sample)!)!.selfMs += ms;
    let id: number | undefined = sample;
    const visited = new Set<number>();
    const inclusive = new Set<string>();

    while (id !== undefined) {
      assert(!visited.has(id), 'CPU profile stack contains a cycle.');
      visited.add(id);
      const key = keys.get(id);
      assert(key !== undefined, 'CPU profile stack references a missing node.');

      if (!inclusive.has(key)) {
        functions.get(key)!.inclusiveMs += ms;
        inclusive.add(key);
      }

      id = parents.get(id);
    }
  }

  const effectiveIntervalUs = highWater - profile.startTime;
  // These diagnostic limits flag larger clock corruption; they do not establish sampling accuracy.
  const unreliable = maxRetreatUs > 10 || totalBackwardUs > effectiveIntervalUs * 0.001;

  return {
    sampledMs,
    functions: [...functions.values()].filter(row => row.inclusiveMs > 0).sort((a, b) => b.selfMs - a.selfMs),
    clock: {
      status: unreliable ? 'unreliable' : backwardDeltas > 0 ? 'adjusted' : 'unmodified',
      backwardDeltas,
      totalBackwardUs,
      maxRetreatUs,
      skippedSamples,
      effectiveIntervalUs,
      unobservedTailUs: profile.endTime - highWater,
    },
  };
};
