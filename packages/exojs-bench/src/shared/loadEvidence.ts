import { readFileSync } from 'node:fs';

import { normalizeGpuAdapter } from '../profile/slug';
import type { Provenance } from '../rendering/types';
import type { LoadPolicy } from './acquisition';
import { continuousLoadClock, type LoadSample, MeasurementCoverage } from './loadGuard';

export interface RecordedLoadContext {
  readonly id: string;
  readonly policy: Pick<LoadPolicy, 'stabilityMs' | 'idle'>;
  readonly driver: string;
  readonly startedAt?: string;
  readonly finishedAt?: string;
  readonly rendering?: { readonly provenance: readonly Provenance[] };
}

/** Replays original monitoring in recorded order; total utilization includes the benchmark itself. */
export const validateRecordedLoad = (file: string, context: RecordedLoadContext) => {
  const rows = readFileSync(file, 'utf8')
    .trim()
    .split('\n')
    .map(line => JSON.parse(line) as LoadSample & { phase: string; issue?: unknown });
  const idle = rows.filter(row => row.phase === 'preflight');
  const measured = rows.filter(row => row.phase === 'measurement');
  const starts = rows.filter(row => row.phase === 'started');
  const finishes = rows.filter(row => row.phase === 'finished');
  const start = starts[0];
  const finish = finishes[0];
  const utilization = (value: unknown): boolean => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100;

  const expectedPhase = (index: number): string => {
    if (index < idle.length) {
      return 'preflight';
    }

    if (index === idle.length) {
      return 'started';
    }

    if (index === rows.length - 1) {
      return 'finished';
    }

    return 'measurement';
  };

  if (
    starts.length !== 1 ||
    finishes.length !== 1 ||
    (context.startedAt !== undefined && !Number.isFinite(Date.parse(context.startedAt))) ||
    (context.finishedAt !== undefined && !Number.isFinite(Date.parse(context.finishedAt))) ||
    (context.startedAt !== undefined &&
      context.finishedAt !== undefined &&
      Date.parse(context.startedAt) > Date.parse(context.finishedAt)) ||
    rows.some(
      row =>
        !['preflight', 'started', 'measurement', 'finished'].includes(row.phase) ||
        !Number.isFinite(row.time) ||
        !Number.isFinite(Date.parse(row.at)),
    ) ||
    [...idle, ...measured].some(
      row =>
        !utilization(row.cpu) ||
        !row.gpu ||
        !utilization(row.gpu.percent) ||
        typeof row.gpu.model !== 'string' ||
        !row.gpu.model ||
        typeof row.gpu.driver !== 'string' ||
        !row.gpu.driver,
    )
  ) {
    throw new Error(`Attempt ${context.id} has malformed load samples.`);
  }

  if (
    idle.length < 2 ||
    !start ||
    !finish ||
    measured.length === 0 ||
    finish.issue !== null ||
    rows.some((row, index) => row.phase !== expectedPhase(index)) ||
    rows.slice(1).some((row, index) => !continuousLoadClock(rows[index]!, row)) ||
    idle.at(-1)!.time - idle[0]!.time < context.policy.stabilityMs ||
    (context.startedAt !== undefined && Date.parse(start.at) > Date.parse(context.startedAt)) ||
    (context.finishedAt !== undefined && Date.parse(finish.at) < Date.parse(context.finishedAt)) ||
    idle.some(row => row.cpu === null || row.gpu === null || row.cpu > context.policy.idle.cpu || row.gpu.percent > context.policy.idle.gpu)
  ) {
    throw new Error(`Attempt ${context.id} is missing the required idle and measurement coverage or has interrupted load phases.`);
  }

  const coverage = new MeasurementCoverage(idle[0]!);

  for (const row of [...idle.slice(1), ...measured]) {
    coverage.observe(row);
  }

  if (coverage.issue(finish) !== null) {
    throw new Error(`Attempt ${context.id} has interrupted load monitoring.`);
  }

  const device = idle[0]!.gpu!;

  if (
    [...idle, ...measured].some(row => row.gpu?.model !== device.model || row.gpu?.driver !== device.driver) ||
    context.driver.split(';')[0]?.trim() !== `${device.model}: NVIDIA ${device.driver}`
  ) {
    throw new Error(`Attempt ${context.id} changed its monitored GPU or driver.`);
  }

  for (const stamp of context.rendering?.provenance ?? []) {
    const matches =
      stamp.backend === 'webgl2'
        ? normalizeGpuAdapter(stamp.adapter) === normalizeGpuAdapter(device.model)
        : /(?:^|\b)(?:nvidia|0x10de)(?:\b|$)/i.test(stamp.adapter);

    if (!matches) {
      throw new Error(`Attempt ${context.id} measured a different GPU than its load monitor.`);
    }
  }

  return { startedAt: start.at, finishedAt: finish.at, durationMs: finish.time - start.time, gpu: device.model, driver: device.driver };
};
