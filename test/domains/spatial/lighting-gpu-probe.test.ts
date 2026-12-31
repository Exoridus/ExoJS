import { WebGl2Backend } from '@codexo/exojs/rendering/sdk';
import { describe, expect, test, vi } from 'vitest';

import { LightingGpuProbe } from '../../../scripts/qualification/lighting/gpuProbe';

const nativeTimer = (nanoseconds = 1250000) => {
  let disjoint = false;
  let ready = false;
  let interruptOnReady = false;
  const queries: object[] = [];
  const deleted: object[] = [];
  const context = {
    QUERY_RESULT_AVAILABLE: 1,
    QUERY_RESULT: 2,
    getExtension: () => ({ TIME_ELAPSED_EXT: 3, GPU_DISJOINT_EXT: 4 }),
    createQuery: () => {
      const query = {};
      queries.push(query);

      return query;
    },
    beginQuery: vi.fn(),
    endQuery: vi.fn(),
    flush: vi.fn(),
    getParameter: () => {
      const value = disjoint;
      disjoint = false;

      return value;
    },
    getQueryParameter: (_query: object, parameter: number) => {
      if (parameter !== 1) {
        return nanoseconds;
      }

      if (interruptOnReady) {
        disjoint = true;
        interruptOnReady = false;
      }

      return ready;
    },
    deleteQuery: (query: object) => deleted.push(query),
  };
  const coordinator = { withChildPass: (_descriptor: unknown, body: () => void) => body() };
  const backend = Object.create(WebGl2Backend.prototype) as WebGl2Backend;
  Object.defineProperties(backend, {
    context: { value: context },
    passCoordinator: { value: coordinator },
    setGpuTimingEnabled: { value: vi.fn() },
  });

  return {
    backend,
    queries,
    deleted,
    ready: () => {
      ready = true;
    },
    interrupt: () => {
      disjoint = true;
    },
    interruptWhenReady: () => {
      ready = true;
      interruptOnReady = true;
    },
  };
};

describe('lighting qualification timestamp integrity', () => {
  test('publishes each completed query once with its own frame identity', async () => {
    const timer = nativeTimer();
    const probe = new LightingGpuProbe(timer.backend, () => 'scene');
    probe.begin(1);
    probe.end();
    expect(probe.samples).toHaveLength(0);
    timer.ready();
    probe.begin(2);
    probe.end();
    await probe.finish();
    expect(probe.samples.map(sample => [sample.frame, sample.queueSpanMs])).toEqual([
      [1, 1.25],
      [2, 1.25],
    ]);
    expect(probe.errors).toEqual([]);
    expect(timer.deleted).toEqual(timer.queries);
    probe.destroy();
  });

  test('one disjoint interval invalidates every pending query instead of only its first result', async () => {
    const timer = nativeTimer();
    const probe = new LightingGpuProbe(timer.backend, () => 'scene');
    probe.begin(1);
    probe.end();
    probe.begin(2);
    probe.end();
    timer.ready();
    timer.interrupt();
    probe.begin(3);
    probe.end();
    await probe.finish();
    expect(probe.samples.map(sample => sample.frame)).toEqual([3]);
    expect(probe.missedFrames).toBe(2);
    expect(probe.errors).toEqual(['GPU clock was disjoint; all pending timestamps were discarded.']);
    expect(timer.deleted).toEqual(timer.queries);
    probe.destroy();
  });

  test.each([-1, Number.NaN, Number.POSITIVE_INFINITY])('rejects invalid timer duration %s instead of qualifying it', async value => {
    const timer = nativeTimer(value);
    const probe = new LightingGpuProbe(timer.backend, () => 'scene');
    probe.begin(1);
    probe.end();
    timer.ready();
    await probe.finish();
    expect(probe.samples).toEqual([]);
    expect(probe.errors).toHaveLength(1);
    expect(probe.errors[0]).toContain('Invalid GPU timer duration at frame 1:');
    expect(timer.deleted).toEqual(timer.queries);
    probe.destroy();
  });

  test('checks the disjoint interval after the final query becomes available', async () => {
    const timer = nativeTimer();
    const probe = new LightingGpuProbe(timer.backend, () => 'scene');
    probe.begin(1);
    probe.end();
    timer.interruptWhenReady();
    await probe.finish();
    expect(probe.samples).toEqual([]);
    expect(probe.errors).toEqual(['GPU clock was disjoint; all pending timestamps were discarded.']);
    expect(timer.deleted).toEqual(timer.queries);
    probe.destroy();
  });
});
