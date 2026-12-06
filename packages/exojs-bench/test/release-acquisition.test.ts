// @vitest-environment node
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { acquireSegment, type LoadPolicy } from '../src/release/acquisition';
import { hasIdleWindow, type LoadSample, measurementIssue, parseNvidiaReading, waitForIdle } from '../src/release/loadGuard';

vi.mock('../src/release/loadGuard', async importOriginal => ({
  ...(await importOriginal<typeof import('../src/release/loadGuard')>()),
  waitForIdle: vi.fn(),
}));

const policy: LoadPolicy = { stabilityMs: 10_000, idle: { cpu: 10, gpu: 10 }, measurement: { cpu: 80, gpu: 95 }, retries: 1 };
const gpu = { model: 'NVIDIA GeForce RTX 5070 Ti', driver: '621.47', percent: 2 };
const sample = (time: number, cpu: number | null = 3): LoadSample => ({ time, cpu, gpu, at: '2026-01-01T00:00:00.000Z' });
const signal = new AbortController().signal;

let out: string;
beforeEach(() => {
  out = mkdtempSync(join(tmpdir(), 'exojs-bench-segment-'));
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(out, { recursive: true, force: true });
});

test('parses measured NVIDIA utilization and rejects missing data or multi-GPU input', () => {
  expect(parseNvidiaReading('NVIDIA GeForce RTX 5070 Ti, 621.47, 2')).toEqual(gpu);
  expect(parseNvidiaReading('NVIDIA GeForce RTX 5070 Ti, 621.47, [N/A]')).toBeNull();
  expect(parseNvidiaReading('NVIDIA GeForce RTX 5070 Ti, 621.47, 2\nOther GPU, 1, 1')).toBeNull();
});

test('does not assume idle when samples are absent or stale, and ignores a single brief spike', () => {
  expect(measurementIssue([], 0, 3000, policy.measurement)).toMatch(/coverage was lost/);
  expect(measurementIssue([sample(1000, null)], 0, 1100, policy.measurement)).toMatch(/coverage was lost/);
  expect(measurementIssue([sample(1000), sample(4000)], 0, 4100, policy.measurement)).toMatch(/coverage was lost/);
  expect(measurementIssue([sample(1000, 95), sample(2000)], 0, 2100, policy.measurement)).toBeNull();
});

test('requires the full preflight interval after the last busy reading', () => {
  const quiet = Array.from({ length: 11 }, (_, index) => sample(1000 + index * 1000));
  expect(hasIdleWindow(quiet, 0, 11_400, 10_000, policy.idle)).toBe(true);
  expect(hasIdleWindow(quiet.slice(1), 0, 11_400, 10_000, policy.idle)).toBe(false);
  quiet[4] = sample(5000, 11);
  expect(hasIdleWindow(quiet, 0, 11_400, 10_000, policy.idle)).toBe(false);
});

test('keeps contaminated evidence and reruns the entire segment with fresh output', async () => {
  vi.mocked(waitForIdle).mockResolvedValue(true);
  let now = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  const samples: LoadSample[] = [];
  const attempts = await acquireSegment(
    out,
    {
      name: 'rendering-1',
      run: async directory => {
        const contaminated = now === 0;
        samples.push(
          sample(now + 1000, contaminated ? 96 : 3),
          sample(now + 2000, contaminated ? 97 : 3),
          sample(now + 3000, contaminated ? 98 : 3),
        );
        now += 3100;
        writeFileSync(join(directory, 'raw.json'), contaminated ? 'original' : 'repeat');

        return { status: 0, signal: null, durationMs: 3100 };
      },
      validate: () => undefined,
    },
    { policy, samples },
    signal,
  );

  expect(attempts.map(attempt => attempt.status)).toEqual(['contaminated', 'accepted']);
  expect(readFileSync(join(out, attempts[0]!.path, 'raw.json'), 'utf8')).toBe('original');
  expect(readFileSync(join(out, attempts[0]!.path, 'load.json'), 'utf8')).toContain('"cpu": 98');
  expect(readFileSync(join(out, 'attempts.jsonl'), 'utf8')).toContain('Sustained machine load');
});

test('records failed preflight or child exit without accepting or retrying it', async () => {
  vi.mocked(waitForIdle).mockResolvedValue(false);
  const segment = {
    name: 'competitive-1',
    run: vi.fn(async () => ({ status: 1, signal: null, durationMs: 12 })),
    validate: vi.fn(),
  };
  expect(await acquireSegment(out, segment, { policy, samples: [] }, signal)).toMatchObject([{ status: 'failed' }]);
  expect(segment.run).not.toHaveBeenCalled();
  expect(await acquireSegment(out, { ...segment, name: 'physics-1' }, undefined, signal)).toMatchObject([{ status: 'failed' }]);
  expect(segment.run).toHaveBeenCalledTimes(1);
  expect(segment.validate).not.toHaveBeenCalled();
});
