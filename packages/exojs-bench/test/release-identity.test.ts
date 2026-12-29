// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { acquireValidationLock, recoverValidationLock } from '../../../scripts/lib/validation-lock';
import { acquireBenchmarkLease, withBenchmarkLock } from '../src/shared/benchmarkLock';
import { assertReportExecution, executionIdentity, fingerprintProductionExecutable, readExecutionStamp } from '../src/shared/execution';

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'exojs-release-test-'));
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

test.each([
  ['missing', undefined],
  ['malformed', '{'],
  ['foreign', JSON.stringify({ pid: process.ppid, host: 'foreign.invalid', token: 'lease' })],
  ['wrong token', JSON.stringify({ pid: process.ppid, token: 'other' })],
  ['dead', JSON.stringify({ pid: process.ppid, token: 'lease' })],
  ['same process', JSON.stringify({ pid: process.pid, token: 'lease' })],
])('rejects inherited benchmark leases with a %s owner record', async (state, record) => {
  const path = join(root, 'bench.lock');
  vi.stubEnv('EXOJS_BENCHMARK_LEASE', 'lease');

  if (state === 'dead') {
    // An exited child's PID can be reused before either acquisition probes it.
    vi.spyOn(process, 'kill').mockImplementation(() => {
      throw Object.assign(new Error('No such process'), { code: 'ESRCH' });
    });
  }

  if (record !== undefined) {
    writeFileSync(path, record);
  }

  expect(() => acquireBenchmarkLease(path)).toThrow(/Invalid inherited/);
  await expect(withBenchmarkLock(async () => 42, path)).rejects.toThrow(/Invalid inherited/);
});

test('allows an inheriting child, excludes competitors and rejects the released token', () => {
  const path = join(root, 'bench.lock');
  vi.stubEnv('EXOJS_BENCHMARK_LEASE', undefined);
  const lease = acquireBenchmarkLease(path)!;
  const token = process.env['EXOJS_BENCHMARK_LEASE']!;

  try {
    execFileSync(process.execPath, [
      '--input-type=module',
      '-e',
      `
        import assert from 'node:assert/strict';
        const { acquireBenchmarkLease, withBenchmarkLock } = await import(process.argv[1]);
        const path = process.argv[2];
        assert.equal(acquireBenchmarkLease(path), null);
        assert.equal(await withBenchmarkLock(async () => 42, path), 42);
        delete process.env.EXOJS_BENCHMARK_LEASE;
        assert.throws(() => acquireBenchmarkLease(path), /already owns/);
        await assert.rejects(withBenchmarkLock(async () => 42, path), /already owns/);
      `,
      new URL('../src/shared/benchmarkLock.ts', import.meta.url).href,
      path,
    ]);
  } finally {
    lease.release();
  }

  expect(process.env['EXOJS_BENCHMARK_LEASE']).toBeUndefined();
  const next = acquireBenchmarkLease(path)!;
  const nextToken = process.env['EXOJS_BENCHMARK_LEASE'];

  try {
    expect(nextToken).toBeDefined();
    expect(nextToken).not.toBe(token);
    lease.release();
    expect(process.env['EXOJS_BENCHMARK_LEASE']).toBe(nextToken);
    vi.stubEnv('EXOJS_BENCHMARK_LEASE', token);
    expect(() => acquireBenchmarkLease(path)).toThrow(/Invalid inherited/);
  } finally {
    next.release();
  }
});

test('excludes a concurrent run and releases the lock after an ordinary failure', async () => {
  const path = join(root, 'bench.lock');
  await expect(
    withBenchmarkLock(async () => {
      await expect(withBenchmarkLock(async () => {}, path)).rejects.toThrow(/lease|owns/);
      expect(recoverValidationLock(path, 'benchmark')).toMatchObject({ recovered: false });

      throw new Error('measurement failed');
    }, path),
  ).rejects.toThrow('measurement failed');
  await expect(withBenchmarkLock(async () => 42, path)).resolves.toBe(42);
});

test('does not steal an abandoned lock, and allows deliberate recovery after cleanup', async () => {
  const path = join(root, 'bench.lock');
  await withBenchmarkLock(async retain => {
    retain();
  }, path);
  await expect(withBenchmarkLock(async () => {}, path)).rejects.toThrow(/already owns/);
  expect(recoverValidationLock(path, 'benchmark', () => false)).toEqual({ recovered: true });
  await expect(withBenchmarkLock(async () => 42, path)).resolves.toBe(42);
});

test('queues behind a live owner and acquires only after that owner releases', async () => {
  const path = join(root, 'bench.lock');
  const owner = acquireValidationLock(path, 'benchmark');
  const waiting = vi.fn(() => owner.release());

  try {
    await expect(withBenchmarkLock(async () => 42, path, { signal: new AbortController().signal, onWait: waiting })).resolves.toBe(42);
    expect(waiting).toHaveBeenCalledOnce();
  } finally {
    owner.release();
  }
});

test('can cancel lock waiting without releasing a live owner or reclaiming ambiguous evidence', async () => {
  const path = join(root, 'bench.lock');
  const owner = acquireValidationLock(path, 'benchmark');
  const controller = new AbortController();

  try {
    await expect(
      withBenchmarkLock(async () => 42, path, {
        signal: controller.signal,
        onWait: () => controller.abort(new Error('cancelled')),
      }),
    ).rejects.toThrow(/aborted|cancelled/i);
    expect(() => acquireValidationLock(path, 'benchmark')).toThrow(/already owns/);
  } finally {
    owner.release();
  }

  writeFileSync(path, '{incomplete');
  await expect(withBenchmarkLock(async () => 42, path, { signal: new AbortController().signal, onWait: vi.fn() })).rejects.toThrow(
    /already owns/,
  );
  expect(() => acquireValidationLock(path, 'benchmark')).toThrow(/already owns/);
});

test('records the Git tree and hashes executable files, rejecting mixed builds and legacy inputs', () => {
  // Git hooks export repository-specific variables that would redirect the fixture's Git commands.
  for (const key of Object.keys(process.env)) {
    if (key.startsWith('GIT_')) {
      vi.stubEnv(key, undefined);
    }
  }

  const git = (...args: string[]): string => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  git('init', '-q');
  writeFileSync(join(root, 'pnpm-lock.yaml'), 'lock\n');
  git('add', 'pnpm-lock.yaml');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'fixture');
  mkdirSync(join(root, 'dist/esm'), { recursive: true });
  mkdirSync(join(root, 'packages/exojs-bench/src'), { recursive: true });
  const entry = join(root, 'dist/esm/index.js');
  writeFileSync(entry, 'export const version = 1;');
  const first = readExecutionStamp(root, true);
  expect(first.source).toMatchObject({ commit: git('rev-parse', 'HEAD'), tree: git('rev-parse', 'HEAD^{tree}') });
  writeFileSync(`${entry}.map`, 'ignored');
  expect(readExecutionStamp(root, true).runtime).toEqual(first.runtime);
  writeFileSync(entry, 'export const version = 2;');
  expect(() => assertReportExecution(first, readExecutionStamp(root, true))).toThrow(/runtime identity changed/);
  expect(() => assertReportExecution(first, undefined)).toThrow(/unrecorded/);
  vi.stubEnv('EXOJS_BENCH_EXPECTED_EXECUTION', executionIdentity(first));
  expect(() => readExecutionStamp(root, true)).toThrow(/release supervisor and benchmark child see different/);
});

test('production tarball fingerprint matches checkout modules without requiring Git or workload files', () => {
  mkdirSync(join(root, 'dist/esm'), { recursive: true });
  const entry = join(root, 'dist/esm/index.js');
  writeFileSync(entry, 'export const value = 1;');
  const original = fingerprintProductionExecutable(root);
  writeFileSync(join(root, 'dist/esm/index.d.ts'), 'export declare const value: number;');
  writeFileSync(`${entry}.map`, 'source map');
  expect(fingerprintProductionExecutable(root)).toBe(original);
  writeFileSync(entry, 'export const value = 2;');
  expect(fingerprintProductionExecutable(root)).not.toBe(original);
});
