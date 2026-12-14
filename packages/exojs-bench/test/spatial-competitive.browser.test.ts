// @vitest-environment node

import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test } from 'vitest';

import { REPO_ROOT } from '../src/shared/execution';
import { runSpatial } from '../src/spatial/acquire';
import { inspectSpatial, writeSpatialReport } from '../src/spatial/evidence';

test('spatial reference consumers pass software visual admission and regenerate their evidence report', async () => {
  const parent = join(REPO_ROOT, 'packages/exojs-bench/.runs');
  mkdirSync(parent, { recursive: true });
  const out = join(mkdtempSync(join(parent, 'spatial-browser-')), 'evidence');
  const previous = process.exitCode;

  try {
    await runSpatial([
      '--domain=spatial',
      '--smoke',
      '--scenario=static',
      '--load=1000',
      '--engine=three,babylon,playcanvas',
      `--out=${out}`,
    ]);
  } finally {
    process.exitCode = previous;
  }

  const manifest = join(out, 'benchmark.json');
  const analysis = inspectSpatial(manifest);
  expect(analysis.status).toBe('software-diagnostic');
  expect(analysis.rows.map(({ engine }) => engine)).toEqual(['three', 'babylon', 'playcanvas']);
  expect(analysis.rows.every(row => row.admission.passed && row.metrics?.cpu !== null)).toBe(true);
  const summary = readFileSync(join(out, 'summary.md'));
  writeSpatialReport(manifest);
  expect(readFileSync(join(out, 'summary.md'))).toEqual(summary);

  const first = analysis.rows[0]!;
  const raw = join(out, 'timing-attempt-1', `${first.key}-r1.json`);
  const original = readFileSync(raw);

  try {
    writeFileSync(raw, Buffer.concat([original, Buffer.from('\n')]));
    const replay = inspectSpatial(manifest);
    expect(replay.status).toBe('incomplete');
    expect(replay.rows[0]).toMatchObject({ status: 'failed', reason: expect.stringContaining('Timing receipt identity mismatch') });
    expect(replay.rows.slice(1).every(row => row.status === 'software-diagnostic')).toBe(true);
  } finally {
    writeFileSync(raw, original);
  }
}, 120_000);

test.each(['cpu-profile', 'allocation'] as const)(
  'spatial %s observes the measured frames and stores raw sampling evidence',
  async instrument => {
    const parent = join(REPO_ROOT, 'packages/exojs-bench/.runs');
    mkdirSync(parent, { recursive: true });
    const out = join(mkdtempSync(join(parent, 'spatial-sampling-')), 'evidence');
    const previous = process.exitCode;

    try {
      await runSpatial([
        '--domain=spatial',
        '--smoke',
        '--scenario=dense',
        '--load=10000',
        '--engine=three',
        '--frames=12',
        `--instrumentation=${instrument}`,
        `--out=${out}`,
      ]);
    } finally {
      process.exitCode = previous;
    }

    const manifest = join(out, 'benchmark.json');
    const { rows, status } = inspectSpatial(manifest);
    const row = rows[0]!;
    expect(status).toBe('software-diagnostic');

    if (instrument === 'cpu-profile') {
      expect(row.metrics?.cpuProfile?.samples).toBeGreaterThan(0);
      expect(row.metrics?.cpuProfile?.sampledJsMs).toBeGreaterThan(0);
    } else {
      expect(row.metrics?.allocation?.scope).toBe('steady-state');
    }

    const profile = join(out, 'timing-attempt-1', `${row.key}-r1.${instrument === 'cpu-profile' ? 'cpuprofile' : 'heap.json'}`);
    const original = readFileSync(profile);

    try {
      writeFileSync(profile, Buffer.concat([original, Buffer.from('\n')]));
      expect(inspectSpatial(manifest).rows[0]).toMatchObject({
        status: 'failed',
        reason: expect.stringContaining('profile identity mismatch'),
      });
    } finally {
      writeFileSync(profile, original);
    }
  },
  120_000,
);
