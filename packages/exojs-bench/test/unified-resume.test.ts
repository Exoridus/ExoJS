// @vitest-environment node
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { acquireBenchmark } from '../src/unified/acquire';
import { reportSession } from './unified-report.fixture';

const resources = vi.hoisted(() => ({
  lock: vi.fn(),
  read: vi.fn(),
  execution: vi.fn(),
  host: vi.fn(),
  build: vi.fn(),
  segment: vi.fn(),
  version: vi.fn(),
  hardware: vi.fn(),
}));

vi.mock('node:child_process', async importOriginal => ({ ...(await importOriginal<object>()), execFileSync: resources.hardware }));
vi.mock('../src/shared/benchmarkLock', () => ({ withBenchmarkLock: resources.lock }));
vi.mock('../src/shared/acquisition', () => ({ acquireSegment: resources.segment }));
vi.mock('../src/shared/host', () => ({ hostStamp: resources.host }));
vi.mock('../src/shared/viteServer', async importOriginal => ({
  ...(await importOriginal<object>()),
  readEngineVersion: resources.version,
}));
vi.mock('../src/shared/execution', async importOriginal => ({
  ...(await importOriginal<object>()),
  readExecutionStamp: resources.execution,
  assertProductionBuild: resources.build,
}));
vi.mock('../src/unified/evidence', async importOriginal => ({ ...(await importOriginal<object>()), readBenchmarkSession: resources.read }));

let directory: string;
beforeEach(() => {
  vi.resetAllMocks();
  directory = mkdtempSync(join(tmpdir(), 'unified-bench-resume-'));
  const session = reportSession();
  resources.execution.mockReturnValue(session.execution);
  resources.host.mockReturnValue(session.host);
  resources.version.mockReturnValue(session.engineVersion);
  resources.build.mockResolvedValue(undefined);
  resources.read.mockReturnValue(session);
  resources.lock.mockImplementation(async (run: () => Promise<unknown>) => run());
});

afterEach(() => {
  rmSync(directory, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

test('refreshes completed cells under ownership so queued resumptions do not repeat or erase accepted work', async () => {
  const latest = reportSession();
  const stale = { ...latest, attempts: latest.attempts.slice(0, 1) };
  let owned = false;
  resources.lock.mockImplementation(async (run: () => Promise<unknown>) => {
    expect(resources.read).not.toHaveBeenCalled();
    owned = true;

    return run();
  });
  resources.read.mockImplementation(() => {
    expect(owned).toBe(true);

    return latest;
  });
  const result = await acquireBenchmark(stale.plan, directory, stale);
  expect(result.attempts).toEqual(latest.attempts);
  expect(resources.segment).not.toHaveBeenCalled();
  expect(JSON.parse(readFileSync(join(directory, 'benchmark.json'), 'utf8')).attempts).toHaveLength(3);
});

test('cancellation while waiting for ownership leaves the existing checkpoint untouched', async () => {
  const session = reportSession();
  const checkpoint = JSON.stringify(session);
  const path = join(directory, 'benchmark.json');
  writeFileSync(path, checkpoint);
  resources.lock.mockRejectedValue(new Error('cancelled while queued'));
  await expect(acquireBenchmark(session.plan, directory, session)).rejects.toThrow('cancelled while queued');
  expect(readFileSync(path, 'utf8')).toBe(checkpoint);
  expect(resources.read).not.toHaveBeenCalled();
  expect(resources.segment).not.toHaveBeenCalled();
});

test('a concurrent plan change is rejected without replacing its checkpoint', async () => {
  const session = reportSession();
  const changed = { ...session, plan: { ...session.plan, hash: '0'.repeat(64) } };
  const checkpoint = JSON.stringify(changed);
  const path = join(directory, 'benchmark.json');
  writeFileSync(path, checkpoint);
  resources.read.mockReturnValue(changed);
  await expect(acquireBenchmark(session.plan, directory, session)).rejects.toThrow('saved plan or host changed');
  expect(readFileSync(path, 'utf8')).toBe(checkpoint);
  expect(resources.segment).not.toHaveBeenCalled();
});

test('default production diagnostics remain usable with dirty sources on a monitor-capable host', async () => {
  const session = reportSession();
  const execution = { ...session.execution, source: { ...session.execution.source, dirty: true } };
  resources.execution.mockReturnValue(execution);
  resources.hardware.mockReturnValue('Fixture GPU, 621.47, 2');
  resources.segment.mockResolvedValue([{ status: 'unverified', reason: 'diagnostic fixture' }]);
  const plan = { ...session.plan, settings: { ...session.plan.settings, smoke: false } };
  const result = await acquireBenchmark(plan, join(directory, 'dirty'));
  expect(result.plan.settings.monitored).toBe(false);
  expect(result.host).toEqual(session.host);
  expect(resources.build).toHaveBeenCalledWith(execution, session.engineVersion, true);
});

test('explicit monitored acquisition still rejects dirty sources before creating evidence', async () => {
  const session = reportSession();
  resources.execution.mockReturnValue({ ...session.execution, source: { ...session.execution.source, dirty: true } });
  resources.hardware.mockReturnValue('Fixture GPU, 621.47, 2');
  const plan = { ...session.plan, settings: { ...session.plan.settings, smoke: false, monitored: true } };
  await expect(acquireBenchmark(plan, join(directory, 'required'))).rejects.toThrow('Commit the harness');
  expect(resources.segment).not.toHaveBeenCalled();
  expect(resources.lock).not.toHaveBeenCalled();
});
