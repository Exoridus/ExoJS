// @vitest-environment node
import type { Profiler } from 'node:inspector';
import { resolve } from 'node:path';

import { buildSync } from 'esbuild';
import { describe, expect, test } from 'vitest';

import { summarizeCpuProfile } from '../../scripts/qualification/spatial/cpu-profile';
import { FrameProfile } from '../../scripts/qualification/spatial/frame-profile';

describe('spatial diagnostic CPU evidence', () => {
  test('removes profile collection from ordinary benchmark bundles', () => {
    const built = buildSync({
      stdin: {
        contents:
          'import { installMeasurement } from "./scripts/qualification/spatial/browser-common.ts"; globalThis.measure = installMeasurement;',
        resolveDir: resolve(import.meta.dirname, '../..'),
        sourcefile: 'ordinary-benchmark.ts',
      },
      bundle: true,
      format: 'esm',
      minify: true,
      metafile: true,
      write: false,
      define: { __EXO_SPATIAL_CPU_PROFILE__: 'false' },
    });
    const profileBytes = Object.values(built.metafile.outputs).flatMap(output =>
      Object.entries(output.inputs)
        .filter(([path]) => path.endsWith('/frame-profile.ts'))
        .map(([, input]) => input.bytesInOutput),
    );
    expect(profileBytes.reduce((sum, bytes) => sum + bytes, 0)).toBe(0);
    expect(built.outputFiles[0].text).not.toContain('cpuProfileFrames');
  });

  test('retains the frame envelope, its earlier observation boundary and overlapping phases separately', () => {
    let now = 100;
    const profile = new FrameProfile(() => now);
    profile.phase('warmup', 90, 95);
    profile.begin(61);
    profile.phase('scene-draw', 102, 110);
    profile.phase('nested-work', 103, 105);
    now = 112;
    profile.observe();
    now = 120;
    profile.end();
    expect(profile.frames).toEqual([
      {
        frame: 61,
        startMs: 100,
        observationMs: 112,
        endMs: 120,
        phases: [
          { name: 'scene-draw', startMs: 102, endMs: 110 },
          { name: 'nested-work', startMs: 103, endMs: 105 },
        ],
      },
    ]);
    profile.begin(62, 130);
    now = 135;
    profile.end();
    expect(profile.frames[1].phases).toEqual([]);
    expect(profile.frames[0].phases).toHaveLength(2);
    expect(() => profile.end()).toThrow('no active');
    profile.begin(63);
    expect(() => profile.begin(64)).toThrow('overlap');
  });

  const node = (id: number, functionName: string, children: number[] = []): Profiler.ProfileNode => ({
    id,
    callFrame: { functionName, scriptId: '1', url: 'fixture.js', lineNumber: 0, columnNumber: 0 },
    children,
  });
  const fixture: Profiler.Profile = {
    startTime: 1_000_000,
    endTime: 1_005_000,
    nodes: [node(1, '(root)', [2, 5]), node(2, 'parent', [3]), node(3, 'child', [4]), node(4, 'child'), node(5, '(garbage collector)')],
    samples: [2, 3, 4, 5],
    timeDeltas: [1000, 2000, 1000, 1000],
  };

  test('clips time-weighted samples to measured windows and counts recursive inclusive functions once', () => {
    const summary = summarizeCpuProfile(fixture, [{ startMs: 1.5, endMs: 3.5 }], 1_000_000);
    expect(summary.sampledMs).toBe(2);
    expect(summary.functions.find(row => row.functionName === 'child')).toMatchObject({ selfMs: 2, inclusiveMs: 2 });
    expect(summary.functions.find(row => row.functionName === 'parent')).toMatchObject({ selfMs: 0, inclusiveMs: 2 });
    expect(summary.functions.some(row => row.functionName === '(garbage collector)')).toBe(false);
    const complete = summarizeCpuProfile(fixture);
    expect(complete.sampledMs).toBe(5);
    expect(complete.functions.find(row => row.functionName === '(garbage collector)')?.selfMs).toBe(1);
  });

  test('preserves raw cumulative clocks and attributes overlapping sample spans only once', () => {
    const regressed: Profiler.Profile = {
      ...fixture,
      samples: [2, 3, 4, 5, 2],
      timeDeltas: [1000, 1000, -2, 1, 2001],
    };
    const summary = summarizeCpuProfile(regressed, [{ startMs: 1.5, endMs: 2.5 }], 1_000_000);
    expect(summary.sampledMs).toBe(1);
    expect(summary.functions.find(row => row.functionName === 'child')).toMatchObject({ selfMs: 0.5, inclusiveMs: 0.5 });
    expect(summary.functions.find(row => row.functionName === 'parent')).toMatchObject({ selfMs: 0.5, inclusiveMs: 1 });
    expect(summary.functions.some(row => row.functionName === '(garbage collector)')).toBe(false);
    expect(summary.clock).toEqual({
      status: 'adjusted',
      backwardDeltas: 1,
      totalBackwardUs: 2,
      maxRetreatUs: 2,
      skippedSamples: 2,
      effectiveIntervalUs: 4000,
      unobservedTailUs: 1000,
    });
    expect(regressed.timeDeltas).toEqual([1000, 1000, -2, 1, 2001]);
    expect(summarizeCpuProfile(regressed).sampledMs).toBe(4);
    const unreliable = summarizeCpuProfile({ ...fixture, timeDeltas: [1000, 1000, -200, 2000] });
    expect(unreliable.clock.status).toBe('unreliable');
    expect(unreliable.clock.maxRetreatUs).toBe(200);
  });

  test('does not silently reinterpret invalid evidence or overlapping window boundaries', () => {
    expect(() => summarizeCpuProfile({ ...fixture, samples: [100] })).toThrow('length');
    expect(() => summarizeCpuProfile({ ...fixture, samples: [100], timeDeltas: [1000] })).toThrow('missing node');
    expect(() => summarizeCpuProfile({ ...fixture, timeDeltas: [-1, 2000, 1000, 1000] })).toThrow('outside');
    expect(() => summarizeCpuProfile({ ...fixture, timeDeltas: [Number.NaN, 2000, 1000, 1000] })).toThrow('sampling interval');
    expect(() => summarizeCpuProfile({ ...fixture, timeDeltas: [Number.POSITIVE_INFINITY, 2000, 1000, 1000] })).toThrow(
      'sampling interval',
    );
    expect(() => summarizeCpuProfile({ ...fixture, timeDeltas: [1000, 2000, 1000, 2000] })).toThrow('outside');
    expect(() => summarizeCpuProfile(fixture, [{ startMs: 0, endMs: 6 }], 1_000_000)).toThrow('outside');
    expect(() =>
      summarizeCpuProfile(
        fixture,
        [
          { startMs: 0, endMs: 2 },
          { startMs: 1, endMs: 3 },
        ],
        1_000_000,
      ),
    ).toThrow('overlap');
    expect(summarizeCpuProfile(fixture, [], 1_000_000)).toMatchObject({ sampledMs: 0, functions: [] });
  });
});
