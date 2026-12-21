import { validateUnifiedEvidence } from './evidence.ts';
import type { BenchmarkSession } from './model.ts';
import { requiredPlan } from './plan.ts';
import { analyzeUnifiedSession } from './report.ts';

export const RELEASE_BENCHMARK_RESULT = 'packages/exojs-bench/results/release.json';

/** Derive the versioned website's data from a previously verified raw bundle. */
const releaseResult = (session: BenchmarkSession, evidenceSha256: string) => {
  const qualification = validateUnifiedEvidence(session);

  if (qualification.status !== 'qualified' || !/^[a-f0-9]{64}$/.test(evidenceSha256)) {
    throw new Error(`Invalid release evidence: ${qualification.blockers.join('; ')}`);
  }

  const plan = requiredPlan(session.plan.settings);
  const required = new Set(plan.cells.map(cell => cell.workloadHash));
  const analysis = analyzeUnifiedSession(session);
  const cells = analysis.cells
    .filter(({ cell }) => required.has(cell.workloadHash))
    .map(({ cell, runMedians, medianCpuMs, medianP95Ms, medianP99Ms, reasons }) => ({
      domain: cell.domain,
      scenario: cell.scenario,
      load: cell.load,
      unit: cell.unit,
      engine: cell.engine,
      config: cell.config,
      backend: cell.backend,
      instrumentation: cell.instrumentation,
      cycle: cell.domain === 'rendering' ? (cell.spec.measurement?.cycle ?? 0) + 1 : null,
      runs: runMedians.length,
      medianCpuMs,
      medianP95Ms,
      medianP99Ms,
      reasons,
    }));
  const observations = analysis.observations.filter(({ cell }) => required.has(cell.workloadHash));

  return {
    schemaVersion: 1 as const,
    engineVersion: session.engineVersion,
    measuredAt: session.updatedAt,
    evidenceSha256,
    execution: session.execution,
    host: session.host,
    cells,
    unsupported: plan.unsupported,
    browsers: [...new Set(observations.flatMap(observation => observation.browserIdentity ?? []))],
    libraries: [...new Set(observations.flatMap(observation => observation.libraryIdentity))].sort(),
  };
};

export type ReleaseBenchmarkResult = ReturnType<typeof releaseResult>;

export const renderReleaseBenchmark = (session: BenchmarkSession, evidenceSha256: string): string =>
  `${JSON.stringify(releaseResult(session, evidenceSha256), null, 2)}\n`;

export const readReleaseBenchmark = (value: unknown): ReleaseBenchmarkResult => {
  const result = value as Partial<ReleaseBenchmarkResult> | null;
  const sha256 = /^[\da-f]{64}$/;

  if (
    result?.schemaVersion !== 1 ||
    !/^\d+\.\d+\.\d+$/.test(result.engineVersion ?? '') ||
    !Number.isFinite(Date.parse(result.measuredAt ?? '')) ||
    !sha256.test(result.evidenceSha256 ?? '') ||
    !/^[\da-f]{7,40}$/.test(result.execution?.runtime.revision ?? '') ||
    !/^[\da-f]{40}$/.test(result.execution?.source.commit ?? '') ||
    !sha256.test(result.execution?.runtime.fingerprintSha256 ?? '') ||
    !sha256.test(result.execution?.runtime.workloadSha256 ?? '') ||
    result.execution?.runtime.kind !== 'production-esm' ||
    result.execution?.source.dirty !== false ||
    !result.host?.cpu ||
    !result.host.os ||
    !result.host.driver ||
    !Array.isArray(result.cells) ||
    result.cells.length === 0 ||
    !Array.isArray(result.unsupported) ||
    !Array.isArray(result.browsers) ||
    !Array.isArray(result.libraries) ||
    result.cells.some(
      cell =>
        !cell ||
        !cell.scenario ||
        !cell.engine ||
        !cell.backend ||
        !Number.isSafeInteger(cell.runs) ||
        cell.runs < 0 ||
        !Array.isArray(cell.reasons) ||
        [cell.medianCpuMs, cell.medianP95Ms, cell.medianP99Ms].some(ms => ms !== null && (!Number.isFinite(ms) || ms < 0)),
    )
  ) {
    throw new Error('Invalid versioned release benchmark result.');
  }

  return result as ReleaseBenchmarkResult;
};
