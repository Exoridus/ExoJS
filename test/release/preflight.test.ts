import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

import { afterEach, describe, expect, it } from 'vitest';

import { createRecordingRunner, fail, ok } from '../../scripts/release/command-runner';
import { INDEPENDENT_PACKAGES } from '../../scripts/release/lockstep-packages';
import {
  assertReadOnly,
  executeSteps,
  guardRunner,
  packedManifestIssues,
  preflightSteps,
  readPackedManifest,
  removeWorktree,
  type StepSpec,
} from '../../scripts/release/preflight';

const options = (worktree = '/tmp/exojs-preflight-0.22.0-x/repo') => ({
  rootDir: '/repo',
  version: '0.22.0',
  ref: 'HEAD',
  site: false,
  worktree,
  runner: createRecordingRunner(() => ok()),
  onRegistry: () => true,
});

describe('assertReadOnly', () => {
  it.each([
    ['npm', ['publish', 'x.tgz', '--provenance']],
    ['npm', ['dist-tag', 'add', '@codexo/exojs@0.22.0', 'latest']],
    ['npm', ['deprecate', '@codexo/exojs-tilemap@0.20.0', 'moved']],
    ['npm', ['unpublish', '@codexo/exojs@0.22.0']],
    ['git', ['push', 'origin', 'main']],
    ['git', ['tag', '-a', 'v0.22.0']],
    ['git', ['fetch', 'origin']],
    ['gh', ['release', 'create', 'v0.22.0']],
    ['gh', ['workflow', 'run', 'release.yml']],
    ['pnpm', ['release:publish', '--execute']],
    ['pnpm', ['release:bootstrap', '@codexo/exojs-cli', '--execute']],
    ['pnpm', ['release:cut', '--version', '0.22.0']],
    ['pnpm', ['exec', 'node', 'publish.js']],
    ['pnpm', ['publish']],
    ['git', ['update-ref', 'refs/heads/main', 'abc']],
    ['git', ['worktree', 'remove', '--force', '/repo']],
    ['git', ['-c', 'user.name=x', 'push']],
    ['gh', ['api', '-X', 'DELETE', 'repos/x/y/git/refs/tags/v0.22.0']],
  ])('refuses %s %j', (command, args) => {
    expect(() => assertReadOnly({ command, args })).toThrow(/does not know to be read-only/);
  });

  it('keeps Git and pnpm inside the worktree, except the command that creates it', () => {
    const worktree = '/tmp/exojs-preflight-0.22.0-x/repo';

    expect(() => assertReadOnly({ command: 'git', args: ['checkout', '--', '.'], cwd: '/repo' }, worktree)).toThrow(/outside its worktree/);
    expect(() => assertReadOnly({ command: 'pnpm', args: ['build'] }, worktree)).toThrow(/outside its worktree/);
    expect(() => assertReadOnly({ command: 'git', args: ['checkout', '--', '.'], cwd: `${worktree}/packages/x` }, worktree)).not.toThrow();
    expect(() =>
      assertReadOnly({ command: 'git', args: ['worktree', 'add', '--detach', worktree, 'abc'], cwd: '/repo' }, worktree),
    ).not.toThrow();
  });

  it('screens every call of a guarded runner, including those of in-process steps', () => {
    const inner = createRecordingRunner(() => ok());
    const guarded = guardRunner(inner, '/w');

    expect(() => guarded.run({ command: 'git', args: ['push'], cwd: '/w' })).toThrow();
    expect(inner.invocations).toEqual([]);
  });

  it('rejects sibling-prefix and symlink escapes, including npm pack', () => {
    const root = mkdtempSync(join(tmpdir(), 'exo-preflight-containment-'));
    const worktree = join(root, 'repo');
    const outside = join(root, 'repo-sibling');
    mkdirSync(worktree);
    mkdirSync(outside);

    try {
      symlinkSync(outside, join(worktree, 'escaped'), process.platform === 'win32' ? 'junction' : 'dir');

      for (const cwd of [outside, join(worktree, 'escaped')]) {
        expect(() => assertReadOnly({ command: 'pnpm', args: ['build'], cwd }, worktree)).toThrow(/outside/);
        expect(() => assertReadOnly({ command: 'npm', args: ['pack'], cwd }, worktree)).toThrow(/outside/);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it.each([
    ['npm', ['publish', 'x.tgz', '--dry-run']],
    ['npm', ['view', '@codexo/exojs', 'versions']],
    ['pnpm', ['release:publish']],
    ['pnpm', ['release:bootstrap', '@codexo/exojs-demo-assets']],
    ['git', ['worktree', 'add', '--detach', '/tmp/x', 'abc']],
    ['git', ['-c', 'user.name=x', '-c', 'user.email=y', 'commit', '--no-verify', '-m', 'projection']],
    ['pnpm', ['--filter', '@codexo/exojs-tiled', 'build']],
  ])('allows %s %j', (command, args) => {
    expect(() => assertReadOnly({ command, args })).not.toThrow();
  });
});

describe('preflightSteps', () => {
  const steps = preflightSteps(options(), 'a'.repeat(40));
  const commands = steps.flatMap(step => step.commands ?? []);

  it('runs every command inside the disposable worktree, except the one that creates it', () => {
    const outside = commands.filter(invocation => !invocation.cwd?.startsWith('/tmp/exojs-preflight-0.22.0-x/repo'));

    expect(outside).toEqual([
      { command: 'git', args: ['worktree', 'add', '--detach', '/tmp/exojs-preflight-0.22.0-x/repo', 'a'.repeat(40)], cwd: '/repo' },
    ]);
  });

  it('contains no mutating command', () => {
    for (const invocation of commands) {
      expect(() => assertReadOnly(invocation)).not.toThrow();
    }
  });

  it('builds the projected commit without inheriting the outer CI revision or rerunning install hooks', () => {
    for (const command of commands.filter(invocation => invocation.command === 'pnpm')) {
      expect(command.env).toEqual({ EXOJS_REVISION: '', GITHUB_SHA: '', CI_COMMIT_SHA: '', GIT_COMMIT: '', BITBUCKET_COMMIT: '' });
    }

    expect(steps.find(step => step.id === 'install')?.commands?.[0]?.args).toContain('--ignore-scripts');
  });

  it('qualifies the projected tree the way the release does, in a fixed order', () => {
    expect(steps.map(step => step.id)).toEqual([
      'worktree',
      'install',
      'project',
      'cut-requirements',
      'lockstep',
      'release-matrix',
      'legacy-shims',
      'build',
      'reset',
      'prepare',
      'packed-manifests',
      'publish-dry-run',
      'consumers',
      'release-dist',
      'declarations',
      'package-policy',
      'create-exo-app',
      ...INDEPENDENT_PACKAGES.map(pkg => `independent:${pkg.name}`),
      'registry-plan',
    ]);
    expect(steps.find(step => step.id === 'prepare')?.commands?.[0]?.args).toEqual(['release:prepare', '--skip-zip']);
    expect(steps.find(step => step.id === 'consumers')?.commands?.[0]?.args).toEqual([
      'verify:external-consumers',
      '--legacy-only',
      '--prepared',
      '.release/artifacts/release-manifest.json',
    ]);
  });

  it('adds the production site and the Full ZIP on request', () => {
    const withSite = preflightSteps({ ...options(), site: true }, 'a'.repeat(40));

    expect(withSite.map(step => step.id)).toContain('site');
    expect(withSite.find(step => step.id === 'prepare')?.commands?.[0]?.args).toEqual(['release:prepare']);
  });
});

describe('executeSteps', () => {
  const step = (id: string, critical: boolean, code = 0): StepSpec => ({
    id,
    title: id,
    critical,
    commands: [{ command: 'pnpm', args: [`verify:${id}`], cwd: '/w' }],
    ...(code === 0 ? {} : { run: () => undefined }),
  });

  it('skips everything after a critical failure and reports its output', () => {
    const runner = createRecordingRunner(invocation =>
      invocation.args[0] === 'verify:build' ? fail('rollup: cannot resolve ./missing') : ok(),
    );
    const results = executeSteps([step('install', true), step('build', true), step('prepare', true), step('consumers', false)], runner);

    expect(results.map(result => result.status)).toEqual(['passed', 'failed', 'skipped', 'skipped']);
    expect(results[1]?.detail).toContain('cannot resolve ./missing');
    expect(results[2]?.detail).toBe('skipped after build failed');
    expect(runner.invocations.map(invocation => invocation.args[0])).toEqual(['verify:install', 'verify:build']);
  });

  it('records a non-critical failure and keeps qualifying', () => {
    const runner = createRecordingRunner(invocation => (invocation.args[0] === 'verify:consumers' ? fail('ERESOLVE') : ok()));
    const results = executeSteps([step('consumers', false), step('release-dist', false)], runner);

    expect(results.map(result => result.status)).toEqual(['failed', 'passed']);
  });

  it('fails a step whose command would mutate, without running it', () => {
    const runner = createRecordingRunner(() => ok());
    const results = executeSteps(
      [{ id: 'sneaky', title: 'sneaky', critical: false, commands: [{ command: 'git', args: ['push', 'origin', 'v0.22.0'] }] }],
      runner,
    );

    expect(results[0]).toMatchObject({ status: 'failed', detail: expect.stringContaining('does not know to be read-only') });
    expect(runner.invocations).toEqual([]);
  });

  it('stops at an interruption and reports the rest as skipped', () => {
    let calls = 0;
    const results = executeSteps(
      [step('a', false), step('b', false)],
      createRecordingRunner(() => ok()),
      undefined,
      () => calls++ > 0,
    );

    expect(results.map(result => [result.status, result.detail])).toEqual([
      ['passed', undefined],
      ['skipped', 'skipped after an interruption'],
    ]);
  });

  it('reports in-process failures and exceptions', () => {
    const results = executeSteps(
      [
        { id: 'returns', title: '', critical: false, run: () => 'two packages peer on 0.21.x' },
        {
          id: 'throws',
          title: '',
          critical: false,
          run: () => {
            throw new Error('no manifest');
          },
        },
      ],
      createRecordingRunner(() => ok()),
    );

    expect(results.map(result => [result.status, result.detail])).toEqual([
      ['failed', 'two packages peer on 0.21.x'],
      ['failed', 'no manifest'],
    ]);
  });
});

/** A gzipped tar holding `package/package.json`, as npm and pnpm pack it. */
const tarball = (dir: string, manifest: Record<string, unknown>): string => {
  const body = Buffer.from(JSON.stringify(manifest));
  const header = Buffer.alloc(512);

  header.write('package/README.md', 0);
  header.write('0000000\0', 124);
  const readme = Buffer.alloc(512);
  const second = Buffer.alloc(512);

  second.write('package/package.json', 0);
  second.write(`${body.length.toString(8).padStart(11, '0')}\0`, 124);

  const padded = Buffer.alloc(Math.ceil(body.length / 512) * 512);
  body.copy(padded);

  const path = join(dir, 'pkg.tgz');
  writeFileSync(path, gzipSync(Buffer.concat([header, second, padded, readme, Buffer.alloc(1024)])));

  return path;
};

describe('packed manifests', () => {
  let dir: string | undefined;

  afterEach(() => {
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('reads package.json out of the archive', () => {
    dir = mkdtempSync(join(tmpdir(), 'exo-packed-'));

    expect(readPackedManifest(tarball(dir, { name: '@codexo/exojs-cli', version: '0.1.0' }))).toEqual({
      name: '@codexo/exojs-cli',
      version: '0.1.0',
    });
  });

  it('flags the workspace specifiers npm pack leaves in a workspace manifest', () => {
    const issues = packedManifestIssues(
      { name: '@codexo/exojs-cli', version: '0.1.0', dependencies: { '@codexo/exojs-build': 'workspace:*', esbuild: '^0.28.2' } },
      '0.22.0',
    );

    expect(issues).toEqual(['@codexo/exojs-cli: dependencies.@codexo/exojs-build is "workspace:*", which no registry install can resolve']);
  });

  it('flags an engine peer that excludes the release Core', () => {
    expect(
      packedManifestIssues(
        { name: '@codexo/exojs-demo-assets', version: '0.1.0', peerDependencies: { '@codexo/exojs': '0.20.x' } },
        '0.21.0',
      ),
    ).toEqual(['@codexo/exojs-demo-assets: peer @codexo/exojs "0.20.x" excludes the release Core 0.21.0']);
    expect(
      packedManifestIssues({ name: '@codexo/exojs-tiled', version: '0.21.0', peerDependencies: { '@codexo/exojs': '0.21.x' } }, '0.21.0'),
    ).toEqual([]);
  });
});

describe('removeWorktree', () => {
  let root: string | undefined;

  afterEach(() => {
    if (root) {
      rmSync(root, { recursive: true, force: true });
    }
  });

  const repository = (): string => {
    root = mkdtempSync(join(tmpdir(), 'exo-remove-worktree-'));
    const repo = join(root, 'main');

    mkdirSync(repo);
    execFileSync('git', ['init', '--quiet'], { cwd: repo });
    writeFileSync(join(repo, 'file.txt'), 'x');
    execFileSync('git', ['add', '.'], { cwd: repo });
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@invalid', 'commit', '--quiet', '--no-verify', '-m', 'init'], {
      cwd: repo,
    });

    return repo;
  };

  it('removes its own linked worktree, the Git entry and the temporary parent', () => {
    const repo = repository();
    const dir = join(root!, 'exojs-preflight-0.22.0-abc', 'repo');

    execFileSync('git', ['worktree', 'add', '--quiet', '--detach', dir, 'HEAD'], { cwd: repo });
    writeFileSync(join(dir, 'untracked.txt'), 'build output');

    expect(removeWorktree(dir, repo)).toBeUndefined();
    expect(existsSync(join(root!, 'exojs-preflight-0.22.0-abc'))).toBe(false);
    expect(execFileSync('git', ['worktree', 'list', '--porcelain'], { cwd: repo, encoding: 'utf8' })).not.toContain('exojs-preflight');
  });

  it('deletes nothing that is not a linked worktree of the repository', () => {
    const repo = repository();
    const stranger = join(root!, 'exojs-preflight-0.22.0-def', 'repo');

    mkdirSync(stranger, { recursive: true });
    writeFileSync(join(stranger, '.git'), `gitdir: ${join(repo, '.git')}\n`);
    writeFileSync(join(stranger, 'keep.txt'), 'keep');

    expect(removeWorktree(stranger, repo)).toMatch(/not a linked worktree/);
    expect(existsSync(join(stranger, 'keep.txt'))).toBe(true);
    expect(existsSync(join(repo, '.git', 'HEAD'))).toBe(true);
  });

  it('preserves unrelated files beside its disposable worktree', () => {
    const repo = repository();
    const parent = join(root!, 'exojs-preflight-0.22.0-with-evidence');
    const dir = join(parent, 'repo');
    execFileSync('git', ['worktree', 'add', '--quiet', '--detach', dir, 'HEAD'], { cwd: repo });
    writeFileSync(join(parent, 'review.log'), 'keep');
    expect(removeWorktree(dir, repo)).toBeUndefined();
    expect(existsSync(join(parent, 'review.log'))).toBe(true);
  });
});
