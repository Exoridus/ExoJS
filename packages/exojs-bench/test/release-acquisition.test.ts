// @vitest-environment node
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { acquireSegment, type LoadPolicy } from '../src/release/acquisition';
import { loadClock, type LoadSample, MeasurementCoverage, parseNvidiaReading, waitForIdle } from '../src/release/loadGuard';

const policy: LoadPolicy = {
  stabilityMs: 10_000,
  idle: { cpu: 10, gpu: 10 },
  idleTimeoutMs: null,
  measurement: 'coverage-only',
  retries: 1,
};
const gpu = { model: 'NVIDIA GeForce RTX 5070 Ti', driver: '621.47', percent: 2 };

const monitor = () => {
  const listeners = new Set<(sample: LoadSample) => void>();

  return {
    listeners,
    subscribe: (listener: (sample: LoadSample) => void) => {
      listeners.add(listener);

      return (): void => {
        listeners.delete(listener);
      };
    },
    emit(cpu: number | null = 3, gpuPercent = gpu.percent) {
      for (const listener of listeners) {
        listener({ ...loadClock(), cpu, gpu: { ...gpu, percent: gpuPercent } });
      }
    },
  };
};

let out: string;
beforeEach(() => {
  vi.useFakeTimers();
  out = mkdtempSync(join(tmpdir(), 'exojs-bench-segment-'));
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  rmSync(out, { recursive: true, force: true });
});

test('parses NVIDIA utilization and rejects missing or multi-GPU input', () => {
  expect(parseNvidiaReading('NVIDIA GeForce RTX 5070 Ti, 621.47, 2')).toEqual(gpu);
  expect(parseNvidiaReading('NVIDIA GeForce RTX 5070 Ti, 621.47, [N/A]')).toBeNull();
  expect(parseNvidiaReading('NVIDIA GeForce RTX 5070 Ti, 621.47, 2\nOther GPU, 1, 1')).toBeNull();
});

test('waits through eight busy hours with sparse progress and only a bounded stable window', async () => {
  const samples = monitor();
  const onProgress = vi.fn();
  const waiting = waitForIdle(samples, { ...policy, deadline: undefined, signal: new AbortController().signal, onProgress });
  const busy = setInterval(() => samples.emit(99), 1000);
  vi.advanceTimersByTime(8 * 60 * 60_000);
  clearInterval(busy);
  expect(samples.listeners.size).toBe(1);
  expect(onProgress.mock.calls.length).toBeLessThan(110);
  setInterval(() => samples.emit(), 1000);
  vi.advanceTimersByTime(11_000);
  const window = await waiting;
  expect(window).toHaveLength(11);
  expect(window.at(-1)!.time - window[0]!.time).toBe(policy.stabilityMs);
  expect(samples.listeners.size).toBe(0);
});

test('times out a finite wait without starting or recording a measurement', async () => {
  const samples = monitor();
  setInterval(() => samples.emit(99), 1000);
  const run = vi.fn();
  const result = acquireSegment(
    out,
    { name: 'physics-1', run, validate: vi.fn() },
    {
      monitor: samples,
      policy: { ...policy, idleTimeoutMs: 30 * 60_000 },
    },
    new AbortController().signal,
  );
  const settled = result.catch((error: unknown) => error);
  await vi.advanceTimersByTimeAsync(30 * 60_000);
  expect(await settled).toMatchObject({ message: expect.stringContaining('Idle waiting timed out') });
  expect(run).not.toHaveBeenCalled();
  expect(existsSync(join(out, 'attempts.jsonl'))).toBe(false);
  expect(readFileSync(join(out, 'waits.jsonl'), 'utf8')).toContain('"status":"stopped"');
});

test('cancels a prolonged wait and removes the subscriber', async () => {
  const samples = monitor();
  const controller = new AbortController();
  setInterval(() => samples.emit(99), 1000);
  const waiting = waitForIdle(samples, { ...policy, deadline: undefined, signal: controller.signal, onProgress: vi.fn() });
  vi.advanceTimersByTime(3_600_000);
  const settled = waiting.catch((error: unknown) => error);
  controller.abort(new Error('cancelled'));
  expect(await settled).toMatchObject({ message: 'cancelled' });
  expect(samples.listeners.size).toBe(0);
});

test('rejects persistently unavailable monitoring even with unlimited idle waiting', async () => {
  const samples = monitor();
  setInterval(() => samples.emit(null), 1000);
  const waiting = waitForIdle(samples, { ...policy, deadline: undefined, signal: new AbortController().signal, onProgress: vi.fn() });
  const settled = waiting.catch((error: unknown) => error);
  vi.advanceTimersByTime(31_000);
  expect(await settled).toMatchObject({ message: expect.stringContaining('monitoring unavailable') });
  expect(samples.listeners.size).toBe(0);
});

test('requires a fresh stable window after a wall-clock sleep gap', async () => {
  const samples = monitor();
  const waiting = waitForIdle(samples, { ...policy, deadline: undefined, signal: new AbortController().signal, onProgress: vi.fn() });
  setInterval(() => samples.emit(), 1000);
  vi.advanceTimersByTime(8000);
  vi.setSystemTime(Date.now() + 3_600_000);
  vi.advanceTimersByTime(4000);
  expect(samples.listeners.size).toBe(1);
  vi.advanceTimersByTime(7000);
  expect((await waiting)[0]!.time).toBe(9000);
});

test('accepts a fully utilized GPU with continuous telemetry and rejects a sleep gap', () => {
  const coverage = new MeasurementCoverage(loadClock());
  vi.advanceTimersByTime(1000);
  coverage.observe({ ...loadClock(), cpu: 100, gpu: { ...gpu, percent: 100 } });
  expect(coverage.issue(loadClock())).toBeNull();
  vi.setSystemTime(Date.now() + 3_600_000);
  expect(coverage.issue(loadClock())).toMatch(/coverage was lost/);
});

test('preserves completed segments and retries only the contaminated attempt after a new preflight', async () => {
  const samples = monitor();
  const guard = { policy, monitor: samples };
  const signal = new AbortController().signal;
  const verifyEnvironment = vi.fn(async () => undefined);
  let phase: 'measuring' | 'contaminated' | undefined;
  setInterval(() => samples.emit(phase === 'contaminated' ? null : phase === 'measuring' ? 100 : 3, phase ? 100 : 2), 1000);

  const run = (name: string, contaminated: boolean) => async (directory: string) => {
    writeFileSync(join(directory, 'raw.json'), name);
    phase = contaminated ? 'contaminated' : 'measuring';
    await new Promise(resolve => setTimeout(resolve, 2200));
    phase = undefined;

    return { status: 0, signal: null, durationMs: 2200 };
  };

  const rendering = acquireSegment(
    out,
    { name: 'rendering-1', run: run('rendering', false), validate: vi.fn(), verifyEnvironment },
    guard,
    signal,
  );
  await vi.advanceTimersByTimeAsync(25_000);
  expect(await rendering).toMatchObject([{ status: 'accepted' }]);

  const physicsRun = vi.fn().mockImplementationOnce(run('original', true)).mockImplementationOnce(run('repeat', false));
  const physics = acquireSegment(out, { name: 'physics-1', run: physicsRun, validate: vi.fn(), verifyEnvironment }, guard, signal);
  await vi.advanceTimersByTimeAsync(51_000);
  const attempts = await physics;
  expect(attempts.map(attempt => attempt.status)).toEqual(['contaminated', 'accepted']);
  expect(physicsRun).toHaveBeenCalledTimes(2);
  expect(verifyEnvironment).toHaveBeenCalledTimes(3);
  expect(readFileSync(join(out, 'rendering-1-attempt-1/raw.json'), 'utf8')).toBe('rendering');
  expect(readFileSync(join(out, 'physics-1-attempt-1/raw.json'), 'utf8')).toBe('original');
  expect(readFileSync(join(out, 'physics-1-attempt-1/load.jsonl'), 'utf8')).toContain('"cpu":null');
  expect(readFileSync(join(out, 'attempts.jsonl'), 'utf8')).toContain('coverage was lost');
});

test('records a failed child exit without accepting or retrying it', async () => {
  const segment = { name: 'competitive-1', run: vi.fn(async () => ({ status: 1, signal: null, durationMs: 12 })), validate: vi.fn() };
  expect(await acquireSegment(out, segment, undefined, new AbortController().signal)).toMatchObject([{ status: 'failed' }]);
  expect(segment.run).toHaveBeenCalledTimes(1);
  expect(segment.validate).not.toHaveBeenCalled();
});
