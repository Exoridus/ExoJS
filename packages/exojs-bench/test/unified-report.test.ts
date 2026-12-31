// @vitest-environment node
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { JSDOM } from 'jsdom';

import type { PhysicsCellSpec } from '../src/physics/PhysicsAdapter';
import type { AcquisitionAttempt, BenchmarkSession, PlannedCell } from '../src/unified/model';
import {
  analyzeUnifiedSession,
  compareUnifiedSessions,
  renderUnifiedHtml,
  renderUnifiedMarkdown,
  writeUnifiedReport,
} from '../src/unified/report';
import { reportSession } from './unified-report.fixture';

const changeResults = (
  session: BenchmarkSession,
  update: (
    result: NonNullable<BenchmarkSession['attempts'][number]['rendering']>['results'][number],
  ) => NonNullable<BenchmarkSession['attempts'][number]['rendering']>['results'][number],
): BenchmarkSession => ({
  ...session,
  attempts: session.attempts.map(attempt => ({
    ...attempt,
    rendering: { ...attempt.rendering!, results: attempt.rendering!.results.map(update) },
  })),
});

const changeAttemptBrowser = (attempt: AcquisitionAttempt, version: string): AcquisitionAttempt => ({
  ...attempt,
  rendering: { ...attempt.rendering!, provenance: attempt.rendering!.provenance.map(stamp => ({ ...stamp, browserVersion: version })) },
});

const changeAttemptDevice = (attempt: AcquisitionAttempt, adapter: string): AcquisitionAttempt => ({
  ...attempt,
  rendering: {
    ...attempt.rendering!,
    provenance: attempt.rendering!.provenance.map(stamp => ({ ...stamp, adapter })),
    results: attempt.rendering!.results.map(result => ({ ...result, renderer: { ...result.renderer!, adapter } })),
  },
});

describe('unified result analysis', () => {
  test('derives all views from raw observations without mutating their evidence', () => {
    const session = reportSession();
    const original = JSON.stringify(session);
    const analysis = analyzeUnifiedSession(session);

    expect(analysis.recordedCells).toBe(6);
    expect(analysis.cells).toHaveLength(2);
    expect(analysis.cells[0]?.runMedians).toHaveLength(3);
    expect(analysis.cells[0]).toMatchObject({ medianCpuMs: 2, medianP95Ms: 3, medianP99Ms: 3 });
    expect(analysis.observations[0]).toMatchObject({
      cpu: { count: 3, median: 2 },
      update: { median: 0.3 },
      submission: { median: 1.7 },
      gpu: { median: 0.3 },
      cadence: { median: 16.5 },
    });
    expect(analysis.comparisons[0]?.statistics).toMatchObject({ runs: 3, ratio: 2, status: 'INCONCLUSIVE' });
    expect(JSON.stringify(session)).toBe(original);
  });

  test('keeps failures and contamination while excluding them from accepted repetition summaries', () => {
    const session = reportSession();
    const failed = {
      ...session.attempts[0]!,
      id: 'failed-attempt',
      status: 'contaminated' as const,
      reason: 'Monitoring coverage interrupted.',
    };
    const analysis = analyzeUnifiedSession({ ...session, attempts: [failed, ...session.attempts] });

    expect(analysis.observations).toHaveLength(8);
    expect(analysis.observations[0]?.comparable).toBe(false);
    expect(analysis.cells[0]?.runMedians).toHaveLength(3);
    expect(analysis.cells[0]?.medianCpuMs).toBe(2);
    expect(renderUnifiedMarkdown({ ...session, attempts: [failed, ...session.attempts] })).toContain('Monitoring coverage interrupted.');
  });

  test('rejects duplicate completed acquisitions as extra independent runs', () => {
    const session = reportSession();
    const analysis = analyzeUnifiedSession({ ...session, attempts: [...session.attempts, { ...session.attempts[0]!, id: 'duplicate' }] });

    expect(analysis.cells[0]?.reasons.join(' ')).toContain('2 completed observations');
    expect(analysis.cells[0]?.medianCpuMs).toBeNull();
    expect(analysis.cells[0]?.runMedians).toHaveLength(0);
    expect(analysis.comparisons[0]?.statistics).toBeNull();
  });

  test.each(['host', 'execution'] as const)('does not pool a completed attempt with a different %s', field => {
    const session = reportSession();
    const first = session.attempts[0]!;
    const changed =
      field === 'host'
        ? { ...first, host: { ...first.host, cpu: 'Another CPU' } }
        : { ...first, execution: { ...first.execution, runtime: { ...first.execution.runtime, fingerprintSha256: '9'.repeat(64) } } };
    const analysis = analyzeUnifiedSession({ ...session, attempts: [changed, ...session.attempts.slice(1)] });

    expect(analysis.observations).toHaveLength(6);
    expect(analysis.observations[0]?.cpu?.median).toBe(2);
    expect(analysis.observations[0]?.summaryEligible).toBe(false);
    expect(analysis.cells.every(cell => cell.medianCpuMs === null)).toBe(true);
    expect(analysis.comparisons[0]?.statistics).toBeNull();
  });

  test.each(['browser', 'device', 'launch', 'dependency'] as const)(
    'does not pool completed repetitions with changed %s provenance',
    field => {
      const session = reportSession();
      const first = session.attempts[0]!;
      let changed: AcquisitionAttempt;

      if (field === 'browser') {
        changed = changeAttemptBrowser(first, 'different-browser');
      } else if (field === 'device') {
        changed = changeAttemptDevice(first, 'Different physical GPU');
      } else if (field === 'launch') {
        changed = {
          ...first,
          rendering: {
            ...first.rendering!,
            provenance: first.rendering!.provenance.map(stamp => ({ ...stamp, headless: !stamp.headless })),
          },
        };
      } else {
        changed = {
          ...first,
          rendering: {
            ...first.rendering!,
            libraries: first.rendering!.libraries.map(library => ({ ...library, version: 'different-version' })),
          },
        };
      }

      const analysis = analyzeUnifiedSession({ ...session, attempts: [changed, ...session.attempts.slice(1)] });

      expect(analysis.observations).toHaveLength(6);
      expect(analysis.cells.every(cell => cell.medianCpuMs === null)).toBe(true);
      expect(analysis.cells[0]?.reasons.join(' ')).toContain('no pooled summary');
      expect(analysis.comparisons[0]?.statistics).toBeNull();
    },
  );

  test('represents omitted or unsupported work explicitly rather than as zero-cost rows', () => {
    const session = reportSession();
    const partial = {
      ...session,
      attempts: session.attempts.slice(0, 2),
      plan: {
        ...session.plan,
        unsupported: [
          {
            domain: 'rendering' as const,
            scenario: 'dirty-10',
            engine: 'phaser',
            backend: 'webgpu' as const,
            reason: 'No WebGPU backend.',
          },
        ],
      },
    };
    const analysis = analyzeUnifiedSession(partial);

    expect(analysis.missingCells).toBe(2);
    expect(analysis.observations.filter(row => row.status === 'missing').every(row => row.cpu === null)).toBe(true);
    expect(analysis.comparisons[0]?.statistics).toBeNull();
    expect(renderUnifiedHtml(partial)).toContain('No WebGPU backend.');
  });

  test('does not label cadence values as GPU execution', () => {
    const session = changeResults(reportSession(), result => ({ ...result, frameTimeSource: 'raf-cadence' }));

    expect(analyzeUnifiedSession(session).observations.every(row => row.gpu === null)).toBe(true);
    expect(analyzeUnifiedSession(session).observations[0]?.cadence?.median).toBe(16.5);
  });

  test('keeps CPU observations comparable when a GPU timer falls back to cadence', () => {
    const cadence = changeResults(reportSession(), result => ({
      ...result,
      frameTimeSource: 'raf-cadence',
      telemetry: {
        ...result.telemetry!,
        frameTimeSource: 'raf-cadence',
        gpu: {
          frameMs: [],
          queueMs: [],
          timing: {
            source: 'none',
            status: 'unavailable',
            attemptedFrames: 0,
            validFrames: 0,
            invalidFrames: 0,
            unresolvedFrames: 0,
            skippedFrames: 0,
          },
        },
      },
    }));
    const contradictory = changeResults(cadence, result => ({
      ...result,
      telemetry: { ...result.telemetry!, gpu: { ...result.telemetry!.gpu, frameMs: [0.2] } },
    }));

    expect(analyzeUnifiedSession(cadence).observations[0]).toMatchObject({ comparable: true, gpu: null, cadence: { median: 16.5 } });
    expect(analyzeUnifiedSession(contradictory).observations[0]).toMatchObject({ comparable: false, gpu: null });
  });

  test('retains query coverage and rejects disagreeing GPU source labels', () => {
    const partial = changeResults(reportSession(), result => ({
      ...result,
      telemetry: {
        ...result.telemetry!,
        gpu: {
          ...result.telemetry!.gpu,
          frameMs: [0.2, 0.3],
          timing: { ...result.telemetry!.gpu.timing!, status: 'partial', validFrames: 2, unresolvedFrames: 1 },
        },
      },
    }));
    const mismatched = changeResults(partial, result => ({
      ...result,
      telemetry: { ...result.telemetry!, gpu: { ...result.telemetry!.gpu, timing: { ...result.telemetry!.gpu.timing!, source: 'none' } } },
    }));

    expect(analyzeUnifiedSession(partial).observations[0]?.gpuTiming).toMatchObject({ validFrames: 2, unresolvedFrames: 1 });
    expect(renderUnifiedHtml(partial)).toContain('2/3 GPU queries: partial');
    expect(analyzeUnifiedSession(mismatched).observations.every(row => row.gpu === null)).toBe(true);
  });

  test('does not silently choose one of two contradictory raw CPU windows', () => {
    const session = changeResults(reportSession(), result => ({ ...result, cpuSamplesMs: [100, 200, 300] }));
    const original = JSON.stringify(session);
    const analysis = analyzeUnifiedSession(session);

    expect(analysis.observations[0]?.cpu).toBeNull();
    expect(analysis.observations[0]?.reasons).toContain('The two recorded raw CPU distributions disagree.');
    expect(analysis.cells[0]?.medianCpuMs).toBeNull();
    expect(JSON.stringify(session)).toBe(original);
  });

  test('preserves invalid distributions as diagnostic failures without silently deleting unfavorable samples', () => {
    const session = changeResults(reportSession(), result => ({ ...result, telemetry: { ...result.telemetry!, cpuMs: [1, -2, 100] } }));
    const analysis = analyzeUnifiedSession(session);

    expect(analysis.observations[0]?.cpu).toBeNull();
    expect(analysis.observations[0]?.reasons).toContain('CPU contains invalid samples.');
    expect(analysis.comparisons[0]?.statistics).toBeNull();
    expect(session.attempts[0]?.rendering?.results[0]?.telemetry?.cpuMs).toEqual([1, -2, 100]);
  });

  test('withholds ratios when sampling or warmup is incomplete', () => {
    const short = changeResults(reportSession(), result => ({ ...result, telemetry: { ...result.telemetry!, cpuMs: [1, 2] } }));
    const cold = changeResults(reportSession(), result => ({
      ...result,
      telemetry: { ...result.telemetry!, warmup: { ...result.telemetry!.warmup, completedFrames: 0 } },
    }));

    expect(analyzeUnifiedSession(short).comparisons[0]?.statistics).toBeNull();
    expect(analyzeUnifiedSession(cold).comparisons[0]?.statistics).toBeNull();
  });

  test('refuses physical comparisons for software and mismatched execution identities', () => {
    const session = reportSession();
    const software = { ...session, plan: { ...session.plan, settings: { ...session.plan.settings, software: true } } };
    expect(analyzeUnifiedSession(software).comparisons[0]?.statistics).toBeNull();
    const changed = { ...session, execution: { ...session.execution, source: { ...session.execution.source, commit: '9'.repeat(40) } } };
    expect(analyzeUnifiedSession(changed).comparisons[0]?.statistics).toBeNull();
  });

  test('rejects results outside the declared plan', () => {
    const session = changeResults(reportSession(), result => ({ ...result, spec: { ...result.spec, nodeCount: 777 } }));

    expect(() => analyzeUnifiedSession(session)).toThrow('outside its declared acquisition plan');
  });
});

describe('comparison of saved campaigns', () => {
  test('uses descriptive unpaired version ratios without asserting paired significance', () => {
    const baseline = reportSession();
    const execution = {
      ...baseline.execution,
      source: { ...baseline.execution.source, commit: '9'.repeat(40), tree: '8'.repeat(40) },
      runtime: { ...baseline.execution.runtime, fingerprintSha256: '7'.repeat(64), revision: '9'.repeat(40), tree: '8'.repeat(40) },
    };
    const current = { ...baseline, execution, attempts: baseline.attempts.map(attempt => ({ ...attempt, execution })) };
    const result = compareUnifiedSessions(baseline, current);

    expect(result.inference).toBe('descriptive-unpaired');
    expect(result.automaticGate).toBe(false);
    expect(result.cells[0]?.ratio).toBe(1);
    expect(result.cells[0]).not.toHaveProperty('signTestP');
    expect(result.baseline.execution).toEqual(baseline.execution);
    expect(result.current.execution).toEqual(current.execution);
    expect(result.cells[0]?.currentAttemptIds).toEqual(current.attempts.map(attempt => attempt.id));
  });

  test.each(['failed', 'contaminated', 'interrupted'] as const)(
    'keeps %s foreign-browser evidence without rejecting a valid replacement',
    status => {
      const baseline = reportSession();
      const failed = {
        ...changeAttemptBrowser(baseline.attempts[0]!, 'foreign-browser'),
        id: `${status}-attempt`,
        status,
        reason: 'Rejected attempt.',
      };
      const current = { ...baseline, attempts: [failed, ...baseline.attempts] };
      const analysis = analyzeUnifiedSession(current);
      const comparison = compareUnifiedSessions(baseline, current);

      expect(analysis.observations).toHaveLength(8);
      expect(analysis.cells[0]?.medianCpuMs).toBe(2);
      expect(comparison.cells.every(cell => cell.ratio === 1)).toBe(true);
      expect(comparison.current.attempts[0]?.id).toBe(failed.id);
      expect(comparison.cells[0]?.currentAttemptIds).not.toContain(failed.id);
    },
  );

  test('does not compare different observed devices even when a host declaration is unchanged', () => {
    const baseline = reportSession();
    const current = { ...baseline, attempts: baseline.attempts.map(attempt => changeAttemptDevice(attempt, 'Different GPU')) };
    const comparison = compareUnifiedSessions(baseline, current);

    expect(analyzeUnifiedSession(current).cells[0]?.medianCpuMs).toBe(2);
    expect(comparison.cells.every(cell => cell.ratio === null)).toBe(true);
    expect(comparison.cells[0]?.reasons).toContain('Observed hardware identities are incompatible.');
  });

  test('binds executable fingerprints to the measured runtime rather than the harness commit', () => {
    const baseline = reportSession();
    const changedHarness = {
      ...baseline.execution,
      source: { ...baseline.execution.source, commit: '9'.repeat(40) },
      runtime: { ...baseline.execution.runtime, fingerprintSha256: '8'.repeat(64) },
    };
    const inconsistent = {
      ...baseline,
      execution: changedHarness,
      attempts: baseline.attempts.map(attempt => ({ ...attempt, execution: changedHarness })),
    };
    const changedRuntime = {
      ...baseline.execution,
      runtime: { ...baseline.execution.runtime, fingerprintSha256: '8'.repeat(64), revision: '7'.repeat(40), tree: '6'.repeat(40) },
    };
    const valid = {
      ...baseline,
      execution: changedRuntime,
      attempts: baseline.attempts.map(attempt => ({ ...attempt, execution: changedRuntime })),
    };

    expect(compareUnifiedSessions(baseline, inconsistent).cells.every(cell => cell.ratio === null)).toBe(true);
    expect(compareUnifiedSessions(baseline, valid).cells.every(cell => cell.ratio === 1)).toBe(true);
  });

  test('checks measured viewport equivalence between saved campaigns', () => {
    const baseline = reportSession();
    const current = changeResults(baseline, result => ({
      ...result,
      telemetry: { ...result.telemetry!, viewport: { ...result.telemetry!.viewport, width: 2560 } },
    }));

    expect(compareUnifiedSessions(baseline, current).cells.every(cell => cell.ratio === null)).toBe(true);
  });

  test('rejects changed per-cell acquisition identities', () => {
    const baseline = reportSession();
    const current = {
      ...baseline,
      plan: { ...baseline.plan, cells: baseline.plan.cells.map(cell => ({ ...cell, workloadHash: 'changed-capture-setting' })) },
    };

    expect(compareUnifiedSessions(baseline, current).cells.every(cell => cell.ratio === null)).toBe(true);
  });

  test.each(['workloadSha256', 'kind'] as const)('rejects incompatible %s', field => {
    const baseline = reportSession();
    const current = {
      ...baseline,
      execution: {
        ...baseline.execution,
        runtime: { ...baseline.execution.runtime, [field]: field === 'kind' ? ('vite-source' as const) : '9'.repeat(64) },
      },
    };

    expect(compareUnifiedSessions(baseline, current).cells.every(cell => cell.ratio === null)).toBe(true);
  });
});

describe('offline artifacts', () => {
  test('recalculates evidence policy and retains observation-level provenance', () => {
    const session = { ...reportSession(), qualification: { status: 'qualified' as const, blockers: [], missingCellIds: [] } };
    const row = analyzeUnifiedSession(session).observations[0]!;

    expect(renderUnifiedHtml(session)).toContain('Evidence policy: blocked');
    expect(renderUnifiedMarkdown(session)).toContain('Evidence policy: **blocked**');
    expect(row.provenance).toMatchObject({
      execution: session.execution,
      host: session.host,
      evidence: session.attempts[0]!.evidence,
      renderer: { backend: 'webgl2', adapter: 'Fixture hardware adapter' },
    });
    expect(row.provenance?.browser).toMatchObject({ browserVersion: 'fixture-1' });
  });
  test('does not rewrite the acquisition and escapes report content', () => {
    const out = mkdtempSync(join(tmpdir(), 'exojs-unified-report-'));
    const session = {
      ...reportSession(),
      qualification: { status: 'blocked' as const, blockers: ['<script>alert("unsafe")</script>'], missingCellIds: [] },
    };
    const original = `${JSON.stringify(session)}\n`;

    try {
      writeFileSync(join(out, 'benchmark.json'), original);
      writeUnifiedReport(session, out, reportSession());
      expect(readFileSync(join(out, 'benchmark.json'), 'utf8')).toBe(original);
      const html = readFileSync(join(out, 'report.html'), 'utf8');
      expect(html).toContain('&lt;script&gt;');
      expect(html).not.toContain('<script>alert');
      expect(html).toContain('data-filter="domain"');
      expect(html).toContain('aria-live="polite"');
      expect(readFileSync(join(out, 'summary.md'), 'utf8')).toContain('CPU median / p95 / p99');
      expect(JSON.parse(readFileSync(join(out, 'regression.json'), 'utf8')).inference).toBe('descriptive-unpaired');
      expect(readFileSync(join(out, 'observations.csv'), 'utf8')).toContain('cpuP99Ms');
      writeUnifiedReport(session, out, undefined, join(out, '..', 'original evidence', 'benchmark.json'));
      expect(readFileSync(join(out, 'report.html'), 'utf8')).toContain('href="../original%20evidence/benchmark.json"');
      expect(existsSync(join(out, 'regression.json'))).toBe(false);
      expect(readFileSync(join(out, 'benchmark.json'), 'utf8')).toBe(original);
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  });
});

describe('measurement-domain boundaries', () => {
  test('uses the same evidence model for physics without manufacturing GPU metrics', () => {
    const source = reportSession();
    const { rendering: _rendering, ...attempt } = source.attempts[0]!;
    const spec: PhysicsCellSpec = {
      engine: 'exojs-physics',
      config: 'native',
      archetype: 'many-dynamic',
      bodyCount: 800,
      warmupSteps: 30,
      timedSteps: 24,
      rawSamples: true,
    };
    const cell: PlannedCell = {
      id: 'physics-cell',
      workloadHash: 'physics-workload',
      repetition: 0,
      domain: 'physics',
      engine: spec.engine,
      config: spec.config,
      scenario: spec.archetype,
      load: spec.bodyCount,
      unit: 'bodies',
      backend: 'cpu',
      instrumentation: 'timing',
      spec,
    };
    const session: BenchmarkSession = {
      ...source,
      plan: { ...source.plan, cells: [cell] },
      attempts: [
        {
          ...attempt,
          domain: 'physics',
          cellIds: [cell.id],
          physics: {
            results: [
              {
                spec,
                status: 'ok',
                stepSamplesMs: [0.1, 0.2, 0.3],
                stepMsMedian: 0.2,
                stepMsP95: 0.3,
                stepsPerSample: 8,
                structural: { bodyCount: 800, contactCount: 10, jointCount: 0, rayHits: 0 },
              },
            ],
            libraries: [{ name: '@codexo/exojs/physics/2d', version: source.engineVersion, resolvedFrom: 'fixture' }],
            provenance: {
              browser: 'chromium',
              browserVersion: 'fixture-1',
              engineVersion: source.engineVersion,
              timestamp: source.createdAt,
              fixedDelta: 1 / 60,
              clock: { resolutionMs: 0.005, crossOriginIsolated: true },
              caveats: [],
              prerelease: { value: false, source: 'declared', evidence: 'fixture' },
              host: {
                cpu: source.host.cpu,
                cpuCount: 8,
                os: source.host.os,
                arch: 'x64',
                platformVersion: { major: 6, source: 'declared', evidence: 'fixture' },
              },
            },
          },
        },
      ],
    };
    const analysis = analyzeUnifiedSession(session);

    expect(analysis.observations[0]).toMatchObject({
      cpu: { median: 0.2 },
      gpu: null,
      submission: null,
      frameSource: 'unavailable',
      comparable: true,
    });
    expect(renderUnifiedHtml(session)).toContain('800 bodies');
  });

  test('withholds ratios when recorded CPU durations are below clock resolution policy', () => {
    const session = changeResults(reportSession(), result => ({ ...result, clock: { resolutionMs: 1, crossOriginIsolated: true } }));

    expect(analyzeUnifiedSession(session).comparisons[0]?.statistics).toBeNull();
  });
});

describe('interactive report behavior', () => {
  test('filters by engine, shows the empty state and resets without dropping observations', async () => {
    const dom = new JSDOM(renderUnifiedHtml(reportSession()), { runScripts: 'dangerously' });

    try {
      const { document, Event } = dom.window;
      const engine = document.querySelector<HTMLSelectElement>('[data-filter=engine]')!;
      const search = document.querySelector<HTMLInputElement>('#search')!;
      const visible = () => [...document.querySelectorAll<HTMLTableRowElement>('[data-observation]')].filter(row => !row.hidden);
      engine.value = 'exojs';
      engine.dispatchEvent(new Event('input', { bubbles: true }));
      expect(visible()).toHaveLength(3);
      search.value = 'unmeasured-scene';
      search.dispatchEvent(new Event('input', { bubbles: true }));
      expect(visible()).toHaveLength(0);
      expect(document.querySelector<HTMLElement>('#no-results')!.hidden).toBe(false);
      document.querySelector<HTMLFormElement>('form')!.reset();
      await new Promise(resolve => dom.window.setTimeout(resolve, 0));
      expect(visible()).toHaveLength(6);
      expect(document.querySelector('#visible-count')!.textContent).toBe('6 of 6 observations shown');
      expect(document.querySelectorAll('[data-observation]')).toHaveLength(6);
    } finally {
      dom.window.close();
    }
  });
});
