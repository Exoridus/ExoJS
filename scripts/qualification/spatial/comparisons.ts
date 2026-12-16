/** Pair only deterministic, equal-workload cells. Preserve both regressions and run-to-run spread. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { NumericSummary } from '../vfx-performance-report.ts';
import { summarizeVfxSamples } from '../vfx-performance-report.ts';
import { comparePixels, decodeScreenshot, type PixelComparison } from './pixel-evidence.ts';

export interface ComparisonCell {
  readonly arm: string;
  readonly backend: string;
  readonly scenario: string;
  readonly count: number;
  readonly repeat: number;
  readonly status: string;
  readonly screenshot: string | null;
  readonly summary: Record<string, NumericSummary | null> | null;
}
export interface ComparisonEvidence {
  readonly baselineArm: string;
  readonly candidateArm: string;
  readonly backend: string;
  readonly scenario: string;
  readonly count: number;
  readonly repeat: number;
  readonly pixelComparison: PixelComparison;
  readonly pixelPass: boolean;
  readonly cpuFrameRatio: number | null;
  /** Only native baseline pairs share the same Scene.draw interval. */
  readonly submissionRatio: number | null;
  readonly nativeMemoryDeltaBytes: number | null;
  readonly drawCallDelta: number | null;
}
const ratio = (a: NumericSummary | null | undefined, b: NumericSummary | null | undefined): number | null =>
  a === null || a === undefined || b === null || b === undefined || a.median === 0 ? null : b.median / a.median;
const delta = (a: NumericSummary | null | undefined, b: NumericSummary | null | undefined): number | null =>
  a === null || a === undefined || b === null || b === undefined ? null : b.median - a.median;

export const compareCells = (cells: readonly ComparisonCell[], directory: string): ComparisonEvidence[] => {
  const comparisons: ComparisonEvidence[] = [];

  for (const candidate of cells.filter(cell => cell.arm === 'candidate' && cell.status === 'passed')) {
    const references = cells.filter(
      cell =>
        cell.arm !== 'candidate' &&
        cell.status === 'passed' &&
        cell.backend === candidate.backend &&
        cell.scenario === candidate.scenario &&
        cell.count === candidate.count &&
        cell.repeat === candidate.repeat,
    );

    for (const reference of references) {
      assert(reference.screenshot !== null && candidate.screenshot !== null, 'Comparison is missing an actual screenshot.');
      const pixelComparison = comparePixels(
        decodeScreenshot(readFileSync(join(directory, reference.screenshot))),
        decodeScreenshot(readFileSync(join(directory, candidate.screenshot))),
      );
      const nativeReference = reference.arm === 'baseline' || reference.arm === 'previous';
      // 2D output is exactly preserved. Independent engines allow narrow raster-edge rounding.
      const pixelPass = nativeReference
        ? pixelComparison.differentPixels === 0
        : pixelComparison.rgbRootMeanSquareError <= 1 && pixelComparison.fractionOverTwo <= 0.001;
      comparisons.push({
        baselineArm: reference.arm,
        candidateArm: candidate.arm,
        backend: candidate.backend,
        scenario: candidate.scenario,
        count: candidate.count,
        repeat: candidate.repeat,
        pixelComparison,
        pixelPass,
        cpuFrameRatio: ratio(reference.summary?.['cpuFrameMs'], candidate.summary?.['cpuFrameMs']),
        // Native Scene.draw ends before Application UI/output; the Three loop includes them.
        submissionRatio: nativeReference
          ? ratio(reference.summary?.['sceneDrawSubmissionMs'], candidate.summary?.['sceneDrawSubmissionMs'])
          : null,
        nativeMemoryDeltaBytes: delta(reference.summary?.['nativeGpuMemoryBytes'], candidate.summary?.['nativeGpuMemoryBytes']),
        drawCallDelta: delta(reference.summary?.['drawCalls'], candidate.summary?.['drawCalls']),
      });
    }
  }

  return comparisons;
};

export const summarizeComparisons = (comparisons: readonly ComparisonEvidence[]): Array<Record<string, unknown>> => {
  const groups = new Map<string, ComparisonEvidence[]>();

  for (const row of comparisons) {
    const key = `${row.baselineArm}:${row.backend}:${row.scenario}:${row.count}`;
    const rows = groups.get(key);

    if (rows === undefined) {
      groups.set(key, [row]);
    } else {
      rows.push(row);
    }
  }

  return [...groups].map(([key, rows]) => ({
    key,
    repeats: rows.length,
    pixelsPassed: rows.every(row => row.pixelPass),
    cpuFrameRatio: summarizeVfxSamples(rows.map(row => row.cpuFrameRatio)),
    submissionRatio: summarizeVfxSamples(rows.map(row => row.submissionRatio)),
    nativeMemoryDeltaBytes: summarizeVfxSamples(rows.map(row => row.nativeMemoryDeltaBytes)),
    drawCallDelta: summarizeVfxSamples(rows.map(row => row.drawCallDelta)),
  }));
};
