// @vitest-environment node
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, expect, it } from 'vitest';

import { type RecordedLoadContext, validateRecordedLoad } from '../src/shared/loadEvidence';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});
const iso = (time: number) => new Date(Date.UTC(2026, 11, 8) + time).toISOString();

const fixture = () => {
  const root = mkdtempSync(join(tmpdir(), 'exojs-load-replay-'));
  roots.push(root);
  const rows: Array<Record<string, unknown>> = [
    ...Array.from({ length: 11 }, (_, i) => ({
      phase: 'preflight',
      time: i * 1000,
      at: iso(i * 1000),
      cpu: 1,
      gpu: { percent: 2, model: 'Fixture GPU', driver: '123.45' },
    })),
    { phase: 'started', time: 11000, at: iso(11000) },
    ...Array.from({ length: 5 }, (_, i) => ({
      phase: 'measurement',
      time: 12000 + i * 1000,
      at: iso(12000 + i * 1000),
      cpu: 95,
      gpu: { percent: 99, model: 'Fixture GPU', driver: '123.45' },
    })),
    { phase: 'finished', time: 17000, at: iso(17000), issue: null },
  ];
  const context: RecordedLoadContext = {
    id: 'synthetic',
    driver: 'Fixture GPU: NVIDIA 123.45; other recorded details',
    policy: { stabilityMs: 10000, idle: { cpu: 15, gpu: 10 } },
  };

  const replay = (overrides: Partial<RecordedLoadContext> = {}) => {
    const path = join(root, 'load.jsonl');
    writeFileSync(path, rows.map(row => JSON.stringify(row)).join('\n'));

    return validateRecordedLoad(path, { ...context, ...overrides });
  };

  return { rows, replay };
};

it('preserves the original idle and coverage-only policy, including saturated measurement samples', () => {
  expect(fixture().replay()).toMatchObject({ durationMs: 6000, gpu: 'Fixture GPU', driver: '123.45' });
});

it.each(['startedAt', 'finishedAt'] as const)('rejects malformed %s boundaries', field => {
  expect(() => fixture().replay({ [field]: 'not-a-date' })).toThrow(/malformed/);
});

it('rejects reversed boundary clocks', () => {
  expect(() => fixture().replay({ startedAt: iso(17000), finishedAt: iso(11000) })).toThrow(/malformed/);
});

it.each(['model', 'driver'] as const)('rejects non-string GPU %s values', field => {
  const f = fixture();
  (f.rows[0]!.gpu as Record<string, unknown>)[field] = 123;
  expect(() => f.replay()).toThrow(/malformed/);
});

it('requires an exact driver match instead of accepting a version prefix', () => {
  expect(() => fixture().replay({ driver: 'Fixture GPU: NVIDIA 123.456; other details' })).toThrow(/changed.*driver/);
});

it.each(['order', 'phase', 'issue', 'gap', 'idle', 'percentage'] as const)(
  'rejects changed %s even when file hashes are recomputed by a caller',
  defect => {
    const f = fixture();

    if (defect === 'order') {
      [f.rows[1], f.rows[12]] = [f.rows[12]!, f.rows[1]!];
    }

    if (defect === 'phase') {
      f.rows[12]!.phase = 'other';
    }

    if (defect === 'issue') {
      f.rows.at(-1)!.issue = 'monitor interrupted';
    }

    if (defect === 'gap') {
      f.rows[12]!.time = 25000;
    }

    if (defect === 'idle') {
      f.rows[0]!.cpu = 31;
    }

    if (defect === 'percentage') {
      (f.rows[12]!.gpu as Record<string, unknown>).percent = 101;
    }

    expect(() => f.replay()).toThrow(/malformed|coverage|interrupted/);
  },
);
