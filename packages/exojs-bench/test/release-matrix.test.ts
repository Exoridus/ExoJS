// @vitest-environment node
import { PHYSICS_ARMS } from '../src/physics/arms';
import { resolvePhysicsMatrix } from '../src/physics/driver';
import type { PhysicsReportData } from '../src/physics/report';
import { validateMatrix, validateReference } from '../src/release/validate';
import { resolveMatrixCells } from '../src/rendering/driver';
import type { ReportData } from '../src/rendering/report';
import type { ExecutionStamp } from '../src/shared/execution';
import { resolveDomainPlan } from '../src/suite/domainPlan';

const args = new Map([['suite', 'reference']]);
const execution: ExecutionStamp = {
  source: { commit: 'commit', tree: 'tree', dirty: false, trackedDiffSha256: 'diff', workspaceLockSha256: 'lock' },
  runtime: { kind: 'production-esm', fingerprintSha256: 'dist', workloadSha256: 'workload' },
};
const browser = {
  browser: 'chromium' as const,
  browserVersion: '152.0',
  engineVersion: '0.21.0',
  timestamp: '2026-01-01T00:00:00Z',
  clock: { resolutionMs: 0.001, crossOriginIsolated: true },
  prerelease: { value: false, source: 'detected' as const, evidence: 'test' },
};
const platformVersion = { major: 11, source: 'detected' as const, evidence: 'test' };
const libraries = [{ name: 'test arm', version: '1.0.0', resolvedFrom: '' }];

test('rejects a truncated rendering reference report despite successful cells on both backends', () => {
  const plan = resolveDomainPlan(args, 'rendering', false);
  const backends = ['webgl2', 'webgpu'] as const;
  const report: ReportData = {
    execution,
    plan: plan.meta,
    libraries,
    provenance: backends.map(backend => ({
      ...browser,
      backend,
      platformVersion,
      adapter: 'GPU',
      os: 'win32',
      headless: true,
      software: false,
      flags: [],
    })),
    results: resolveMatrixCells({ plan, backends }).map(spec => ({
      spec: { ...spec, rawSamples: true },
      status: 'ok',
      cpuMsMedian: 1,
      cpuMsP95: 1,
      cpuSamplesMs: [1],
      clock: browser.clock,
      frameMsMedian: null,
      frameMsP95: null,
      queueMsMedian: null,
      queueMsP95: null,
      structural: { drawCalls: 0, textureBinds: 0, bufferUploads: 0 },
    })),
  };
  expect(() => validateReference(report, 'rendering', execution, '0.21.0', undefined, false)).not.toThrow();
  expect(() =>
    validateReference({ ...report, results: report.results.slice(1) }, 'rendering', execution, '0.21.0', undefined, false),
  ).toThrow(/omitted 1 expected cell/);
});

test('distinguishes a recorded physics clock exclusion from a missing reference cell', () => {
  const plan = resolveDomainPlan(args, 'physics', false);
  const report: PhysicsReportData = {
    execution,
    plan: plan.meta,
    libraries,
    provenance: {
      ...browser,
      host: { platformVersion, cpu: 'CPU', cpuCount: 8, arch: 'x64', os: 'win32' },
      fixedDelta: 1 / 60,
      caveats: [],
    },
    results: resolvePhysicsMatrix(PHYSICS_ARMS, plan).map((spec, index) => ({
      spec: { ...spec, rawSamples: true },
      stepMsMedian: 1,
      stepMsP95: 1,
      stepSamplesMs: [1],
      stepsPerSample: 1,
      structural: { bodyCount: 1, contactCount: 0, jointCount: 0, rayHits: 0 },
      ...(index === 0 ? { status: 'unavailable', note: 'below the three clock ticks a median needs to resolve' } : { status: 'ok' }),
    })),
  };
  expect(() => validateReference(report, 'physics', execution, '0.21.0', undefined, false)).not.toThrow();
  expect(() =>
    validateReference({ ...report, results: report.results.slice(1) }, 'physics', execution, '0.21.0', undefined, false),
  ).toThrow(/omitted 1 expected cell/);
});

test('does not accept a duplicate result in place of a missing cell at the same report length', () => {
  const first = { engine: 'a' };
  const second = { engine: 'b' };
  expect(() => validateMatrix([{ spec: first }, { spec: first }], [first, second])).toThrow(/duplicate cell/);
});
