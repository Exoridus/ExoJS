import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import type { PhysicsCellResult } from '../physics/PhysicsAdapter';
import { normalizeGpuAdapter } from '../profile/slug';
import type { CellResult } from '../rendering/EngineAdapter';
import type { GpuTimingDiagnostics } from '../rendering/gpuTiming';
import type { ApiCounters, HeapSample } from '../rendering/telemetry';
import { compareRunMedians, type RunComparison, type SampleSummary, summarizeSamples } from '../shared/metrics';
import { isSoftwareRenderer } from '../shared/provenance';
import { csvField, markdownCell } from '../shared/report';
import { timerCheckOfRun } from '../shared/timerCheck';
import { median } from '../shared/timing';
import { validateUnifiedEvidence } from './evidence';
import type { AcquisitionAttempt, BenchmarkSession, PlannedCell } from './model';

/** A view of one recorded observation. The session remains the source of all raw evidence. */
export interface BenchmarkObservation {
  readonly cell: PlannedCell;
  readonly attemptId: string | null;
  readonly attemptStatus: AcquisitionAttempt['status'] | 'missing';
  readonly status: CellResult['status'] | 'missing';
  readonly reasons: readonly string[];
  readonly comparable: boolean;
  readonly summaryEligible: boolean;
  readonly cpu: SampleSummary | null;
  readonly update: SampleSummary | null;
  readonly submission: SampleSummary | null;
  readonly gpu: SampleSummary | null;
  readonly gpuTiming: GpuTimingDiagnostics | null;
  readonly cadence: SampleSummary | null;
  readonly queue: SampleSummary | null;
  readonly frameSource: string;
  readonly api: Readonly<ApiCounters> | null;
  readonly heap: readonly HeapSample[];
  readonly structural: object | null;
  readonly structuralBasis: string;
  readonly browserIdentity: string | null;
  readonly hardwareIdentity: string | null;
  readonly libraryIdentity: string;
  readonly samplingIdentity: string;
  readonly stepsPerSample: number | null;
  readonly equivalenceIdentity: string | null;
  readonly provenance: {
    readonly execution: AcquisitionAttempt['execution'];
    readonly host: AcquisitionAttempt['host'];
    readonly startedAt: string;
    readonly finishedAt: string;
    readonly evidence: AcquisitionAttempt['evidence'];
    readonly browser: object | null;
    readonly libraries: readonly object[];
    readonly renderer: CellResult['renderer'] | null;
    readonly clock: object | null;
  } | null;
}

/** Repetitions remain the statistical unit; frames and lifecycle cycles are never extra runs. */
export interface BenchmarkCellSummary {
  readonly key: string;
  readonly cell: PlannedCell;
  readonly observations: readonly BenchmarkObservation[];
  /** Exactly one completed observation per repetition; failures remain in observations. */
  readonly selectedObservations: readonly BenchmarkObservation[];
  readonly runMedians: ReadonlyArray<{ readonly repetition: number; readonly cpuMs: number }>;
  readonly medianCpuMs: number | null;
  readonly medianP95Ms: number | null;
  readonly medianP99Ms: number | null;
  readonly reasons: readonly string[];
}

export interface BenchmarkComparison {
  readonly kind: 'engine' | 'backend';
  readonly reference: string;
  readonly candidate: string;
  readonly reasons: readonly string[];
  readonly statistics: RunComparison | null;
}

export interface BenchmarkAnalysis {
  readonly cells: readonly BenchmarkCellSummary[];
  readonly observations: readonly BenchmarkObservation[];
  readonly comparisons: readonly BenchmarkComparison[];
  readonly attempts: number;
  readonly recordedCells: number;
  readonly missingCells: number;
}

const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, item: unknown) =>
    item !== null && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b)))
      : item,
  );
const unique = (values: readonly string[]): string[] => [...new Set(values)];
const renderingResult = (result: CellResult | PhysicsCellResult): result is CellResult => 'nodeCount' in result.spec;
const cellKey = (cell: PlannedCell): string => canonical([cell.domain, cell.spec]);
const finished = (attempt: AcquisitionAttempt): boolean => attempt.status === 'accepted' || attempt.status === 'unverified';

const summarize = (samples: readonly number[] | null | undefined, reasons: string[], metric: string): SampleSummary | null => {
  try {
    return summarizeSamples(samples ?? []);
  } catch {
    reasons.push(`${metric} contains invalid samples.`);

    return null;
  }
};

const observation = (
  session: BenchmarkSession,
  cell: PlannedCell,
  attempt?: AcquisitionAttempt,
  result?: CellResult | PhysicsCellResult,
): BenchmarkObservation => {
  const reasons: string[] = [];
  let summaryEligible = true;

  const invalidate = (reason: string): void => {
    reasons.push(reason);
    summaryEligible = false;
  };

  const rendering = result !== undefined && renderingResult(result) ? result : undefined;
  const physics = result !== undefined && !renderingResult(result) ? result : undefined;
  const telemetry = rendering?.telemetry;
  const renderingStamps = attempt?.rendering?.provenance.filter(stamp => stamp.backend === cell.backend) ?? [];
  const renderingStamp = renderingStamps[0];
  const provenance = cell.domain === 'rendering' ? renderingStamp : attempt?.physics?.provenance;
  const libraries = attempt?.rendering?.libraries ?? attempt?.physics?.libraries ?? [];
  let cpu = summarize(telemetry?.cpuMs ?? rendering?.cpuSamplesMs ?? physics?.stepSamplesMs, reasons, 'CPU');
  const update = summarize(telemetry?.updateMs, reasons, 'CPU update');
  const submission = summarize(telemetry?.submissionMs, reasons, 'CPU submission');
  const frameSource = rendering?.frameTimeSource ?? 'unavailable';
  const hardwareTimer = frameSource === 'webgl2-time-elapsed' || frameSource === 'webgpu-render-pass-timestamps';
  const gpuTiming = telemetry?.gpu.timing ?? null;
  const gpuSourceMatches =
    telemetry !== undefined &&
    telemetry.frameTimeSource === frameSource &&
    (hardwareTimer
      ? gpuTiming === null || gpuTiming.source === frameSource
      : telemetry.gpu.frameMs.length === 0 && (gpuTiming?.validFrames ?? 0) === 0);
  const gpu = hardwareTimer && gpuSourceMatches ? summarize(telemetry?.gpu.frameMs, reasons, 'GPU') : null;
  const cadence = summarize(telemetry?.rafMs, reasons, 'rAF cadence');
  const queue = summarize(telemetry?.gpu.queueMs, reasons, 'Queue observation');

  if (attempt === undefined || result === undefined) {
    invalidate('This planned cell has no completed observation.');
  } else {
    if (!finished(attempt)) {
      invalidate(`Attempt ${attempt.status}: ${attempt.reason ?? 'no additional detail'}`);
    }

    if (result.status !== 'ok') {
      invalidate(`Cell ${result.status}: ${result.note ?? 'no additional detail'}`);
    }

    if (cpu === null || cpu.median <= 0) {
      invalidate('No positive, valid raw CPU distribution.');
    }

    if (canonical(attempt.execution) !== canonical(session.execution) || canonical(attempt.host) !== canonical(session.host)) {
      invalidate('Attempt executable or host identity differs from the session.');
    }

    if (
      provenance === undefined ||
      typeof provenance.browserVersion !== 'string' ||
      !provenance.browserVersion ||
      provenance.browserVersion === 'not-launched' ||
      (rendering !== undefined && renderingStamps.length !== 1)
    ) {
      invalidate('One identified browser provenance record is required.');
    }

    if (
      libraries.length === 0 ||
      libraries.some(library => !library.version || ['unknown', 'unreadable', 'not-installed', '0.0.0'].includes(library.version))
    ) {
      reasons.push('Dependency versions are unresolved.');
    }

    if (rendering !== undefined) {
      if (renderingStamp?.software || session.plan.settings.software || isSoftwareRenderer(rendering.renderer?.adapter ?? '')) {
        reasons.push('Software-rendered diagnostic; no physical-hardware comparison.');
      }

      if (
        renderingStamp?.adapterUnverified ||
        renderingStamp?.adapterMismatch ||
        rendering.renderer?.backend !== cell.backend ||
        !rendering.renderer.adapter ||
        (renderingStamp !== undefined && normalizeGpuAdapter(renderingStamp.adapter) !== normalizeGpuAdapter(rendering.renderer.adapter))
      ) {
        invalidate('Requested rendering backend or adapter was not verified.');
      }

      if (!rendering.clock?.crossOriginIsolated || timerCheckOfRun([cpu?.median ?? null], rendering.clock.resolutionMs) !== 'resolved') {
        reasons.push('The measurement clock was not established.');
      }

      if (cpu !== null && cpu.count !== rendering.spec.timedFrames) {
        invalidate('The raw CPU window does not match the requested sample count.');
      }

      if (
        telemetry !== undefined &&
        rendering.cpuSamplesMs !== undefined &&
        canonical(telemetry.cpuMs) !== canonical(rendering.cpuSamplesMs)
      ) {
        invalidate('The two recorded raw CPU distributions disagree.');
        cpu = null;
      }

      if (telemetry !== undefined && telemetry.warmup.completedFrames !== rendering.spec.warmupFrames) {
        invalidate('The requested warmup did not complete.');
      }

      if (telemetry !== undefined && !gpuSourceMatches) {
        reasons.push('GPU metric boundaries disagree with the recorded instrumentation.');
      }

      if (telemetry !== undefined && telemetry.profile !== cell.instrumentation) {
        invalidate('Recorded instrumentation differs from the planned measurement.');
      }

      if (telemetry !== undefined && !telemetry.mutation.verified) {
        invalidate('Workload mutation equivalence was not verified.');
      }
    }

    if (
      physics !== undefined &&
      (!attempt.physics?.provenance.clock.crossOriginIsolated ||
        timerCheckOfRun([cpu === null ? null : cpu.median * physics.stepsPerSample], attempt.physics.provenance.clock.resolutionMs) !==
          'resolved')
    ) {
      reasons.push('Physics did not establish an isolated measurement clock.');
    }

    if (
      physics !== undefined &&
      (!Number.isSafeInteger(physics.stepsPerSample) ||
        physics.stepsPerSample < 1 ||
        cpu === null ||
        cpu.count * physics.stepsPerSample < physics.spec.timedSteps)
    ) {
      invalidate('The raw physics window does not cover the requested simulation steps.');
    }
  }

  const physicsIdentity = attempt?.physics === undefined ? null : canonical({ fixedDelta: attempt.physics.provenance.fixedDelta });
  const comparable = reasons.length === 0;
  const browserIdentity =
    provenance === undefined
      ? null
      : canonical({
          browser: provenance.browser,
          version: provenance.browserVersion,
          headless: 'headless' in provenance ? provenance.headless : null,
          flags: 'flags' in provenance ? provenance.flags : null,
        });
  let hardwareIdentity: string | null = null;

  if (renderingStamp !== undefined) {
    hardwareIdentity = canonical({
      adapter: normalizeGpuAdapter(rendering?.renderer?.adapter ?? ''),
      stampAdapter: normalizeGpuAdapter(renderingStamp.adapter),
      os: renderingStamp.os,
      platform: renderingStamp.platformVersion,
      slotTier: renderingStamp.slotTier ?? null,
    });
  } else if (attempt?.physics !== undefined) {
    hardwareIdentity = canonical(attempt.physics.provenance.host);
  }

  return {
    cell,
    attemptId: attempt?.id ?? null,
    attemptStatus: attempt?.status ?? 'missing',
    status: result?.status ?? 'missing',
    reasons: unique(reasons),
    comparable,
    summaryEligible,
    cpu,
    update,
    submission,
    gpu,
    gpuTiming,
    cadence,
    queue,
    frameSource,
    api: telemetry?.api ?? null,
    heap: telemetry?.heap ?? [],
    structural: result?.structural ?? null,
    structuralBasis: rendering?.structuralMeasurement?.basis ?? (physics === undefined ? 'unrecorded' : 'after-timed-window'),
    browserIdentity,
    hardwareIdentity,
    libraryIdentity: canonical(libraries.map(({ name, version }) => ({ name, version })).sort((a, b) => a.name.localeCompare(b.name))),
    samplingIdentity: canonical({
      stepsPerSample: physics?.stepsPerSample ?? null,
      instrumentation: telemetry?.profile ?? cell.instrumentation,
    }),
    stepsPerSample: physics?.stepsPerSample ?? null,
    equivalenceIdentity:
      telemetry === undefined
        ? physicsIdentity
        : canonical({ mutation: telemetry.mutation, viewport: telemetry.viewport, profile: telemetry.profile }),
    provenance:
      attempt === undefined
        ? null
        : {
            execution: attempt.execution,
            host: attempt.host,
            startedAt: attempt.startedAt,
            finishedAt: attempt.finishedAt,
            evidence: attempt.evidence,
            browser: provenance ?? null,
            libraries,
            renderer: rendering?.renderer ?? null,
            clock: rendering?.clock ?? attempt.physics?.provenance.clock ?? null,
          },
  };
};

const summarizeCell = (observations: readonly BenchmarkObservation[]): BenchmarkCellSummary => {
  const cell = observations[0]!.cell;
  const reasons: string[] = [];
  const selected: BenchmarkObservation[] = [];
  let canSummarize = true;

  for (const repetition of new Set(observations.map(row => row.cell.repetition))) {
    const candidates = observations.filter(
      row => row.cell.repetition === repetition && (row.attemptStatus === 'accepted' || row.attemptStatus === 'unverified'),
    );

    if (candidates.length !== 1) {
      reasons.push(`Repetition ${repetition} has ${candidates.length} completed observations; a single observation is required.`);
      canSummarize = false;
    } else {
      selected.push(candidates[0]!);
      reasons.push(...candidates[0]!.reasons);
      canSummarize &&= candidates[0]!.summaryEligible;
    }
  }

  for (const [field, description] of [
    ['browserIdentity', 'Browser build or launch settings'],
    ['hardwareIdentity', 'Observed hardware'],
    ['libraryIdentity', 'Dependency versions'],
    ['samplingIdentity', 'Sampling boundaries'],
    ['equivalenceIdentity', 'Workload equivalence'],
  ] as const) {
    const identities = selected.map(row => row[field]);

    if (new Set(identities).size > 1) {
      reasons.push(`${description} differs between completed repetitions; no pooled summary.`);
      canSummarize = false;
    }
  }

  const summarized = canSummarize ? selected.filter(row => row.cpu !== null && row.status === 'ok') : [];
  const runMedians = summarized
    .map(row => ({ repetition: row.cell.repetition, cpuMs: row.cpu!.median }))
    .sort((a, b) => a.repetition - b.repetition);

  const medians = (metric: 'median' | 'p95' | 'p99'): number | null => {
    const values = summarized.map(row => row.cpu![metric]);

    return values.length === 0 ? null : median(values);
  };

  return {
    key: cellKey(cell),
    cell,
    observations,
    selectedObservations: selected,
    runMedians,
    medianCpuMs: medians('median'),
    medianP95Ms: medians('p95'),
    medianP99Ms: medians('p99'),
    reasons: unique(reasons),
  };
};

const comparableSpec = (cell: PlannedCell, backend: boolean): string => {
  const { engine: _engine, config: _config, ...spec } = cell.spec;
  const input = { ...spec } as Record<string, unknown>;

  if (backend) {
    delete input['backend'];
  }

  return canonical({ domain: cell.domain, spec: input });
};

const compareCells = (
  reference: BenchmarkCellSummary,
  candidate: BenchmarkCellSummary,
  kind: 'engine' | 'backend',
): BenchmarkComparison => {
  const reasons = [...reference.reasons, ...candidate.reasons];
  const left = reference.selectedObservations;
  const right = candidate.selectedObservations;
  const identities = [...left, ...right].map(row => row.browserIdentity);

  if (identities.includes(null) || new Set(identities).size !== 1) {
    reasons.push('Browser identities are incompatible.');
  }

  if (new Set([...left, ...right].map(row => row.libraryIdentity)).size !== 1) {
    reasons.push('Dependency versions are incompatible.');
  }

  if (kind === 'engine' && new Set([...left, ...right].map(row => row.hardwareIdentity)).size !== 1) {
    reasons.push('Observed hardware identities are incompatible.');
  }

  if (kind === 'backend') {
    const adapters = [...left, ...right].map(row => normalizeGpuAdapter(row.provenance?.renderer?.adapter ?? ''));

    if (adapters.includes('') || new Set(adapters).size !== 1) {
      reasons.push('The observed adapter labels do not establish the same device across backends.');
    }
  }

  if (canonical(reference.runMedians.map(row => row.repetition)) !== canonical(candidate.runMedians.map(row => row.repetition))) {
    reasons.push('Independent repetitions are not paired.');
  }

  {
    const equivalence = [...left, ...right].map(row => row.equivalenceIdentity);

    if (equivalence.includes(null) || new Set(equivalence).size !== 1) {
      reasons.push('Matching viewport/mutation or physics timestep evidence is unavailable.');
    }
  }

  return {
    kind,
    reference: reference.key,
    candidate: candidate.key,
    reasons: unique(reasons),
    statistics:
      reasons.length === 0
        ? compareRunMedians(
            reference.runMedians.map(row => row.cpuMs),
            candidate.runMedians.map(row => row.cpuMs),
          )
        : null,
  };
};

/** Derive every analytical view without loading a driver, creating a browser or modifying measurements. */
export const analyzeUnifiedSession = (session: BenchmarkSession): BenchmarkAnalysis => {
  const observations: BenchmarkObservation[] = [];
  const recorded = new Set<string>();

  for (const attempt of session.attempts) {
    const results: ReadonlyArray<CellResult | PhysicsCellResult> = attempt.rendering?.results ?? attempt.physics?.results ?? [];

    for (const result of results) {
      const cell = session.plan.cells.find(
        entry =>
          attempt.cellIds.includes(entry.id) &&
          entry.domain === attempt.domain &&
          entry.repetition === attempt.repetition &&
          canonical(entry.spec) === canonical(result.spec),
      );

      if (cell === undefined) {
        throw new Error(`Attempt '${attempt.id}' contains a result outside its declared acquisition plan.`);
      }

      recorded.add(cell.id);
      observations.push(observation(session, cell, attempt, result));
    }
  }

  for (const cell of session.plan.cells) {
    if (!recorded.has(cell.id)) {
      observations.push(observation(session, cell));
    }
  }

  const grouped = new Map<string, BenchmarkObservation[]>();

  for (const row of observations) {
    const key = cellKey(row.cell);
    grouped.set(key, [...(grouped.get(key) ?? []), row]);
  }

  const cells = [...grouped.values()]
    .map(summarizeCell)
    .sort(
      (left, right) =>
        left.cell.domain.localeCompare(right.cell.domain) ||
        left.cell.scenario.localeCompare(right.cell.scenario) ||
        left.cell.load - right.cell.load ||
        left.cell.engine.localeCompare(right.cell.engine) ||
        left.key.localeCompare(right.key),
    );
  const comparisons: BenchmarkComparison[] = [];

  for (const reference of cells) {
    for (const candidate of cells) {
      if (
        reference.cell.engine.startsWith('exojs') &&
        !candidate.cell.engine.startsWith('exojs') &&
        comparableSpec(reference.cell, false) === comparableSpec(candidate.cell, false)
      ) {
        comparisons.push(compareCells(reference, candidate, 'engine'));
      }

      if (
        reference.cell.backend === 'webgl2' &&
        candidate.cell.backend === 'webgpu' &&
        reference.cell.engine === candidate.cell.engine &&
        reference.cell.config === candidate.cell.config &&
        comparableSpec(reference.cell, true) === comparableSpec(candidate.cell, true)
      ) {
        comparisons.push(compareCells(reference, candidate, 'backend'));
      }
    }
  }

  return {
    cells,
    observations,
    comparisons,
    attempts: session.attempts.length,
    recordedCells: recorded.size,
    missingCells: session.plan.cells.length - recorded.size,
  };
};

const sessionProvenance = (session: BenchmarkSession) => ({
  engineVersion: session.engineVersion,
  createdAt: session.createdAt,
  updatedAt: session.updatedAt,
  execution: session.execution,
  host: session.host,
  plan: { hash: session.plan.hash, settings: session.plan.settings },
  recordedQualification: session.qualification,
  attempts: session.attempts.map(({ rendering, physics, ...attempt }) => ({
    ...attempt,
    rendering: rendering?.provenance,
    physics: physics?.provenance,
    libraries: rendering?.libraries ?? physics?.libraries,
  })),
});

/** Separate campaigns are not paired experiments; report descriptive ratios without paired significance claims. */
export const compareUnifiedSessions = (baseline: BenchmarkSession, current: BenchmarkSession) => {
  const before = analyzeUnifiedSession(baseline);
  const after = analyzeUnifiedSession(current);
  const issues: string[] = [];

  if (baseline.execution.source.dirty || current.execution.source.dirty) {
    issues.push('Dirty source trees do not establish an engine-version comparison.');
  }

  if (canonical(baseline.host) !== canonical(current.host)) {
    issues.push('Host, driver or power provenance differs.');
  }

  if (
    baseline.execution.runtime.kind !== current.execution.runtime.kind ||
    baseline.execution.runtime.workloadSha256 !== current.execution.runtime.workloadSha256 ||
    baseline.execution.source.workspaceLockSha256 !== current.execution.source.workspaceLockSha256
  ) {
    issues.push('Runtime mode, benchmark harness or dependency lock identities differ.');
  }

  const runtimeIdentity = ({ execution }: BenchmarkSession): string =>
    execution.runtime.kind === 'production-esm'
      ? canonical([execution.runtime.revision, execution.runtime.tree])
      : canonical([execution.source.commit, execution.source.tree]);

  if (
    [baseline, current].some(
      ({ execution }) =>
        execution.runtime.kind === 'production-esm' &&
        (!execution.runtime.revision || !execution.runtime.tree || execution.runtime.revision.endsWith('-dirty')),
    )
  ) {
    issues.push('The measured production executable revision and tree must be identified and clean.');
  }

  if (
    runtimeIdentity(baseline) === runtimeIdentity(current) &&
    baseline.execution.runtime.fingerprintSha256 !== current.execution.runtime.fingerprintSha256
  ) {
    issues.push('The same measured runtime revision and tree name different executable fingerprints.');
  }

  const cells = unique([...before.cells.map(cell => cell.key), ...after.cells.map(cell => cell.key)]).map(key => {
    const reference = before.cells.find(cell => cell.key === key);
    const candidate = after.cells.find(cell => cell.key === key);
    const reasons = [
      ...issues,
      ...(reference?.reasons ?? ['Cell absent from baseline.']),
      ...(candidate?.reasons ?? ['Cell absent from current.']),
    ];

    if (reference !== undefined && candidate !== undefined && reference.cell.workloadHash !== candidate.cell.workloadHash) {
      reasons.push('Executable workload or acquisition settings differ.');
    }

    const selected = [...(reference?.selectedObservations ?? []), ...(candidate?.selectedObservations ?? [])];

    for (const [field, description] of [
      ['browserIdentity', 'Browser identities'],
      ['hardwareIdentity', 'Observed hardware identities'],
      ['libraryIdentity', 'Dependency versions'],
      ['samplingIdentity', 'Sampling boundaries'],
      ['equivalenceIdentity', 'Workload equivalence observations'],
    ] as const) {
      const identities = selected.map(row => row[field]);

      if (identities.includes(null) || new Set(identities).size !== 1) {
        reasons.push(`${description} are incompatible.`);
      }
    }

    return {
      key,
      baselineMs: reference?.medianCpuMs ?? null,
      currentMs: candidate?.medianCpuMs ?? null,
      baselineAttemptIds: reference?.selectedObservations.map(row => row.attemptId) ?? [],
      currentAttemptIds: candidate?.selectedObservations.map(row => row.attemptId) ?? [],
      ratio:
        reasons.length === 0 &&
        reference?.medianCpuMs !== null &&
        reference?.medianCpuMs !== undefined &&
        reference.medianCpuMs > 0 &&
        candidate?.medianCpuMs !== null &&
        candidate?.medianCpuMs !== undefined
          ? candidate.medianCpuMs / reference.medianCpuMs
          : null,
      reasons: unique(reasons),
    };
  });

  return {
    schemaVersion: 1,
    kind: 'exojs-benchmark-comparison',
    ratioMeaning: 'current / baseline',
    inference: 'descriptive-unpaired',
    automaticGate: false,
    baseline: sessionProvenance(baseline),
    current: sessionProvenance(current),
    issues,
    cells,
  } as const;
};

const escapeHtml = (value: unknown): string =>
  String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');

const ms = (value: number | null | undefined): string => {
  if (value === null || value === undefined) {
    return 'unavailable';
  }

  return value < 0.001 && value > 0 ? '<0.001' : value.toFixed(3);
};

const cycleOf = (cell: PlannedCell): number => (cell.domain === 'rendering' ? (cell.spec.measurement?.cycle ?? 0) : 0);
const label = (cell: PlannedCell): string =>
  `${cell.domain} / ${cell.scenario} / ${cell.load} ${cell.unit} / ${cell.engine} ${cell.config} / ${cell.backend} / ${cell.instrumentation} / cycle ${cycleOf(cell) + 1}`;
const distribution = (value: SampleSummary | null): string =>
  value === null ? 'unavailable' : `${ms(value.median)} / ${ms(value.p95)} / ${ms(value.p99)}`;
const markdown = (value: unknown): string => markdownCell(String(value)).replaceAll('<', '&lt;').replaceAll('>', '&gt;');

export const renderUnifiedMarkdown = (session: BenchmarkSession, analysis = analyzeUnifiedSession(session)): string => {
  const qualification = validateUnifiedEvidence(session);

  return [
    '# Unified benchmark results',
    '',
    `ExoJS ${markdown(session.engineVersion)}. Evidence policy: **${qualification.status}**.`,
    '',
    `Recorded ${analysis.recordedCells}/${session.plan.cells.length} planned cells in ${analysis.attempts} attempts. Missing: ${analysis.missingCells}.`,
    '',
    `Executable: ${markdown(session.execution.runtime.kind)} ${markdown(session.execution.runtime.fingerprintSha256)}.`,
    `Source: ${markdown(session.execution.source.commit)}; tree ${markdown(session.execution.source.tree)}.`,
    `Harness: ${markdown(session.execution.runtime.workloadSha256)}. Plan: ${markdown(session.plan.hash)}.`,
    '',
    ...qualification.blockers.map(reason => `- ${markdown(reason)}`),
    '',
    'Policy status is recalculated from this document. The original acquisition bundle must separately pass result, supervisor-receipt and load-log integrity verification.',
    '',
    '## Per-workload distributions',
    '',
    'Each figure is the median of independent run statistics at one workload and load. The p95 and p99 columns are medians of per-run percentiles, not pooled frame percentiles. Cycles remain separate; no heterogeneous score is computed.',
    '',
    '| Workload | Runs | CPU median / p95 / p99 (ms) | Comparative limits |',
    '| --- | ---: | --- | --- |',
    ...analysis.cells.map(
      cell =>
        `| ${markdown(label(cell.cell))} | ${cell.runMedians.length} | ${ms(cell.medianCpuMs)} / ${ms(cell.medianP95Ms)} / ${ms(cell.medianP99Ms)} | ${markdown(cell.reasons.join(' ') || 'Diagnostic analysis; release status above applies.')} |`,
    ),
    '',
    '## Attempts and exclusions',
    '',
    ...session.attempts.map(
      attempt =>
        `- ${markdown(attempt.id)}: ${attempt.status}${attempt.reason === null ? '' : `; ${markdown(attempt.reason)}`}; ${markdown(attempt.evidence.path)}.`,
    ),
    ...session.plan.unsupported.map(
      cell => `- Unsupported ${markdown(`${cell.domain}/${cell.scenario}/${cell.engine}/${cell.backend}`)}: ${markdown(cell.reason)}`,
    ),
    '',
    'Raw samples and original failed attempts remain in benchmark.json. report.html contains interactive filters, CPU/GPU boundaries, counters, memory observations and provenance. Software renderers do not qualify physical hardware. Missing metrics are unavailable, never zero.',
    '',
  ].join('\n');
};

const renderScaling = (analysis: BenchmarkAnalysis): string => {
  const groups = new Map<string, BenchmarkCellSummary[]>();
  const colors = ['#1d68c4', '#b95a22', '#248667', '#9764b3', '#a42e5d', '#56721f'];

  for (const cell of analysis.cells) {
    const spec = cell.cell;
    const cycle = spec.domain === 'rendering' ? (spec.spec.measurement?.cycle ?? 0) : 0;
    const key = canonical([spec.domain, spec.scenario, spec.backend, spec.instrumentation, cycle]);
    groups.set(key, [...(groups.get(key) ?? []), cell]);
  }

  return [...groups.values()]
    .flatMap(cells => {
      const loads = unique(cells.map(cell => String(cell.cell.load)))
        .map(Number)
        .sort((a, b) => a - b);
      const values = cells.map(cell => cell.medianCpuMs).filter((value): value is number => value !== null);

      if (loads.length < 2 || values.length === 0) {
        return [];
      }

      const first = cells[0]!.cell;
      const title = `${first.domain} / ${first.scenario} / ${first.backend} / ${first.instrumentation} / cycle ${cycleOf(first) + 1}`;
      const left = loads[0]!;
      const right = loads.at(-1)!;
      const top = Math.max(...values, 0.001) * 1.15;
      const x = (load: number): number => 65 + ((load - left) / (right - left)) * 625;
      const y = (value: number): number => 275 - (value / top) * 225;
      const engines = unique(cells.map(cell => `${cell.cell.engine} / ${cell.cell.config}`));
      const series = engines
        .map((engine, index) => {
          const points = cells
            .filter(cell => `${cell.cell.engine} / ${cell.cell.config}` === engine)
            .sort((a, b) => a.cell.load - b.cell.load);
          let segment = '';
          const paths: string[] = [];
          const dots: string[] = [];

          for (const point of points) {
            if (point.medianCpuMs === null) {
              if (segment) {
                paths.push(segment);
                segment = '';
              }

              continue;
            }

            segment += `${segment ? ' L' : 'M'}${x(point.cell.load).toFixed(2)},${y(point.medianCpuMs).toFixed(2)}`;
            dots.push(
              `<circle cx="${x(point.cell.load).toFixed(2)}" cy="${y(point.medianCpuMs).toFixed(2)}" r="4"><title>${escapeHtml(`${engine}: ${point.cell.load} ${point.cell.unit}, ${ms(point.medianCpuMs)} ms`)}</title></circle>`,
            );
          }

          if (segment) {
            paths.push(segment);
          }

          const color = colors[index % colors.length]!;
          const dashed = points.some(point => point.reasons.length > 0) ? ' stroke-dasharray="5 4"' : '';

          return `<g stroke="${color}" fill="${color}">${paths.map(path => `<path d="${path}" fill="none" stroke-width="2"${dashed}/>`).join('')}${dots.join('')}</g>`;
        })
        .join('');
      const legend = engines
        .map(
          (engine, index) =>
            `<span style="border-left:4px solid ${colors[index % colors.length]};padding-left:6px">${escapeHtml(engine)}</span>`,
        )
        .join('');

      return [
        `<section class="scaling"><h3>${escapeHtml(title)}</h3><div class="legend">${legend}</div><svg viewBox="0 0 740 325" role="img" aria-label="${escapeHtml(`${title}; CPU median by numeric workload load`)}"><path d="M65,45V275H695" fill="none" stroke="currentColor"/><text x="10" y="40">CPU ms</text><text x="12" y="65">${ms(top)}</text><text x="40" y="278">0</text><text x="65" y="300">${left}</text><text x="690" y="300" text-anchor="end">${right}</text><text x="375" y="320" text-anchor="middle">${escapeHtml(first.unit)}</text>${series}</svg></section>`,
      ];
    })
    .join('');
};

/** Self-contained, escaped HTML. Filtering changes presentation only; observations remain in the document. */
export const renderUnifiedHtml = (
  session: BenchmarkSession,
  analysis = analyzeUnifiedSession(session),
  baseline?: BenchmarkSession,
  evidenceHref = 'benchmark.json',
): string => {
  const qualification = validateUnifiedEvidence(session);
  const qualificationDetails =
    qualification.blockers.length === 0
      ? ''
      : `<details><summary>Release qualification blockers (${qualification.blockers.length})</summary><ul>${qualification.blockers.map(reason => `<li>${escapeHtml(reason)}</li>`).join('')}</ul></details>`;
  const fields = ['domain', 'engine', 'backend', 'instrumentation'] as const;
  const controls = fields
    .map(
      field =>
        `<label>${escapeHtml(field)}<select data-filter="${field}"><option value="">All</option>${unique(
          analysis.observations.map(row => row.cell[field]),
        )
          .sort()
          .map(value => `<option>${escapeHtml(value)}</option>`)
          .join('')}</select></label>`,
    )
    .join('');
  const rows = analysis.observations
    .map(
      row =>
        `<tr data-observation ${fields.map(field => `data-${field}="${escapeHtml(row.cell[field])}"`).join(' ')} data-search="${escapeHtml(label(row.cell).toLowerCase())}"><th scope="row">${escapeHtml(row.cell.scenario)}<small>${escapeHtml(`${row.cell.load} ${row.cell.unit} / ${row.cell.engine} ${row.cell.config}`)}</small><small>${escapeHtml(`${row.cell.backend} / ${row.cell.instrumentation} / run ${row.cell.repetition + 1} / cycle ${cycleOf(row.cell) + 1}`)}</small></th><td>${escapeHtml(row.status)}<small>${escapeHtml(row.attemptStatus)}</small></td><td class="number">${distribution(row.cpu)}<small>${row.cpu?.count ?? 0} raw samples${row.stepsPerSample === null ? '' : `; ${row.stepsPerSample} steps/sample`}</small></td><td class="number">${ms(row.update?.median)} / ${ms(row.submission?.median)}</td><td class="number">${ms(row.gpu?.median)}<small>${escapeHtml(row.frameSource)}</small><small>${escapeHtml(row.gpuTiming === null ? 'GPU query coverage unavailable' : `${row.gpuTiming.validFrames}/${row.gpuTiming.attemptedFrames} GPU queries: ${row.gpuTiming.status}`)}</small></td><td class="number">${ms(row.cadence?.median)} / ${ms(row.queue?.median)}</td><td><details><summary>Evidence and limits</summary><p>${escapeHtml(row.reasons.join(' ') || 'Numerically comparable diagnostic. Publication requires independent review.')}</p><pre>${escapeHtml(JSON.stringify({ attempt: row.attemptId, provenance: row.provenance, gpuTiming: row.gpuTiming, samplingIdentity: row.samplingIdentity, equivalenceIdentity: row.equivalenceIdentity, structuralBasis: row.structuralBasis, structural: row.structural, api: row.api, heap: row.heap, spec: row.cell.spec }, null, 2))}</pre></details></td></tr>`,
    )
    .join('');
  const pairs = analysis.comparisons
    .map(
      pair =>
        `<tr><th scope="row">${escapeHtml(pair.kind)}</th><td>${escapeHtml(label(analysis.cells.find(cell => cell.key === pair.reference)!.cell))}</td><td>${escapeHtml(label(analysis.cells.find(cell => cell.key === pair.candidate)!.cell))}</td><td>${ms(pair.statistics?.ratio)}</td><td>${escapeHtml(pair.statistics === null ? pair.reasons.join(' ') : `${pair.statistics.status}; ${pair.statistics.runs} paired independent runs; exploratory 95% interval ${pair.statistics.interval95?.map(value => ms(value)).join(' - ') ?? 'unavailable'}`)}</td></tr>`,
    )
    .join('');
  const failures = session.attempts
    .filter(attempt => !finished(attempt))
    .map(attempt => `<li>${escapeHtml(`${attempt.id}: ${attempt.status}: ${attempt.reason ?? 'No additional detail'}`)}</li>`)
    .join('');
  const unsupported = session.plan.unsupported
    .map(cell => `<li>${escapeHtml(`${cell.domain} / ${cell.scenario} / ${cell.engine} / ${cell.backend}: ${cell.reason}`)}</li>`)
    .join('');
  const cpuProfiles = session.attempts
    .flatMap(attempt =>
      (attempt.cpuProfiles ?? []).map(
        profile =>
          `<details><summary>${escapeHtml(`${attempt.id} / ${attempt.status} / ${profile.spec.engine} / ${profile.spec.archetype} / ${profile.spec.backend}`)}</summary><p>${profile.frames} profiled frames; ${ms(profile.wallMs)} ms wall span; sampler interval ${profile.samplingIntervalUs} microseconds. These attributed self times come from a separate pass and are not ordinary timing observations.</p><pre>${escapeHtml(JSON.stringify({ provenance: profile.provenance, topFiles: profile.byFile.slice(0, 25), topFunctions: profile.rows.slice(0, 25) }, null, 2))}</pre></details>`,
      ),
    )
    .join('');
  const cpuProfileHtml = cpuProfiles
    ? `<h2>CPU sampling investigations</h2><p>Original CDP sample nodes and time deltas remain in the acquisition JSON. No profile self time enters a timing ratio or release gate.</p>${cpuProfiles}`
    : '';
  const provenance = sessionProvenance(session);

  const regression = baseline === undefined ? undefined : compareUnifiedSessions(baseline, session);
  const regressionHtml =
    regression === undefined
      ? ''
      : `<h2>Engine-version comparison</h2><p>Current / baseline CPU medians from separate campaigns. These observations are unpaired; no paired significance or automatic regression gate is asserted.</p><div class="table"><table><thead><tr><th>Exact workload</th><th>Baseline (ms)</th><th>Current (ms)</th><th>Ratio</th><th>Limits</th></tr></thead><tbody>${regression.cells.map(cell => `<tr><th scope="row">${escapeHtml(cell.key)}</th><td>${ms(cell.baselineMs)}</td><td>${ms(cell.currentMs)}</td><td>${ms(cell.ratio)}</td><td>${escapeHtml(cell.reasons.join(' ') || 'Descriptive unpaired comparison.')}</td></tr>`).join('')}</tbody></table></div>`;

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>ExoJS benchmark report</title><style>
:root{color-scheme:light dark;--bg:#f4f6f9;--paper:#fff;--text:#172033;--muted:#4b5565;--border:#cbd5e1;--accent:#1854a2}*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:15px/1.5 system-ui,sans-serif}main{max-width:1600px;margin:auto;padding:32px}h1{font-size:clamp(28px,5vw,44px);line-height:1.15;margin:12px 0}h2{font-size:22px;margin-top:40px}p{max-width:105ch}a{color:var(--accent)}.eyebrow{font-size:12px;font-weight:700;letter-spacing:.1em;text-transform:uppercase}.status{border:1px solid var(--border);padding:4px 10px;border-radius:4px;display:inline-block}small{display:block;color:var(--muted);font-size:12px;margin-top:4px}.controls{display:flex;flex-wrap:wrap;gap:12px;background:var(--paper);padding:16px;border:1px solid var(--border);margin-top:24px}label{display:flex;flex-direction:column;gap:4px;font-size:13px;text-transform:capitalize;flex:1;min-width:130px}select,input,button{font:inherit;color:inherit;background:var(--paper);padding:8px;border:1px solid var(--border);border-radius:4px}button{align-self:end;cursor:pointer}select:focus-visible,input:focus-visible,button:focus-visible,summary:focus-visible,a:focus-visible{outline:3px solid var(--accent);outline-offset:3px}.table{overflow:auto;background:var(--paper);border:1px solid var(--border)}table{border-collapse:collapse;width:100%;font-size:13px}th,td{text-align:left;padding:14px;border-bottom:1px solid var(--border);vertical-align:top}thead th{white-space:nowrap;font-weight:600}.number{font-variant-numeric:tabular-nums;white-space:nowrap}tbody th{min-width:230px;font-weight:600}summary{cursor:pointer;min-width:140px}pre{white-space:pre-wrap;overflow-wrap:anywhere;max-height:420px;overflow:auto;max-width:650px;font-size:12px}.summary{display:flex;gap:24px;flex-wrap:wrap;border-block:1px solid var(--border);padding:18px 0;margin-top:24px}.summary strong{font-size:24px;display:block}.note{color:var(--muted)}.scaling{background:var(--paper);border:1px solid var(--border);padding:16px;margin:16px 0;max-width:900px}.scaling svg{width:100%;height:auto;color:var(--muted);font-size:12px}.scaling text{fill:currentColor}.legend{display:flex;flex-wrap:wrap;gap:12px;font-size:13px}[hidden]{display:none!important}@media(max-width:600px){main{padding:20px 14px}.controls{gap:10px;padding:12px}th,td{padding:10px}.summary{gap:18px}}@media(prefers-color-scheme:dark){:root{--bg:#10151d;--paper:#171f2b;--text:#e7edf5;--muted:#adbacb;--border:#3a4659;--accent:#8cbaff}}
</style></head><body><main><div class="eyebrow">ExoJS ${escapeHtml(session.engineVersion)} / unified benchmark evidence</div><h1>Benchmark report</h1><p class="status">Evidence policy: ${escapeHtml(qualification.status)}</p><p>One acquisition supports engine, backend, scaling and resource analysis. Every row below retains its workload, independent repetition, instrumentation and attempt status. No overall score is calculated.</p><div class="summary"><div><strong>${analysis.recordedCells} / ${session.plan.cells.length}</strong>planned cells recorded</div><div><strong>${analysis.attempts}</strong>attempts preserved</div><div><strong>${session.plan.settings.runs}</strong>planned independent runs</div><div><strong>${analysis.missingCells}</strong>missing cells</div></div>${qualificationDetails}<p class="note">Policy status is recalculated from this document. The original acquisition bundle must separately pass result, supervisor-receipt and load-log integrity verification.</p><details><summary>Executable, hardware and acquisition provenance</summary><pre>${escapeHtml(JSON.stringify(provenance, null, 2))}</pre></details><p><a href="${escapeHtml(evidenceHref)}">Original machine-readable evidence</a> · <a href="summary.md">Markdown summary</a> · <a href="observations.csv">Observation table</a></p><h2>Workloads and distributions</h2><p class="note">CPU is the declared frame region or simulation step. GPU values require a hardware query: WebGL2 elapsed command stream and WebGPU render-pass timestamps have different boundaries. Cadence and queue-completion observations are not GPU execution. Update/submission instrumentation is reported separately from ordinary timing. Tail values from short windows are coarse order statistics.</p><form class="controls">${controls}<label>Scenario or load<input type="search" id="search" placeholder="Filter measurements"></label><button type="reset">Reset filters</button></form><p id="visible-count" role="status" aria-live="polite">${analysis.observations.length} observations shown</p><div class="table"><table><thead><tr><th scope="col">Workload and repetition</th><th scope="col">Cell / attempt</th><th scope="col">CPU median / p95 / p99 (ms)</th><th scope="col">Update / submission (ms)</th><th scope="col">GPU median (ms)</th><th scope="col">Cadence / queue (ms)</th><th scope="col">Evidence</th></tr></thead><tbody>${rows}</tbody></table></div><p id="no-results" hidden>No observations match these filters. Reset the filters to see all recorded attempts.</p><h2>Workload scaling</h2><p class="note">Numeric load on the horizontal axis; median of independent run medians on the vertical axis. Missing loads are gaps. Each chart keeps its domain, workload, backend and instrumentation fixed. Dashed lines have comparison limitations. Lines join measured points; they are not predictions.</p>${renderScaling(analysis) || '<p>This campaign selected one load per workload. Use the load selector to include a scaling ladder in a future campaign.</p>'}<h2>Comparisons from the same observations</h2><p class="note">The ratio is candidate / reference CPU time for paired independent runs. Ratios and bootstrap intervals are exploratory; they establish no publication acceptance. No ratio is shown for incompatible or missing evidence. Backend comparisons concern CPU only.</p><div class="table"><table><thead><tr><th>View</th><th>Reference</th><th>Candidate</th><th>CPU ratio</th><th>Interpretation and limits</th></tr></thead><tbody>${pairs || '<tr><td colspan="5">No matching comparison pairs in this acquisition.</td></tr>'}</tbody></table></div>${regressionHtml}<h2>Resource and memory scope</h2><p>Evidence details retain measured API calls and structural counters with their recorded basis. Buffer upload bytes describe observed API traffic. JavaScript heap observations are estimates, not VRAM or proof of a leak. Unsupported metrics remain unavailable. Raw samples and failures remain in the original JSON.</p>${cpuProfileHtml}<h2>Failed and interrupted attempts</h2><ul>${failures || '<li>No failed or interrupted attempts recorded.</li>'}</ul><h2>Unsupported capabilities</h2><ul>${unsupported || '<li>No unsupported combinations in the requested selection.</li>'}</ul></main><script>
const form=document.querySelector('form');const rows=Array.from(document.querySelectorAll('[data-observation]'));const selects=Array.from(document.querySelectorAll('[data-filter]'));const search=document.querySelector('#search');const update=()=>{let visible=0;for(const row of rows){const matches=selects.every(select=>!select.value||row.dataset[select.dataset.filter]===select.value)&&row.dataset.search.includes(search.value.toLowerCase().trim());row.hidden=!matches;if(matches){visible++;}}document.querySelector('#visible-count').textContent=visible+' of '+rows.length+' observations shown';document.querySelector('#no-results').hidden=visible!==0;};form.addEventListener('input',update);form.addEventListener('change',update);form.addEventListener('reset',()=>{setTimeout(update,0);});form.addEventListener('submit',event=>event.preventDefault());
</script></body></html>`;
};

/** Write derived artifacts only. benchmark.json is owned by acquisition and never rewritten here. */
export const writeUnifiedReport = (
  session: BenchmarkSession,
  out: string,
  baseline?: BenchmarkSession,
  sourcePath = join(out, 'benchmark.json'),
): void => {
  const analysis = analyzeUnifiedSession(session);
  mkdirSync(out, { recursive: true });
  const evidencePath = relative(resolve(out), resolve(sourcePath));
  const evidenceHref = isAbsolute(evidencePath)
    ? pathToFileURL(resolve(sourcePath)).href
    : evidencePath.split(/[\\/]/).map(encodeURIComponent).join('/');
  writeFileSync(join(out, 'report.html'), renderUnifiedHtml(session, analysis, baseline, evidenceHref));
  writeFileSync(join(out, 'summary.md'), renderUnifiedMarkdown(session, analysis));
  writeFileSync(join(out, 'analysis.json'), `${JSON.stringify(analysis, null, 2)}\n`);
  const fields = ['domain', 'scenario', 'engine', 'config', 'backend', 'load', 'unit', 'instrumentation'] as const;
  const csv = [
    [
      ...fields,
      'repetition',
      'cycle',
      'attemptId',
      'attemptStatus',
      'status',
      'cpuMedianMs',
      'cpuP95Ms',
      'cpuP99Ms',
      'gpuMedianMs',
      'reasons',
    ],
    ...analysis.observations.map(row => [
      ...fields.map(field => row.cell[field]),
      row.cell.repetition,
      cycleOf(row.cell),
      row.attemptId,
      row.attemptStatus,
      row.status,
      row.cpu?.median,
      row.cpu?.p95,
      row.cpu?.p99,
      row.gpu?.median,
      row.reasons.join(' '),
    ]),
  ]
    .map(row => row.map(value => csvField(value === null || value === undefined ? '' : String(value))).join(','))
    .join('\n');
  writeFileSync(join(out, 'observations.csv'), `${csv}\n`);

  if (baseline !== undefined) {
    writeFileSync(join(out, 'regression.json'), `${JSON.stringify(compareUnifiedSessions(baseline, session), null, 2)}\n`);
  } else {
    rmSync(join(out, 'regression.json'), { force: true });
  }
};
