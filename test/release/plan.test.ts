import { describe, expect, it } from 'vitest';

import { assessRelease, readTrustedCiVerdict, releaseAssets, type ReleaseFacts } from '../../scripts/release/plan';
import { type ProjectionInput, projectRelease } from '../../scripts/release/projection';

const SHA = 'a'.repeat(40);
const TAG_SHA = 'b'.repeat(40);

describe('release plan uses publication trust', () => {
  const run = {
    id: 123,
    run_attempt: 2,
    path: '.github/workflows/ci.yml',
    head_sha: TAG_SHA,
    head_branch: 'main',
    event: 'push',
    status: 'completed',
    conclusion: 'success',
    repository: { full_name: 'Exoridus/ExoJS' },
    head_repository: { full_name: 'Exoridus/ExoJS' },
  };

  it('requires the verdict from the exact successful main-push attempt', async () => {
    const calls: string[] = [];
    const runner = {
      run: async ({ args }: { args: readonly string[] }) => {
        calls.push(args.join(' '));
        const response =
          args[0] === 'repo'
            ? { nameWithOwner: 'Exoridus/ExoJS' }
            : args[1]?.includes('/attempts/')
              ? { jobs: [{ run_id: 123, head_sha: TAG_SHA, name: 'verdict', status: 'completed', conclusion: 'success' }] }
              : { workflow_runs: [{ ...run, event: 'workflow_dispatch', id: 456 }, run] };

        return { code: 0, stdout: JSON.stringify(response), stderr: '' };
      },
    };
    expect(await readTrustedCiVerdict(runner, '.', TAG_SHA)).toBe(true);
    expect(calls.some(call => call.includes('/runs/123/attempts/2/jobs'))).toBe(true);
    expect(calls.some(call => call.includes('/runs/456/'))).toBe(false);
    expect(calls.some(call => call.includes('check-runs'))).toBe(false);
  });

  it('reports inaccessible attempt jobs as unknown, never as a green check', async () => {
    const runner = {
      run: async ({ args }: { args: readonly string[] }) => {
        if (args[1]?.includes('/attempts/')) {
          return { code: 1, stdout: '', stderr: 'not authenticated' };
        }

        return {
          code: 0,
          stdout: JSON.stringify(args[0] === 'repo' ? { nameWithOwner: 'Exoridus/ExoJS' } : { workflow_runs: [run] }),
          stderr: '',
        };
      },
    };
    expect(await readTrustedCiVerdict(runner, '.', TAG_SHA)).toBe('unknown');
  });
});

const input = (version: string): Omit<ProjectionInput, 'version'> => ({
  lockstep: [
    { name: '@codexo/exojs', dir: '.', role: 'core', version },
    {
      name: '@codexo/exojs-tiled',
      dir: 'packages/exojs-tiled',
      role: 'adapter',
      version,
      peerDependencies: { '@codexo/exojs': `${version.slice(0, 4)}.x` },
    },
  ],
  shims: [],
  independent: [{ name: '@codexo/exojs-build', dir: 'packages/exojs-build', role: 'tooling', version: '0.1.0' }],
});

const preCut = (overrides: Partial<ReleaseFacts> = {}): ReleaseFacts => ({
  version: '0.22.0',
  offline: false,
  lastTag: 'v0.21.0',
  head: { sha: SHA, claimHead: SHA, branch: 'main', dirty: [], onMain: true },
  projection: projectRelease({ ...input('0.21.0'), version: '0.22.0' }),
  subpaths: { current: ['.', './tilemap'], added: [], removed: [] },
  independent: [{ name: '@codexo/exojs-build', version: '0.1.0', versionAtLastTag: '0.1.0', changedSinceLastTag: false }],
  changelog: { cuttable: true, pendingEntries: 0 },
  parity: { stale: [] },
  preflight: { path: '/repo/.git/exojs-release/preflight-v0.22.0.json', finishedAt: '2026-12-07T00:00:00Z' },
  benchmark: { requested: false, status: 'qualified', blockers: [], missingCellIds: [] },
  tag: { remote: null },
  verdict: true,
  registry: [
    { name: '@codexo/exojs', version: '0.22.0', exists: true, published: false },
    { name: '@codexo/exojs-tiled', version: '0.22.0', exists: true, published: false },
    { name: '@codexo/exojs-build', version: '0.1.0', exists: true, published: true },
  ],
  workflow: null,
  githubRelease: null,
  pages: null,
  nextContainsTag: 'unknown',
  independentDispatch: true,
  ...overrides,
});

/** The same release after its cut: packages at 0.22.0 and the tag on origin. */
const afterCut = (overrides: Partial<ReleaseFacts> = {}): ReleaseFacts =>
  preCut({
    projection: projectRelease({ ...input('0.22.0'), version: '0.22.0' }),
    tag: { local: TAG_SHA, remote: TAG_SHA },
    ...overrides,
  });

const registry = (core: boolean | 'unknown', tiled: boolean | 'unknown', integrity?: string): ReleaseFacts['registry'] => [
  { name: '@codexo/exojs', version: '0.22.0', exists: true, published: core, ...(integrity ? { integrity } : {}) },
  { name: '@codexo/exojs-tiled', version: '0.22.0', exists: true, published: tiled },
  { name: '@codexo/exojs-build', version: '0.1.0', exists: true, published: true },
];

const run = { id: 42, status: 'completed', conclusion: 'failure', url: 'https://example.invalid/runs/42', attempt: 1 };

describe('assessRelease - before the cut', () => {
  it('requires only final-tag hardware evidence, without adding a second mandatory candidate campaign', () => {
    const beforeFacts = { ...preCut() };
    delete beforeFacts.benchmark;
    const before = assessRelease(beforeFacts);
    expect(before.blockers.map(finding => finding.code)).not.toContain('benchmark-evidence');
    expect(before.info.map(finding => finding.code)).toContain('benchmark-final-runtime');
    const afterFacts = { ...afterCut() };
    delete afterFacts.benchmark;
    const after = assessRelease(afterFacts);
    expect(after.blockers.map(finding => finding.code)).toContain('benchmark-evidence');
  });

  it('blocks explicitly requested incomplete benchmark evidence without scheduling measurements', () => {
    const assessment = assessRelease(
      preCut({
        benchmark: {
          path: '/evidence/benchmark.json',
          requested: true,
          status: 'blocked',
          blockers: ['missing evidence'],
          missingCellIds: ['cell'],
        },
      }),
    );
    expect(assessment.blockers.map(finding => finding.code)).toContain('benchmark-evidence');
    expect(assessment.nextActions.join(' ')).not.toContain('bench:release');
  });

  it('a qualified, clean release has no blocker and names the cut and the push', () => {
    const assessment = assessRelease(preCut());

    expect(assessment.phase).toBe('pre-cut');
    expect(assessment.blockers).toEqual([]);
    expect(assessment.nextActions).toEqual([
      'pnpm release:cut --version 0.22.0',
      'git push origin HEAD:main, wait for the green verdict, then git push origin refs/tags/v0.22.0',
    ]);
  });

  it('requires a preflight of exactly this revision and projection', () => {
    const assessment = assessRelease(
      preCut({ preflight: { path: '/x', mismatch: 'the preflight qualified 111111111, the cut would release aaaaaaaaa' } }),
    );

    expect(assessment.blockers.map(finding => finding.code)).toEqual(['preflight-missing']);
    expect(assessment.nextActions).toEqual(['pnpm release:preflight --version 0.22.0']);
  });

  it.each([
    ['dirty-tree', { head: { sha: SHA, claimHead: SHA, branch: 'main', dirty: ['src/index.ts'], onMain: true } }],
    ['tag-exists', { tag: { local: TAG_SHA, remote: null } }],
    ['parity-stale', { parity: { stale: ['chromium: measured at 1234567, HEAD is aaaaaaa'] } }],
    ['changelog-missing', { changelog: { cuttable: false, pendingEntries: 0 } }],
  ] as const)('%s blocks the cut', (code, overrides) => {
    expect(assessRelease(preCut(overrides as Partial<ReleaseFacts>)).blockers.map(finding => finding.code)).toContain(code);
  });

  it('refuses a version that is already on the registry', () => {
    const assessment = assessRelease(preCut({ registry: registry(true, false) }));

    expect(assessment.blockers).toEqual([
      expect.objectContaining({ severity: 'error', code: 'version-on-registry', package: '@codexo/exojs' }),
    ]);
  });

  it('requires a bootstrap for a lockstep name the registry has never seen', () => {
    const facts = preCut({
      registry: [
        { name: '@codexo/exojs', version: '0.22.0', exists: true, published: false },
        { name: '@codexo/exojs-tiled', version: '0.22.0', exists: false, published: false },
      ],
    });

    expect(assessRelease(facts).blockers).toEqual([
      expect.objectContaining({ code: 'bootstrap-required', package: '@codexo/exojs-tiled' }),
    ]);
  });

  it('a patch release may not remove a public subpath', () => {
    const facts = preCut({
      projection: projectRelease({ ...input('0.21.0'), version: '0.21.1' }),
      version: '0.21.1',
      subpaths: { current: ['.'], added: [], removed: ['./tilemap'] },
      registry: [],
    });

    expect(assessRelease(facts).blockers).toEqual([expect.objectContaining({ code: 'subpath-removed', severity: 'required' })]);
  });

  it('warns when the remote tags could not be read', () => {
    expect(assessRelease(preCut({ tag: { remote: 'unknown' } })).warnings.map(finding => finding.code)).toEqual(['remote-tag-unknown']);
  });

  it('a manual bump still needs the preflight before the cut tags it', () => {
    const facts = afterCut({ tag: { remote: null }, preflight: { path: '/x', mismatch: 'no preflight report for 0.22.0' } });
    const assessment = assessRelease(facts);

    expect(assessment.phase).toBe('cut');
    expect(assessment.blockers.map(finding => finding.code)).toEqual(['preflight-missing']);
    expect(assessment.nextActions).toEqual(['pnpm release:preflight --version 0.22.0']);
  });

  it('suggests filling the changelog first, which saves the stop inside the cut', () => {
    const assessment = assessRelease(preCut({ changelog: { cuttable: true, pendingEntries: 12 } }));

    expect(assessment.blockers).toEqual([]);
    expect(assessment.info.find(finding => finding.code === 'changelog-pending')?.action).toMatch(/release:changelog --write/);
  });
});

describe('assessRelease - after the cut', () => {
  it('a tag that is not on origin yet is pushed once the verdict is green', () => {
    const facts = afterCut({ tag: { local: TAG_SHA, remote: null }, verdict: false });

    expect(assessRelease(facts)).toMatchObject({
      phase: 'tagged',
      nextActions: [expect.stringContaining('wait for the green verdict'), 'git push origin refs/tags/v0.22.0'],
    });
  });

  it('a fresh bump commit GitHub has not seen yet goes to main before the tag', () => {
    const assessment = assessRelease(afterCut({ tag: { local: TAG_SHA, remote: null }, verdict: 'unknown' }));

    expect(assessment.nextActions).toEqual([expect.stringContaining('git push origin HEAD:main'), 'git push origin refs/tags/v0.22.0']);
  });

  it('a remote tag that cannot be read is never treated as absent', () => {
    const assessment = assessRelease(afterCut({ tag: { local: TAG_SHA, remote: 'unknown' } }));

    expect(assessment.phase).toBe('tagged');
    expect(assessment.warnings.map(finding => finding.code)).toEqual(['remote-tag-unknown']);
  });

  it('a failed run with nothing published is re-run from its failed jobs', () => {
    const assessment = assessRelease(afterCut({ registry: registry(false, false), workflow: run }));

    expect(assessment.phase).toBe('publishing');
    expect(assessment.nextActions).toEqual([expect.stringMatching(/^gh run rerun 42 --failed/)]);
  });

  it('a partial publication names what is on the registry and what remains', () => {
    const assessment = assessRelease(afterCut({ registry: registry(true, false), workflow: run }));

    expect(assessment.phase).toBe('partially-published');
    expect(assessment.warnings[0]).toMatchObject({
      code: 'partially-published',
      message: 'published: @codexo/exojs; pending: @codexo/exojs-tiled',
    });
    expect(assessment.nextActions[0]).toMatch(/^gh run rerun 42 --failed/);
  });

  it('different bytes under a published version are an error, never a resume', () => {
    const facts = afterCut({
      registry: registry(true, false, 'sha512-registry'),
      artifacts: { revision: TAG_SHA, integrity: { '@codexo/exojs': 'sha512-local' } },
    });

    expect(assessRelease(facts).blockers).toEqual([expect.objectContaining({ code: 'registry-integrity-conflict', severity: 'error' })]);
  });

  it('a tag moved after publication is an error', () => {
    const assessment = assessRelease(afterCut({ tag: { local: SHA, remote: TAG_SHA }, registry: registry(true, true) }));

    expect(assessment.blockers.map(finding => finding.code)).toEqual(['tag-diverged']);
  });

  it('a published release without its GitHub release re-runs the workflow', () => {
    const assessment = assessRelease(afterCut({ registry: registry(true, true), workflow: run, githubRelease: null }));

    expect(assessment.phase).toBe('published');
    expect(assessment.warnings.map(finding => finding.code)).toEqual(['github-release-incomplete']);
    expect(assessment.nextActions).toContain('gh run rerun 42 --failed');
  });

  it('is complete once every package, the GitHub release and next are in place', () => {
    const assessment = assessRelease(
      afterCut({
        registry: registry(true, true),
        workflow: { ...run, conclusion: 'success' },
        githubRelease: { url: 'https://example.invalid/releases/v0.22.0', assets: releaseAssets('0.22.0') },
        pages: { status: 'completed', conclusion: 'success', url: 'https://example.invalid/pages' },
        nextContainsTag: true,
      }),
    );

    expect(assessment).toMatchObject({ phase: 'complete', blockers: [], warnings: [], nextActions: [] });
  });

  it('asks to fast-forward next once the release is published', () => {
    const assessment = assessRelease(
      afterCut({
        registry: registry(true, true),
        githubRelease: { url: 'u', assets: releaseAssets('0.22.0') },
        nextContainsTag: false,
      }),
    );

    expect(assessment.phase).toBe('published');
    expect(assessment.nextActions).toEqual(['git switch next && git pull && git merge --ff-only main && git push']);
  });

  it('an unreadable GitHub release never completes the release', () => {
    const assessment = assessRelease(afterCut({ registry: registry(true, true), githubRelease: 'unknown', nextContainsTag: true }));

    expect(assessment.phase).toBe('published');
    expect(assessment.warnings.map(finding => finding.code)).toEqual(['github-release-unknown']);
  });

  it('an unreadable registry suppresses every publishing action', () => {
    const assessment = assessRelease(afterCut({ registry: registry(true, 'unknown'), workflow: null }));

    expect(assessment.phase).toBe('publishing');
    expect(assessment.warnings.map(finding => finding.code)).toEqual(['registry-unread']);
    expect(assessment.nextActions).toEqual([]);
  });

  it('publishes independent packages locally when the workflow cannot', () => {
    const facts = afterCut({
      registry: [...registry(true, true).slice(0, 2), { name: '@codexo/exojs-build', version: '0.1.0', exists: true, published: false }],
      githubRelease: { url: 'u', assets: releaseAssets('0.22.0') },
      nextContainsTag: true,
      independentDispatch: false,
    });

    expect(assessRelease(facts).nextActions).toEqual(['pnpm release:publish-independent @codexo/exojs-build --execute']);
  });

  it('offline facts never count as published', () => {
    const assessment = assessRelease(
      afterCut({ offline: true, registry: [], workflow: 'unknown', githubRelease: 'unknown', pages: 'unknown' }),
    );

    expect(assessment.phase).toBe('publishing');
    expect(assessment.nextActions).toEqual([]);
  });
});
