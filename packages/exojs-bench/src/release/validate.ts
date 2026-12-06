import { readFileSync } from 'node:fs';

import { PHYSICS_ARMS } from '../physics/arms';
import { resolvePhysicsMatrix } from '../physics/driver';
import type { PhysicsReportData } from '../physics/report';
import { normalizeGpuAdapter } from '../profile/slug';
import { type Provenance, resolveMatrixCells } from '../rendering/driver';
import type { ReportData } from '../rendering/report';
import { assertReportExecution, type ExecutionStamp } from '../shared/execution';
import { isSoftwareRenderer } from '../shared/provenance';
import type { BaseCellResult } from '../shared/result';
import { resolveDomainPlan } from '../suite/domainPlan';
import { isRunPlanMeta, isSamePlan } from '../suite/plan';

export const readJson = <T>(path: string): T => JSON.parse(readFileSync(path, 'utf8')) as T;

export const validateMatrix = <Spec extends object>(results: ReadonlyArray<{ spec: Spec }>, expected: readonly Spec[]): void => {
  const key = (spec: Spec): string =>
    JSON.stringify(
      Object.entries(spec)
        .filter(([name]) => name !== 'rawSamples')
        .sort(([a], [b]) => a.localeCompare(b)),
    );
  const missing = new Set(expected.map(key));

  for (const { spec } of results) {
    const cell = key(spec);

    if (!missing.delete(cell)) {
      throw new Error(`Matrix contains an unexpected or duplicate cell: ${cell}`);
    }
  }

  if (missing.size > 0) {
    throw new Error(`Matrix omitted ${missing.size} expected cell(s), including ${missing.values().next().value}.`);
  }
};

const identified = (value: string): boolean =>
  typeof value === 'string' && value.trim().length > 0 && !['unknown', 'unreadable', 'not-installed', '0.0.0'].includes(value);

/** Reuse the driver's coverage and correctness decisions; runtime faults are not capability skips. */
const validateCells = <Spec extends { engine: string }>(
  results: ReadonlyArray<BaseCellResult<Spec>>,
  diagnostic: boolean,
  validTiming: (index: number) => boolean,
  knownUnavailable?: (result: BaseCellResult<Spec>) => boolean,
): void => {
  if (!Array.isArray(results) || !results.some(result => result.status === 'ok')) {
    throw new Error('Acquisition recorded no successful cells.');
  }

  const keys = new Set<string>();
  const successful = new Set(results.filter(result => result.status === 'ok').map(result => result.spec.engine));

  for (const [index, result] of results.entries()) {
    const key = JSON.stringify(result.spec);

    if (keys.has(key)) {
      throw new Error(`Duplicate measured cell: ${key}`);
    }

    keys.add(key);

    if (result.status === 'ok' && validTiming(index)) {
      continue;
    }

    if (
      !diagnostic &&
      successful.has(result.spec.engine) &&
      result.note &&
      (result.status === 'exceeded' || (result.status === 'unavailable' && knownUnavailable?.(result)))
    ) {
      continue;
    }

    throw new Error(`Cell failed validation: ${key}: ${result.note ?? result.status}`);
  }
};

const samplesValid = (samples: readonly number[] | undefined, p50: number, p95: number): boolean =>
  Array.isArray(samples) &&
  samples.length > 0 &&
  samples.every(value => typeof value === 'number' && Number.isFinite(value) && value >= 0) &&
  Number.isFinite(p50) &&
  p50 >= 0 &&
  Number.isFinite(p95) &&
  p95 >= p50;

export const validateBrowser = (
  stamp: { browser: string; browserVersion: string; engineVersion: string; timestamp: string },
  version: string,
): void => {
  if (
    stamp.engineVersion !== version ||
    stamp.browser !== 'chromium' ||
    !identified(stamp.browserVersion) ||
    !Number.isFinite(Date.parse(stamp.timestamp))
  ) {
    throw new Error('Run has missing or inconsistent browser, version or timestamp provenance.');
  }
};

export const validateRendering = (report: ReportData, version: string, gpu: string | undefined, smoke: boolean): void => {
  validateCells(report.results, smoke, index => {
    const result = report.results[index]!;

    return samplesValid(result.cpuSamplesMs, result.cpuMsMedian, result.cpuMsP95);
  });
  const backends = smoke ? ['webgl2'] : ['webgl2', 'webgpu'];

  if (!Array.isArray(report.provenance) || report.provenance.length !== backends.length) {
    throw new Error('Required rendering backends were not both exercised.');
  }

  for (const backend of backends) {
    const stamp: Provenance | undefined = report.provenance.find(entry => entry.backend === backend);
    const successful = report.results.filter(cell => cell.status === 'ok' && cell.spec.backend === backend);

    if (
      stamp === undefined ||
      !successful.some(cell => cell.spec.engine === 'exojs') ||
      (!smoke && !successful.some(cell => cell.spec.engine === 'pixi'))
    ) {
      throw new Error(`Required rendering arms did not complete successfully on ${backend}.`);
    }

    validateBrowser(stamp, version);

    if (gpu === undefined) {
      continue;
    }

    const adapter = stamp.adapter;
    const matches =
      backend === 'webgl2' ? normalizeGpuAdapter(adapter) === normalizeGpuAdapter(gpu) : /(?:^|\b)(?:nvidia|0x10de)(?:\b|$)/i.test(adapter);

    if (
      !matches ||
      stamp.software ||
      stamp.adapterUnverified ||
      stamp.adapterMismatch ||
      isSoftwareRenderer(adapter) ||
      !stamp.clock?.crossOriginIsolated
    ) {
      throw new Error(`${backend} did not verify the monitored hardware GPU and isolated clock: ${adapter}`);
    }
  }
};

export const validateReference = (
  report: ReportData | PhysicsReportData,
  domain: 'rendering' | 'physics',
  execution: ExecutionStamp,
  version: string,
  gpu: string | undefined,
  smoke: boolean,
): void => {
  assertReportExecution(execution, report.execution);

  if (
    !isRunPlanMeta(report.plan) ||
    report.plan.domain !== domain ||
    (!smoke && (report.plan.suite !== 'reference' || report.plan.exploratory || report.plan.extreme))
  ) {
    throw new Error(`Missing or unexpected ${domain} reference plan.`);
  }

  if (domain === 'rendering') {
    validateRendering(report as ReportData, version, gpu, smoke);
  } else {
    const physics = report as PhysicsReportData;
    validateBrowser(physics.provenance, version);

    if (!physics.provenance.clock.crossOriginIsolated) {
      throw new Error('Physics ran without an isolated clock.');
    }

    validateCells(
      physics.results,
      smoke,
      index => {
        const result = physics.results[index]!;

        return samplesValid(result.stepSamplesMs, result.stepMsMedian, result.stepMsP95);
      },
      result => result.note?.includes('clock ticks a median needs to resolve') === true,
    );
  }

  if (!smoke) {
    const plan = resolveDomainPlan(new Map([['suite', 'reference']]), domain, false);

    if (!isSamePlan(plan.meta, report.plan)) {
      throw new Error(`${domain} reference plan does not match the checked-out workload.`);
    }

    if (domain === 'rendering') {
      validateMatrix((report as ReportData).results, resolveMatrixCells({ plan, backends: ['webgl2', 'webgpu'] }));
    } else {
      validateMatrix((report as PhysicsReportData).results, resolvePhysicsMatrix(PHYSICS_ARMS, plan));
    }
  }

  if (
    !Array.isArray(report.libraries) ||
    (!smoke && report.libraries.length === 0) ||
    report.libraries.some(library => !identified(library.version))
  ) {
    throw new Error(`Missing or unresolved ${domain} package versions.`);
  }
};
