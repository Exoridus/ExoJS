import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, test } from 'vitest';

import { compareCells, type ComparisonCell, summarizeComparisons } from '../../scripts/qualification/spatial/comparisons';
import { assertNoUncapturedGpuErrors } from '../../scripts/qualification/spatial/contracts';
import { comparePixels, decodeScreenshot } from '../../scripts/qualification/spatial/pixel-evidence';

// A two-column, five-row RGB fixture, independently encoded with Python zlib.
// Rows use PNG filters None, Sub, Up, Average and Paeth in that order.
const filterFixture = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAAFCAIAAADg0arLAAAAIklEQVR4nGPgEpHTMLJhBJJycnJMXGDALCmnLCIiwgLhAQA2MwKfVWo+YAAAAABJRU5ErkJggg==',
  'base64',
);

describe('spatial qualification evidence', () => {
  test('decodes all five PNG scanline filters against independently authored RGB rows', () => {
    const decoded = decodeScreenshot(filterFixture);
    expect(decoded.width).toBe(2);
    expect(decoded.height).toBe(5);
    expect([...decoded.rgb]).toEqual([
      10, 20, 30, 40, 50, 60, 20, 30, 40, 50, 60, 70, 30, 40, 50, 60, 70, 80, 40, 50, 60, 70, 80, 90, 50, 60, 70, 80, 90, 100,
    ]);
  });

  test('refuses truncated, malformed or unsupported evidence rather than reporting parity', () => {
    expect(() => decodeScreenshot(filterFixture.subarray(0, 40))).toThrow();
    expect(() => decodeScreenshot(Buffer.from('not a PNG'))).toThrow();
    const interlaced = Buffer.from(filterFixture);
    interlaced[28] = 1;
    expect(() => decodeScreenshot(interlaced)).toThrow('Screenshot must');
  });

  test('keeps exact pixel equality separate from color and coverage error', () => {
    const a = { width: 2, height: 1, rgb: new Uint8Array([0, 10, 20, 30, 40, 50]) };
    expect(comparePixels(a, a)).toMatchObject({ differentPixels: 0, rgbRootMeanSquareError: 0 });
    const b = { width: 2, height: 1, rgb: new Uint8Array([0, 10, 22, 33, 44, 50]) };
    const difference = comparePixels(a, b);
    expect(difference.differentPixels).toBe(2);
    expect(difference.differentPixelsOverTwo).toBe(1);
    expect(difference.fractionOverTwo).toBe(0.5);
    expect(difference.maxChannelDifference).toBe(4);
    expect(difference.rgbRootMeanSquareError).toBeCloseTo(Math.sqrt(29 / 6), 12);
    expect(() => comparePixels(a, { width: 1, height: 2, rgb: a.rgb })).toThrow('dimensions');
  });

  test('preserves unfavorable repeated comparisons and explicit pixel failures', () => {
    const image = comparePixels(
      { width: 1, height: 1, rgb: new Uint8Array([1, 2, 3]) },
      { width: 1, height: 1, rgb: new Uint8Array([1, 2, 3]) },
    );
    const base = {
      baselineArm: 'baseline',
      candidateArm: 'candidate',
      backend: 'webgl2',
      scenario: '2d-static',
      count: 1000,
      pixelComparison: image,
      pixelPass: true,
      nativeMemoryDeltaBytes: 0,
      drawCallDelta: 0,
    };
    const summaries = summarizeComparisons([
      { ...base, repeat: 1, cpuFrameRatio: 1.5, submissionRatio: 1.4 },
      { ...base, repeat: 2, cpuFrameRatio: 0.9, submissionRatio: 0.8, pixelPass: false },
      { ...base, repeat: 3, cpuFrameRatio: 1.2, submissionRatio: 1.1 },
    ]);
    expect(summaries).toHaveLength(1);
    expect(summaries[0]).toMatchObject({
      repeats: 3,
      pixelsPassed: false,
      cpuFrameRatio: { min: 0.9, median: 1.2, max: 1.5 },
      submissionRatio: { median: 1.1 },
    });
  });

  test('compares full CPU frames across engines but only compares matching native draw scopes', () => {
    const directory = mkdtempSync(join(tmpdir(), 'exo-spatial-comparison-'));
    const numeric = (value: number) => ({ count: 1, min: value, mean: value, median: value, p95: value, p99: value, max: value });
    const cell = (arm: string, scenario: string, cpu: number, draw: number): ComparisonCell => ({
      arm,
      backend: 'webgl2',
      scenario,
      count: 1000,
      repeat: 0,
      status: 'passed',
      screenshot: 'frame.png',
      summary: { cpuFrameMs: numeric(cpu), sceneDrawSubmissionMs: numeric(draw) },
    });

    try {
      writeFileSync(join(directory, 'frame.png'), filterFixture);
      const compared = compareCells(
        [
          cell('baseline', '2d-static', 1, 1),
          cell('candidate', '2d-static', 2, 0.5),
          cell('three-idiomatic', 'static', 4, 3),
          cell('three-ranges', 'static', 1, 1),
          cell('candidate', 'static', 2, 0.5),
        ],
        directory,
      );
      const byArm = new Map(compared.map(row => [row.baselineArm, row]));
      expect(byArm.get('baseline')).toMatchObject({ cpuFrameRatio: 2, submissionRatio: 0.5, pixelPass: true });
      expect(byArm.get('three-idiomatic')).toMatchObject({ cpuFrameRatio: 0.5, submissionRatio: null, pixelPass: true });
      expect(byArm.get('three-ranges')).toMatchObject({ cpuFrameRatio: 2, submissionRatio: null, pixelPass: true });
      expect(summarizeComparisons(compared).find(row => row['key'] === 'three-ranges:webgl2:static:1000')).toMatchObject({
        submissionRatio: null,
      });
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  test('rejects uncaptured GPU errors and malformed collections while preserving raw evidence', () => {
    expect(() => assertNoUncapturedGpuErrors({})).not.toThrow();
    expect(() => assertNoUncapturedGpuErrors({ uncapturedGpuErrors: [] })).not.toThrow();

    for (const errors of [undefined, null, {}, 42, 'validation error', ['invalid bind group']]) {
      const metadata = { uncapturedGpuErrors: errors };
      expect(() => assertNoUncapturedGpuErrors(metadata)).toThrow('GPU validation');
      expect(metadata.uncapturedGpuErrors).toBe(errors);
    }
  });
});
