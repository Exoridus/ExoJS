// @vitest-environment node
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { CellResult } from '../src/rendering/EngineAdapter';
import {
  assertBenchmarkSession,
  attemptReceipt,
  missingCells,
  readBenchmarkSession,
  validateUnifiedEvidence,
} from '../src/unified/evidence';
import type { AcquisitionAttempt, BenchmarkSession } from '../src/unified/model';
import { parseBenchmarkOptions } from '../src/unified/options';
import { buildAcquisitionPlan } from '../src/unified/plan';

const execution = {
  source: {
    commit: 'a'.repeat(40),
    tree: 'b'.repeat(40),
    dirty: false,
    trackedDiffSha256: 'c'.repeat(64),
    workspaceLockSha256: 'd'.repeat(64),
  },
  runtime: {
    kind: 'production-esm' as const,
    fingerprintSha256: 'e'.repeat(64),
    workloadSha256: 'f'.repeat(64),
    revision: 'aaaaaaa',
    tree: 'b'.repeat(40),
  },
};
const host = {
  os: 'linux 6.8',
  cpu: 'Fixture CPU',
  logicalCpus: 8,
  totalMemoryBytes: 16_000_000_000,
  machine: 'fixture',
  nodeVersion: 'v24.0.0',
  driver: 'Fixture GPU: NVIDIA 621.47',
  power: 'AC',
  background: 'UNVERIFIED',
};
const timestamp = '2026-12-08T10:00:00.000Z';

const fixture = (): BenchmarkSession => {
  const plan = buildAcquisitionPlan(parseBenchmarkOptions(['--smoke', '--domain=rendering', '--scenario=static-heavy']).settings);
  const cell = plan.cells[0]!;

  if (cell.domain !== 'rendering') {
    throw new Error('fixture requires rendering');
  }

  const result: CellResult = {
    spec: cell.spec,
    status: 'ok',
    cpuMsMedian: 1,
    cpuMsP95: 1,
    cpuSamplesMs: [1, 1, 1, 1, 1],
    frameMsMedian: 1,
    frameMsP95: 1,
    queueMsMedian: null,
    queueMsP95: null,
    structural: { drawCalls: 2, textureBinds: 1, bufferUploads: 1 },
    clock: { resolutionMs: 0.005, crossOriginIsolated: true },
    renderer: { backend: 'webgl2', adapter: 'Fixture GPU' },
  };
  const attempt: AcquisitionAttempt = {
    id: 'attempt-1',
    repetition: 0,
    domain: 'rendering',
    cellIds: [cell.id],
    startedAt: timestamp,
    finishedAt: timestamp,
    status: 'unverified',
    reason: null,
    execution,
    host,
    rendering: {
      results: [result],
      libraries: [{ name: '@codexo/exojs', version: '0.21.0', resolvedFrom: 'fixture' }],
      provenance: [
        {
          backend: 'webgl2',
          adapter: 'Fixture GPU',
          browser: 'chromium',
          browserVersion: '158.0.0',
          os: 'linux 6.8',
          platformVersion: { major: 6, source: 'declared', evidence: 'fixture' },
          prerelease: { value: false, source: 'declared', evidence: 'fixture' },
          flags: [],
          headless: true,
          software: false,
          clock: { resolutionMs: 0.005, crossOriginIsolated: true },
          engineVersion: '0.21.0',
          timestamp,
        },
      ],
    },
    evidence: { path: 'attempt-1', resultSha256: 'a'.repeat(64), receiptSha256: 'a'.repeat(64) },
  };

  return {
    schemaVersion: 1,
    kind: 'exojs-benchmark',
    createdAt: timestamp,
    updatedAt: timestamp,
    engineVersion: '0.21.0',
    execution,
    host,
    plan,
    attempts: [attempt],
    qualification: { status: 'blocked', blockers: [], missingCellIds: [] },
  };
};

const digest = (text: string): string => createHash('sha256').update(text).digest('hex');
let directory: string;
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'unified-bench-test-'));
});
afterEach(() => {
  rmSync(directory, { recursive: true, force: true });
});

const persist = (session: BenchmarkSession): string => {
  const attempts = session.attempts.map(attempt => {
    const path = join(directory, attempt.evidence.path);
    mkdirSync(path, { recursive: true });
    const raw = JSON.stringify({
      id: attempt.id,
      repetition: attempt.repetition,
      domain: attempt.domain,
      cellIds: attempt.cellIds,
      startedAt: attempt.startedAt,
      finishedAt: attempt.finishedAt,
      reason: attempt.reason,
      execution: attempt.execution,
      host: attempt.host,
      rendering: attempt.rendering,
      physics: attempt.physics,
      cpuProfiles: attempt.cpuProfiles,
    });
    writeFileSync(join(path, 'result.json'), raw);
    const completed = { ...attempt, evidence: { ...attempt.evidence, resultSha256: digest(raw) } };
    const receipt = JSON.stringify(attemptReceipt(completed));
    writeFileSync(join(path, 'attempt.json'), receipt);

    return { ...completed, evidence: { ...completed.evidence, receiptSha256: digest(receipt) } };
  });
  const path = join(directory, 'benchmark.json');
  writeFileSync(path, JSON.stringify({ ...session, attempts }));

  return path;
};

describe('unified evidence compatibility and integrity', () => {
  test('accepts a complete schema and reuses a completed diagnostic cell', () => {
    const session = fixture();
    expect(() => assertBenchmarkSession(session)).not.toThrow();
    expect(missingCells(session)).toHaveLength(0);
    expect(missingCells(session, session.plan.cells, true)).toHaveLength(1);
  });

  test.each(['failed', 'contaminated', 'interrupted'] as const)('never reuses a %s attempt', status => {
    const session = fixture();
    const attempts = [{ ...session.attempts[0]!, status }];
    expect(missingCells({ ...session, attempts })).toHaveLength(1);
  });

  test('invalid cells alone are reselected; failed observations remain preserved', () => {
    const session = fixture();
    const bad = { ...session.attempts[0]!, id: 'failed-observation', status: 'failed' as const, reason: 'browser initialization' };
    const attempts = [bad, ...session.attempts];
    expect(missingCells({ ...session, attempts })).toHaveLength(0);
    expect(attempts).toHaveLength(2);
    expect(attempts[0]!.reason).toBe('browser initialization');
  });

  test('source, lockfile, executable and hardware changes invalidate reuse', () => {
    const session = fixture();

    for (const changed of [
      { ...execution, source: { ...execution.source, commit: '1'.repeat(40) } },
      { ...execution, source: { ...execution.source, workspaceLockSha256: '1'.repeat(64) } },
      { ...execution, runtime: { ...execution.runtime, fingerprintSha256: '1'.repeat(64) } },
      { ...execution, runtime: { ...execution.runtime, workloadSha256: '1'.repeat(64) } },
    ]) {
      expect(missingCells({ ...session, execution: changed })).toHaveLength(1);
    }

    expect(missingCells({ ...session, host: { ...host, driver: 'other driver' } })).toHaveLength(1);
  });

  test('retains exceeded budgets instead of retrying until favorable', () => {
    const session = fixture();
    const attempt = session.attempts[0]!;
    const result = { ...attempt.rendering!.results[0]!, status: 'exceeded' as const, note: 'frame budget exceeded' };
    expect(missingCells({ ...session, attempts: [{ ...attempt, rendering: { ...attempt.rendering!, results: [result] } }] })).toHaveLength(
      0,
    );
  });

  test('requires actual finite raw samples and unique result identity', () => {
    const session = fixture();
    const attempt = session.attempts[0]!;
    const result = attempt.rendering!.results[0]!;

    for (const results of [[{ ...result, cpuSamplesMs: [] }], [{ ...result, cpuSamplesMs: [Number.NaN] }], [result, result]]) {
      expect(missingCells({ ...session, attempts: [{ ...attempt, rendering: { ...attempt.rendering!, results } }] })).toHaveLength(1);
    }
  });

  test('a forged qualified label never qualifies software smoke evidence', () => {
    const session = { ...fixture(), qualification: { status: 'qualified' as const, blockers: [], missingCellIds: [] } };
    const result = validateUnifiedEvidence(session);
    expect(result.status).toBe('blocked');
    expect(result.missingCellIds.length).toBeGreaterThan(0);
    expect(result.blockers.join(' ')).toMatch(/diagnostic|hardware/i);
  });

  test('reads preserved raw results without trusting duplicated summary values', () => {
    const session = fixture();
    const path = persist(session);
    expect(readBenchmarkSession(path).attempts).toHaveLength(1);
    const changed = JSON.parse(readFileSync(path, 'utf8'));
    changed.attempts[0].rendering.results[0].cpuMsMedian = 0.0001;
    writeFileSync(path, JSON.stringify(changed));
    expect(() => readBenchmarkSession(path)).toThrow(/observations differ/);
  });

  test('a changed or missing raw evidence file is an integrity failure', () => {
    const path = persist(fixture());
    writeFileSync(join(directory, 'attempt-1/result.json'), '{}');
    expect(() => readBenchmarkSession(path)).toThrow(/digest mismatch/);
  });

  test('preserves portable command logs and rejects process failures even with internally matching hashes', () => {
    const session = fixture();
    const original = session.attempts[0]!;
    const command = JSON.stringify({ status: 1, signal: null, durationMs: 200, logPath: 'command.log' });
    const log = 'original browser initialization failure\n';
    mkdirSync(join(directory, 'attempt-1'));
    writeFileSync(join(directory, 'attempt-1/command.json'), command);
    writeFileSync(join(directory, 'attempt-1/command.log'), log);
    const path = persist({
      ...session,
      attempts: [{ ...original, evidence: { ...original.evidence, commandSha256: digest(command), logSha256: digest(log) } }],
    });
    expect(() => readBenchmarkSession(path)).toThrow(/successful process completion/);
    expect(readFileSync(join(directory, 'attempt-1/command.log'), 'utf8')).toBe(log);
  });

  test.each(['status', 'reason', 'repetition', 'domain', 'startedAt'] as const)(
    'rejects a relabeled %s without rewriting preserved receipts',
    field => {
      const path = persist(fixture());
      const changed = JSON.parse(readFileSync(path, 'utf8'));
      const replacements = {
        status: 'accepted',
        reason: 'replacement',
        repetition: 1,
        domain: 'physics',
        startedAt: '2026-12-08T09:00:00.000Z',
      };
      changed.attempts[0][field] = replacements[field];
      writeFileSync(path, JSON.stringify(changed));
      expect(() => readBenchmarkSession(path)).toThrow(/receipt|envelope|repetition or domain/);
    },
  );

  test.each(['result.json', 'attempt.json'])('rejects a file-level %s symlink escaping the bundle even when its digest matches', file => {
    const path = persist(fixture());
    const artifact = join(directory, 'attempt-1', file);
    const external = mkdtempSync(join(tmpdir(), 'unified-bench-external-'));

    try {
      writeFileSync(join(external, file), readFileSync(artifact));
      rmSync(artifact);
      symlinkSync(join(external, file), artifact);
      expect(() => readBenchmarkSession(path)).toThrow(/escapes/);
    } finally {
      rmSync(external, { recursive: true, force: true });
    }
  });

  test('budget exits alone never qualify required engine/repetition arms', () => {
    const session = fixture();
    const original = session.attempts[0]!;
    const result = { ...original.rendering!.results[0]!, status: 'exceeded' as const, note: 'frame budget exceeded' };
    const attempts = [{ ...original, status: 'accepted' as const, rendering: { ...original.rendering!, results: [result] } }];
    expect(validateUnifiedEvidence({ ...session, attempts }).blockers).toContainEqual(
      expect.stringContaining('No successful qualified cell for required arm rendering/exojs/webgl2/0'),
    );
  });

  test('accepted evidence with unidentified installed libraries cannot qualify', () => {
    const session = fixture();
    const original = session.attempts[0]!;
    const attempts = [
      {
        ...original,
        status: 'accepted' as const,
        rendering: { ...original.rendering!, libraries: [{ name: 'engine', version: 'unknown', resolvedFrom: 'fixture' }] },
      },
    ];
    expect(validateUnifiedEvidence({ ...session, attempts }).blockers).toContainEqual(
      expect.stringContaining('unresolved dependency versions'),
    );
  });

  test('schema rejects missing runtime, malformed settings, duplicate cells and attempts', () => {
    const session = fixture();
    const cases = [
      { ...session, execution: {} },
      { ...session, plan: { ...session.plan, settings: {} } },
      {
        ...session,
        plan: {
          ...session.plan,
          settings: { ...session.plan.settings, loadPolicy: { ...session.plan.settings.loadPolicy, idle: { cpu: -1, gpu: 10 } } },
        },
      },
      { ...session, plan: { ...session.plan, cells: [...session.plan.cells, ...session.plan.cells] } },
      { ...session, attempts: [...session.attempts, ...session.attempts] },
      { ...session, attempts: [{ ...session.attempts[0]!, rendering: { results: 'not-an-array' } }] },
    ];

    for (const candidate of cases) {
      expect(() => assertBenchmarkSession(candidate)).toThrow();
    }
  });

  test('prevents evidence bundle path traversal', () => {
    const session = fixture();
    const path = persist(session);
    const changed = JSON.parse(readFileSync(path, 'utf8'));
    changed.attempts[0].evidence.path = '..';
    writeFileSync(path, JSON.stringify(changed));
    expect(() => readBenchmarkSession(path)).toThrow(/escapes/);
  });
});

describe('preserved load qualification', () => {
  const rows = () =>
    Array.from({ length: 19 }, (_, second) => ({
      phase: second <= 15 ? 'preflight' : 'measurement',
      time: second * 1000,
      at: new Date(Date.parse(timestamp) + second * 1000).toISOString(),
      cpu: 3,
      gpu: { percent: 2, model: 'Fixture GPU', driver: '621.47' },
    }));

  const save = (samples: ReturnType<typeof rows>): string => {
    const session = fixture();
    const events = [
      ...samples.slice(0, 16),
      { phase: 'started', time: 16000, at: new Date(Date.parse(timestamp) + 16000).toISOString() },
      ...samples.slice(16),
      { phase: 'finished', time: 19000, at: new Date(Date.parse(timestamp) + 19000).toISOString(), issue: null },
    ];
    const load = `${events.map(event => JSON.stringify(event)).join('\n')}\n`;
    mkdirSync(join(directory, 'attempt-1'), { recursive: true });
    writeFileSync(join(directory, 'attempt-1/load.jsonl'), load);
    const original = session.attempts[0]!;

    return persist({
      ...session,
      attempts: [
        {
          ...original,
          status: 'accepted',
          startedAt: new Date(Date.parse(timestamp) + 16000).toISOString(),
          finishedAt: new Date(Date.parse(timestamp) + 18000).toISOString(),
          evidence: { ...original.evidence, loadSha256: digest(load) },
        },
      ],
    });
  };

  test('replays a continuous idle and measurement window before accepting its receipt', () => {
    expect(readBenchmarkSession(save(rows())).attempts[0]!.status).toBe('accepted');
  });

  test.each(['missing-cpu', 'invalid-gpu', 'changed-driver', 'clock-gap', 'missing-idle'] as const)(
    'rejects %s even with updated artifact digests',
    defect => {
      const samples = rows();

      switch (defect) {
        case 'missing-cpu':
          samples[17]!.cpu = Number.NaN;
          break;
        case 'invalid-gpu':
          samples[17]!.gpu.percent = -1;
          break;
        case 'changed-driver':
          samples[17]!.gpu.driver = 'other';
          break;
        case 'clock-gap':
          samples[17]!.time += 4000;
          break;
        case 'missing-idle':
          samples.splice(0, 3);
          break;
      }

      expect(() => readBenchmarkSession(save(samples))).toThrow(/load|idle|monitoring|GPU or driver/);
    },
  );
});
