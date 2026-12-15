import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { readBenchmarkEvidence } from '../../scripts/release/benchmark-evidence';

let rootDir: string;
let revision: string;
let tree: string;
const git = (...args: string[]) => execFileSync('git', args, { cwd: rootDir, encoding: 'utf8' }).trim();
const session = () => ({
  engineVersion: '0.22.0',
  execution: {
    source: { commit: 'b'.repeat(40) },
    runtime: { revision, tree, fingerprintSha256: 'f'.repeat(64) },
  },
});
const reader = () => ({
  readBenchmarkSession: vi.fn((path: string) => JSON.parse(readFileSync(path, 'utf8')) as ReturnType<typeof session>),
  validateUnifiedEvidence: vi.fn(() => ({ status: 'qualified' as const, blockers: [] as string[], missingCellIds: [] as string[] })),
});

beforeEach(() => {
  rootDir = mkdtempSync(join(tmpdir(), 'exo-benchmark-release-'));
  git('init', '--quiet');
  writeFileSync(join(rootDir, 'package.json'), '{}');
  git('add', '.');
  git('-c', 'user.name=t', '-c', 'user.email=t@invalid', 'commit', '--quiet', '--no-verify', '-m', 'fixture');
  revision = git('rev-parse', 'HEAD');
  tree = git('rev-parse', 'HEAD^{tree}');
});
afterEach(() => rmSync(rootDir, { recursive: true, force: true }));

describe('release consumes the canonical benchmark validator', () => {
  it('distinguishes measured runtime from harness revision and preserves the evidence', async () => {
    const path = join(rootDir, 'benchmark.json');
    const contents = JSON.stringify(session());
    writeFileSync(path, contents);
    const validator = reader();
    const result = await readBenchmarkEvidence({ rootDir, revision, version: '0.22.0', path }, validator);
    expect(result.status).toBe('qualified');
    expect(result.runtimeRevision).toBe(revision);
    expect(result.harnessRevision).toBe('b'.repeat(40));
    expect(validator.readBenchmarkSession).toHaveBeenCalledOnce();
    expect(validator.validateUnifiedEvidence).toHaveBeenCalledOnce();
    expect(readFileSync(path, 'utf8')).toBe(contents);
  });

  it('keeps canonical missing-cell blockers without an acquisition fallback', async () => {
    const path = join(rootDir, 'benchmark.json');
    writeFileSync(path, JSON.stringify(session()));
    const validator = {
      ...reader(),
      validateUnifiedEvidence: () => ({
        status: 'blocked' as const,
        blockers: ['missing independent repetitions'],
        missingCellIds: ['cell-2'],
      }),
    };
    const result = await readBenchmarkEvidence({ rootDir, revision, version: '0.22.0', path }, validator);
    expect(result).toMatchObject({ status: 'blocked', missingCellIds: ['cell-2'], blockers: ['missing independent repetitions'] });
  });

  it('refuses another executable tree or engine version', async () => {
    const path = join(rootDir, 'benchmark.json');
    const data = session();
    data.engineVersion = '0.21.0';
    data.execution.runtime.tree = 'c'.repeat(40);
    writeFileSync(path, JSON.stringify(data));
    const result = await readBenchmarkEvidence({ rootDir, revision, version: '0.22.0', path }, reader());
    expect(result.status).toBe('blocked');
    expect(result.blockers.join(' ')).toContain('engine version');
    expect(result.blockers.join(' ')).toContain('Git tree');
  });

  it('discovers a compatible default output without rewriting historical files', async () => {
    const dir = join(rootDir, 'packages/exojs-bench/.runs/candidate');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'benchmark.json'), JSON.stringify(session()));
    const result = await readBenchmarkEvidence({ rootDir, revision, version: '0.22.0' }, reader());
    expect(result).toMatchObject({ status: 'qualified', requested: false, path: join(dir, 'benchmark.json') });
  });

  it('reports the missing validator explicitly instead of trusting a stored qualification label', async () => {
    const path = join(rootDir, 'benchmark.json');
    writeFileSync(path, JSON.stringify({ ...session(), qualification: { status: 'qualified' } }));
    const result = await readBenchmarkEvidence({ rootDir, revision, version: '0.22.0', path });
    expect(result.status).toBe('blocked');
    expect(result.blockers.join(' ')).toContain('validator is unavailable');
  });
});
