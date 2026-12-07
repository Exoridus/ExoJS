import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { claimChain, preflightMismatch, type PreflightReport, resolveClaimHead } from '../../scripts/release/evidence';
import { staleEvidenceReasons } from '../../scripts/release/parity-evidence';

const report = (overrides: Partial<PreflightReport> = {}): PreflightReport => ({
  schema: 1,
  version: '0.22.0',
  sourceRevision: 'a'.repeat(40),
  projectionFingerprint: 'f'.repeat(64),
  ok: true,
  startedAt: '2026-12-07T00:00:00Z',
  finishedAt: '2026-12-07T00:10:00Z',
  host: { platform: 'linux-x64', node: 'v24.0.0' },
  steps: [],
  ...overrides,
});

const expected = { version: '0.22.0', claimHead: 'a'.repeat(40), fingerprint: 'f'.repeat(64) };

describe('preflightMismatch', () => {
  it('accepts a passing report of the same version, revision and projection', () => {
    expect(preflightMismatch(report(), expected)).toBeUndefined();
  });

  it.each([
    ['a missing report', undefined, /no preflight report/],
    ['another version', report({ version: '0.21.1' }), /qualifies 0\.21\.1/],
    [
      'a failed run',
      report({ ok: false, steps: [{ id: 'consumers', title: '', command: '', status: 'failed', ms: 1 }] }),
      /failed \(consumers\)/,
    ],
    ['an earlier revision', report({ sourceRevision: 'c'.repeat(40) }), /qualified ccccccccc, the cut would release aaaaaaaaa/],
    ['other manifests', report({ projectionFingerprint: 'e'.repeat(64) }), /manifests the cut would write differ/],
  ])('refuses %s', (_label, candidate, message) => {
    expect(preflightMismatch(candidate, expected)).toMatch(message);
  });
});

describe('resolveClaimHead', () => {
  let dir: string;
  const git = (...args: string[]): string => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();

  const commit = (path: string, content: string, message: string): string => {
    mkdirSync(join(dir, path, '..'), { recursive: true });
    writeFileSync(join(dir, path), content);
    git('add', path);
    git('-c', 'user.name=t', '-c', 'user.email=t@invalid', 'commit', '--quiet', '--no-verify', '-m', message);

    return git('rev-parse', 'HEAD');
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'exo-claim-head-'));
    git('init', '--quiet');
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('walks back over changelog and parity commits in either order, but not over a source change', () => {
    const source = commit('src/index.ts', 'one', 'feat: one');

    commit('test/rendering/parity/evidence.json', '{}', 'chore: parity');
    commit('CHANGELOG.md', '# log', 'chore: changelog');

    expect(resolveClaimHead(dir)).toBe(source);

    const next = commit('src/index.ts', 'two', 'fix: two');

    expect(resolveClaimHead(dir)).toBe(next);
  });

  it('accepts parity measured on any commit of the claim chain, so the changelog and parity may land in either order', () => {
    const source = commit('src/index.ts', 'one', 'feat: one');
    const changelog = commit('CHANGELOG.md', '# log', 'chore: changelog');
    const parity = commit('test/rendering/parity/evidence.json', '{}', 'chore: parity');
    const doc = (stamp: string) => ({
      stamps: { chromium: { commit: stamp }, firefox: { commit: stamp } },
      rows: [{ browser: 'chromium' }, { browser: 'firefox' }],
    });

    expect(claimChain(dir)).toEqual([parity, changelog, source]);
    expect(staleEvidenceReasons(doc(changelog.slice(0, 9)), claimChain(dir))).toEqual([]);
    expect(staleEvidenceReasons(doc(source.slice(0, 7)), claimChain(dir))).toEqual([]);

    commit('src/index.ts', 'two', 'fix: two');

    expect(staleEvidenceReasons(doc(source.slice(0, 7)), claimChain(dir))).toHaveLength(2);
  });

  it('stops at a commit that touches a claim file together with anything else', () => {
    commit('src/index.ts', 'one', 'feat: one');
    writeFileSync(join(dir, 'CHANGELOG.md'), '# log');
    writeFileSync(join(dir, 'package.json'), '{}');
    git('add', '.');
    git('-c', 'user.name=t', '-c', 'user.email=t@invalid', 'commit', '--quiet', '--no-verify', '-m', 'chore: mixed');

    expect(resolveClaimHead(dir)).toBe(git('rev-parse', 'HEAD'));
  });
});
