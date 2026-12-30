import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const repository = resolve(import.meta.dirname!, '../..');
const environment = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')));

describe.skipIf(process.platform === 'win32')('pre-push command dispatch', () => {
  let root: string;
  let base: string;
  let head: string;

  const git = (...args: string[]): string =>
    execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid', ...args], {
      cwd: root,
      env: environment,
      encoding: 'utf8',
    }).trim();

  const runHook = (remote: string, remoteRef = 'refs/heads/topic') => {
    const log = join(root, 'commands.log');
    // Keep the real hook, Git range and policy. Only expensive gate/lane/build
    // processes are replaced at their command boundary.
    const result = spawnSync(
      'sh',
      [
        '-c',
        `npm() {
  { printf 'npm'; printf '\\t%s' "$@"; printf '\\n'; } >> "$PRE_PUSH_CALL_LOG"
}
. "$PRE_PUSH_HOOK"`,
      ],
      {
        cwd: root,
        env: {
          ...environment,
          PRE_PUSH_HOOK: join(repository, '.husky/pre-push'),
          PRE_PUSH_CALL_LOG: log,
        },
        input: `refs/heads/topic ${head} ${remoteRef} ${remote}\n`,
        encoding: 'utf8',
        timeout: 15_000,
      },
    );

    expect(result.error).toBeUndefined();
    assert.equal(result.status, 0, result.stderr);

    return {
      output: result.stdout,
      calls: existsSync(log)
        ? readFileSync(log, 'utf8')
            .trim()
            .split('\n')
            .map(line => line.split('\t'))
        : [],
    };
  };

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'exojs-pre-push-'));
    cpSync(join(repository, 'scripts'), join(root, 'scripts'), { recursive: true });
    // Lane selection now resolves the real public runtime entries from both files.
    cpSync(join(repository, 'package.json'), join(root, 'package.json'));
    const workspacePaths = 'packages/exojs-config/typescript/workspace-paths.json';
    mkdirSync(join(root, 'packages/exojs-config/typescript'), { recursive: true });
    cpSync(join(repository, workspacePaths), join(root, workspacePaths));
    mkdirSync(join(root, 'src/math'), { recursive: true });
    writeFileSync(join(root, 'src/math/Random.ts'), 'export const random = 1;\n');
    git('init', '-q');
    git('add', '-A');
    git('commit', '-q', '-m', 'base');
    base = git('rev-parse', 'HEAD');
    writeFileSync(join(root, 'src/math/Random.ts'), 'export const random = 2;\n');
    git('add', '-A');
    git('commit', '-q', '-m', 'change');
    head = git('rev-parse', 'HEAD');
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it.each(['topic', 'main', 'next'])('runs only quick gates before pushing %s', ref => {
    expect(runHook(base, `refs/heads/${ref}`).calls).toEqual([['npm', 'run', 'gates', '--', 'affected-fast', base, head]]);
  });

  it('runs no hook commands when there are no new committed files', () => {
    expect(runHook(head).calls).toEqual([]);
  });

  it('uses quick gates even if a new branch has no resolvable base', () => {
    expect(runHook('0'.repeat(40)).calls).toEqual([['npm', 'run', 'gates', '--', 'affected-fast', '', head]]);
  });

  it('treats an unchanged committed range as empty even with unrelated local edits', () => {
    mkdirSync(join(root, 'src/assets'), { recursive: true });
    writeFileSync(join(root, 'src/assets/WorkInProgress.ts'), 'export const localOnly = true;\n');
    const result = spawnSync(process.execPath, ['scripts/lanes.ts', '--pre-push', '--base', head, '--head', head, '--run'], {
      cwd: root,
      env: environment,
      encoding: 'utf8',
      timeout: 15_000,
    });

    expect(result.error).toBeUndefined();
    assert.equal(result.status, 0, result.stderr);
    expect(result.stdout).toContain('no committed files changed');
    expect(result.stdout).not.toContain('  unit:');
  });

  it('prints the deferred lane identities and CI obligation even with silent output', () => {
    mkdirSync(join(root, 'src/rendering/sprite'), { recursive: true });
    writeFileSync(join(root, 'src/rendering/sprite/Sprite.ts'), 'export const sprite = 1;\n');
    git('add', '-A');
    git('commit', '-q', '-m', 'sprite');

    const result = spawnSync(process.execPath, ['scripts/lanes.ts', '--pre-push', '--tests-only', '--base', base, '--output=silent'], {
      cwd: root,
      env: environment,
      encoding: 'utf8',
      timeout: 15_000,
    });

    expect(result.error).toBeUndefined();
    assert.equal(result.status, 0, result.stderr);
    expect([...result.stdout.matchAll(/lanes: deferred ([\w-]+) to mandatory CI\./g)].map(match => match[1])).toEqual([
      'webgl',
      'webgpu',
      'webgpu-workloads',
      'lighting-visual',
      'bench',
      'smoke',
    ]);
    expect(result.stdout).toContain('pushed commit');
    expect(result.stdout).toContain('dist (before the first lane)');
    expect(result.stdout).toContain('  unit:');
    expect(result.stdout).not.toContain('  webgl:');
  });
});
