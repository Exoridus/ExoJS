import type { CellResult, CellSpec } from '../src/rendering/EngineAdapter';
import type { AcquisitionAttempt, BenchmarkSession, PlannedCell } from '../src/unified/model';
import { fingerprint } from '../src/unified/plan';

const execution: BenchmarkSession['execution'] = {
  source: {
    commit: 'a'.repeat(40),
    tree: 'b'.repeat(40),
    dirty: false,
    trackedDiffSha256: 'c'.repeat(64),
    workspaceLockSha256: 'd'.repeat(64),
  },
  runtime: {
    kind: 'production-esm',
    fingerprintSha256: 'e'.repeat(64),
    workloadSha256: 'f'.repeat(64),
    revision: 'a'.repeat(40),
    tree: 'b'.repeat(40),
  },
};
const host: BenchmarkSession['host'] = {
  os: 'linux fixture',
  cpu: 'Fixture CPU',
  logicalCpus: 8,
  totalMemoryBytes: 16 * 1024 ** 3,
  nodeVersion: '24.0.0',
  machine: 'Fixture machine',
  driver: 'Fixture driver',
  power: 'AC',
  background: 'UNVERIFIED',
};

const resultFor = (spec: CellSpec): CellResult => {
  const factor = spec.engine === 'exojs' ? 1 : 2;
  const cpu = [1, 2, 3].map(value => value * factor);

  return {
    spec,
    status: 'ok',
    cpuMsMedian: 2 * factor,
    cpuMsP95: 3 * factor,
    cpuSamplesMs: cpu,
    frameMsMedian: 0.3,
    frameMsP95: 0.4,
    queueMsMedian: null,
    queueMsP95: null,
    frameTimeSource: 'webgl2-time-elapsed',
    renderer: { backend: 'webgl2', adapter: 'Fixture hardware adapter' },
    clock: { resolutionMs: 0.005, crossOriginIsolated: true },
    structural: { drawCalls: 1, textureBinds: 1, bufferUploads: 1 },
    structuralMeasurement: { schemaVersion: 1, basis: 'per-frame', frames: 3, totals: { drawCalls: 3, textureBinds: 3, bufferUploads: 3 } },
    telemetry: {
      schemaVersion: 1,
      profile: 'deep',
      frameTimeSource: 'webgl2-time-elapsed',
      cpuMs: cpu,
      updateMs: [0.2, 0.3, 0.4],
      submissionMs: [0.8, 1.7, 2.6],
      rafMs: [16, 17],
      gpu: {
        frameMs: [0.2, 0.3, 0.4],
        queueMs: [],
        frameIndices: [0, 1, 2],
        timing: {
          source: 'webgl2-time-elapsed',
          status: 'complete',
          attemptedFrames: 3,
          validFrames: 3,
          invalidFrames: 0,
          unresolvedFrames: 0,
          skippedFrames: 0,
        },
      },
      api: null,
      heap: [{ phase: 'after-warmup', frame: -1, elapsedMs: 30, usedJSHeapBytes: 1024 }],
      warmup: { requestedFrames: 2, completedFrames: 2, elapsedMs: 30 },
      measurementElapsedMs: 50,
      mutation: { nominalFraction: 0.1, selectedCount: 100, signature: 'fixture-mutation', verified: true },
      viewport: { width: 1280, height: 720, dpr: 1 },
    },
  };
};

/** Synthetic data for report correctness tests; this is never hardware qualification evidence. */
export const reportSession = (): BenchmarkSession => {
  const cells: PlannedCell[] = Array.from({ length: 3 }, (_, repetition) =>
    ['exojs', 'pixi'].map(engine => ({
      id: `${engine}-${repetition}`,
      workloadHash: '1'.repeat(64),
      repetition,
      scenario: 'dirty-10',
      engine,
      config: engine === 'exojs' ? 'current' : 'default',
      backend: 'webgl2' as const,
      load: 1000,
      unit: 'sprites' as const,
      instrumentation: 'deep' as const,
      domain: 'rendering' as const,
      spec: {
        engine,
        config: engine === 'exojs' ? 'current' : 'default',
        backend: 'webgl2' as const,
        archetype: 'dirty-10' as const,
        nodeCount: 1000,
        warmupFrames: 2,
        timedFrames: 3,
        rawSamples: true,
        measurement: { profile: 'deep' as const, cycle: 0 },
      },
    })),
  ).flat();
  const identifiedCells = cells.map(cell => {
    const workloadHash = fingerprint(cell.spec);

    return { ...cell, workloadHash, id: fingerprint({ workloadHash, repetition: cell.repetition }) };
  });
  cells.splice(0, cells.length, ...identifiedCells);
  const attempts: AcquisitionAttempt[] = Array.from({ length: 3 }, (_, repetition) => ({
    id: `attempt-${repetition}`,
    repetition,
    domain: 'rendering',
    cellIds: cells.filter(cell => cell.repetition === repetition).map(cell => cell.id),
    startedAt: '2026-12-01T10:00:00Z',
    finishedAt: '2026-12-01T10:01:00Z',
    status: 'unverified',
    reason: null,
    execution,
    host,
    rendering: {
      provenance: [
        {
          backend: 'webgl2',
          adapter: 'Fixture hardware adapter',
          browser: 'chromium',
          browserVersion: 'fixture-1',
          os: 'linux fixture',
          platformVersion: { major: 6, source: 'declared', evidence: 'fixture' },
          prerelease: { value: false, source: 'declared', evidence: 'fixture' },
          flags: [],
          headless: true,
          software: false,
          clock: { resolutionMs: 0.005, crossOriginIsolated: true },
          engineVersion: '0.22.0',
          timestamp: '2026-12-01T10:00:00Z',
        },
      ],
      libraries: [{ name: 'pixi.js', version: '8.19.0', resolvedFrom: 'fixture' }],
      results: cells
        .filter(cell => cell.domain === 'rendering' && cell.repetition === repetition)
        .map(cell => resultFor(cell.spec as CellSpec)),
    },
    evidence: { path: `attempt-${repetition}/acquisition.json`, resultSha256: '2'.repeat(64), receiptSha256: '3'.repeat(64) },
  }));

  return {
    schemaVersion: 1,
    kind: 'exojs-benchmark',
    createdAt: '2026-12-01T10:00:00Z',
    updatedAt: '2026-12-01T10:05:00Z',
    engineVersion: '0.22.0',
    execution,
    host,
    plan: {
      schemaVersion: 1,
      kind: 'exojs-benchmark-plan',
      hash: fingerprint(cells.map(cell => cell.id).sort()),
      cells,
      unsupported: [],
      settings: {
        engines: ['exojs', 'pixi'],
        configs: ['current', 'default'],
        backends: ['webgl2'],
        domains: ['rendering'],
        scenarios: ['dirty-10'],
        load: 'primary',
        runs: 3,
        frames: 3,
        warmupFrames: 2,
        cycles: 1,
        instrumentation: ['deep'],
        runtime: 'production-esm',
        browser: 'chromium',
        software: false,
        capture: false,
        smoke: true,
        monitored: false,
        timeoutMs: 60000,
        loadPolicy: { stabilityMs: 15000, idle: { cpu: 15, gpu: 10 }, idleTimeoutMs: 60000, measurement: 'coverage-only', retries: 1 },
      },
      summary: {
        cells: cells.length,
        uniqueWorkloads: 2,
        independentRepetitions: 3,
        renderingFrames: 18,
        physicsSteps: 0,
        acquisitionBatches: 3,
        duplicateRequestsRemoved: 0,
      },
    },
    attempts,
    qualification: { status: 'blocked', blockers: ['Synthetic fixture; no hardware qualification.'], missingCellIds: [] },
  };
};
