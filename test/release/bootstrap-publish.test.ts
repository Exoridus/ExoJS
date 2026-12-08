import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { bootstrapPublish, bootstrapTargets, versionFromTarball } from '../../scripts/release/bootstrap-publish';
import { type CommandInvocation, type CommandResult, createRecordingRunner, fail, ok } from '../../scripts/release/command-runner';
import { integrityOf } from '../../scripts/release/manifest';

const repoRoot = '/repo';

/**
 * Default registry answer: `npm view <name> name` fails, which is what npm
 * does for a name it has never seen (E404). Every other call succeeds; `pnpm
 * pack` prints the tarball it wrote.
 */
const respondNewPackage =
  (packed = 'create-exo-app-0.1.0.tgz') =>
  (invocation: CommandInvocation): CommandResult => {
    if (invocation.command === 'npm' && invocation.args[0] === 'view') {
      return fail('E404 Not found');
    }

    if (invocation.command === 'pnpm' && invocation.args[0] === 'pack') {
      return ok(`Tarball Details\n${packed}\n`);
    }

    return ok();
  };

const npmCalls = (invocations: CommandInvocation[], verb: string): CommandInvocation[] =>
  invocations.filter(invocation => invocation.command === 'npm' && invocation.args[0] === verb);

describe('bootstrapTargets', () => {
  it('offers every extension and every independent package, and never Core', () => {
    const names = bootstrapTargets().map(target => target.name);

    expect(names).toContain('@codexo/exojs-tiled');
    expect(names).toContain('@codexo/exojs-build');
    expect(names).not.toContain('@codexo/exojs');
    // Runtime modules ship inside the Core tarball, so no name of theirs,
    // private or retired, is ever published on its own.
    expect(names.filter(name => name.startsWith('@codexo/exojs-module-') || name === '@codexo/exojs-tilemap-physics')).toEqual([]);
    // The scaffolder is on the engine's lockstep line, so the coordinated
    // release owns it - bootstrap publish must not offer it.
    expect(names).not.toContain('create-exo-app');
  });

  it('marks the lockstep line so a caller can tell the two version lines apart', () => {
    const targets = bootstrapTargets();

    expect(targets.find(t => t.name === '@codexo/exojs-tiled')?.lockstep).toBe(true);
    expect(targets.find(t => t.name === '@codexo/exojs-build')?.lockstep).toBe(false);
  });
});

describe('versionFromTarball', () => {
  it('reads the version out of the packed file name, scoped or not, prerelease or not', () => {
    expect(versionFromTarball('create-exo-app-0.1.0.tgz')).toBe('0.1.0');
    expect(versionFromTarball('codexo-exojs-tilemap-physics-0.15.3.tgz')).toBe('0.15.3');
    expect(versionFromTarball('codexo-exojs-tilemap-physics-0.16.0-rc.1.tgz')).toBe('0.16.0-rc.1');
    expect(versionFromTarball('not-a-tarball.txt')).toBeUndefined();
  });
});

describe('bootstrapPublish', () => {
  it('builds, packs and publishes, in that order, and reports the version', () => {
    const runner = createRecordingRunner(respondNewPackage());
    const report = bootstrapPublish('@codexo/eslint-plugin-exojs', { dryRun: true, skipBuild: false }, runner, repoRoot);

    expect(report.ok).toBe(true);
    expect(report.version).toBe('0.1.0');
    expect(runner.invocations.map(i => `${i.command} ${i.args[0]}`)).toEqual(['npm view', 'pnpm --filter', 'pnpm pack', 'npm publish']);
    expect(runner.invocations.find(i => i.args[0] === 'pack')?.args).toEqual(['pack', '--config.ignore-scripts=true']);
  });

  it('never passes --provenance, because the name has no trusted publisher yet', () => {
    const runner = createRecordingRunner(respondNewPackage());

    bootstrapPublish('@codexo/eslint-plugin-exojs', { dryRun: false, skipBuild: false }, runner, repoRoot);

    expect(npmCalls(runner.invocations, 'publish')[0]?.args).not.toContain('--provenance');
    expect(npmCalls(runner.invocations, 'publish')[0]?.args).toContain('--access');
  });

  it('carries --dry-run by default and drops it only when the caller executes', () => {
    const dry = createRecordingRunner(respondNewPackage());
    const live = createRecordingRunner(respondNewPackage());

    bootstrapPublish('@codexo/eslint-plugin-exojs', { dryRun: true, skipBuild: false }, dry, repoRoot);
    bootstrapPublish('@codexo/eslint-plugin-exojs', { dryRun: false, skipBuild: false }, live, repoRoot);

    expect(npmCalls(dry.invocations, 'publish')[0]?.args).toContain('--dry-run');
    expect(npmCalls(live.invocations, 'publish')[0]?.args).not.toContain('--dry-run');
  });

  it('refuses a name that is already on the registry and names the path to use instead', () => {
    const runner = createRecordingRunner(invocation => (invocation.args[0] === 'view' ? ok('@codexo/exojs-tiled\n') : ok()));
    const report = bootstrapPublish('@codexo/exojs-tiled', { dryRun: true, skipBuild: false }, runner, repoRoot);

    expect(report.ok).toBe(false);
    expect(report.failedStep).toBe('registry-check');
    expect(report.reason).toMatch(/coordinated release/);
    expect(npmCalls(runner.invocations, 'publish')).toHaveLength(0);
  });

  it('refuses a package that is in neither release registry', () => {
    const runner = createRecordingRunner(respondNewPackage());
    const report = bootstrapPublish('@codexo/exojs-not-a-package', { dryRun: true, skipBuild: false }, runner, repoRoot);

    expect(report.ok).toBe(false);
    expect(report.failedStep).toBe('resolve');
    expect(runner.invocations).toHaveLength(0);
  });

  it('stops at the failing step and publishes nothing', () => {
    const buildFails = createRecordingRunner(invocation => {
      if (invocation.command === 'npm' && invocation.args[0] === 'view') {
        return fail('E404');
      }

      if (invocation.command === 'pnpm') {
        return fail('tsc exited 2');
      }

      return ok();
    });
    const report = bootstrapPublish('@codexo/eslint-plugin-exojs', { dryRun: true, skipBuild: false }, buildFails, repoRoot);

    expect(report.ok).toBe(false);
    expect(report.failedStep).toBe('build');
    expect(report.reason).toBe('tsc exited 2');
    expect(buildFails.invocations.some(i => i.args[0] === 'pack')).toBe(false);
  });

  it('reports a pack that produced no tarball rather than publishing something unnamed', () => {
    const runner = createRecordingRunner(invocation => {
      if (invocation.command === 'npm' && invocation.args[0] === 'view') {
        return fail('E404');
      }

      if (invocation.command === 'pnpm' && invocation.args[0] === 'pack') {
        return ok('Tarball Details\n');
      }

      return ok();
    });
    const report = bootstrapPublish('@codexo/eslint-plugin-exojs', { dryRun: true, skipBuild: false }, runner, repoRoot);

    expect(report.ok).toBe(false);
    expect(report.failedStep).toBe('pack');
    expect(npmCalls(runner.invocations, 'publish')).toHaveLength(0);
  });

  it('skips the build when asked, for a dist that is already current', () => {
    const runner = createRecordingRunner(respondNewPackage());

    bootstrapPublish('@codexo/eslint-plugin-exojs', { dryRun: true, skipBuild: true }, runner, repoRoot);

    expect(runner.invocations.some(i => i.args[0] === '--filter')).toBe(false);
  });

  it('packs and publishes from the package directory, not the repo root', () => {
    const runner = createRecordingRunner(respondNewPackage());

    bootstrapPublish('@codexo/eslint-plugin-exojs', { dryRun: true, skipBuild: false }, runner, repoRoot);

    expect(runner.invocations.find(i => i.args[0] === 'pack')?.cwd).toBe('/repo/packages/eslint-plugin-exojs');
    expect(npmCalls(runner.invocations, 'publish')[0]?.cwd).toBe('/repo/packages/eslint-plugin-exojs');
  });

  it('tells the operator to register the trusted publisher afterwards', () => {
    const runner = createRecordingRunner(respondNewPackage());
    const report = bootstrapPublish('@codexo/eslint-plugin-exojs', { dryRun: false, skipBuild: false }, runner, repoRoot);

    expect(report.followUp).toMatch(/trusted publisher/i);
  });
});

describe('bootstrapPublish - release mode, for the packages off the lockstep line', () => {
  // Release mode publishes the independent line. `create-exo-app` is on the
  // engine's lockstep line now - the version it scaffolds is its own - so these
  // use the ESLint plugin, which stays independent.
  const respondKnownPackage =
    (published: string[] = []) =>
    (invocation: CommandInvocation): CommandResult => {
      if (invocation.command === 'npm' && invocation.args[0] === 'view') {
        const query = invocation.args[1] ?? '';

        // `npm view <name> name` echoes the full name; the registry check
        // compares it exactly.
        if (!query.includes('@', 1)) {
          return ok('@codexo/eslint-plugin-exojs\n');
        }

        const version = query.split('@').at(-1) ?? '';

        return published.includes(version) ? ok(`${version}\n`) : fail('E404');
      }

      if (invocation.command === 'pnpm' && invocation.args[0] === 'pack') {
        return ok('codexo-eslint-plugin-exojs-0.1.0.tgz\n');
      }

      return ok();
    };

  it('publishes a new version with provenance, once a trusted publisher can exist', () => {
    const runner = createRecordingRunner(respondKnownPackage());
    const report = bootstrapPublish('@codexo/eslint-plugin-exojs', { dryRun: false, skipBuild: false, mode: 'release' }, runner, repoRoot);

    expect(report.ok).toBe(true);
    expect(npmCalls(runner.invocations, 'publish')[0]?.args).toContain('--provenance');
  });

  it.each([true, false])('compares bytes before accepting a published version (matching=%s)', matching => {
    const root = mkdtempSync(join(tmpdir(), 'exo-independent-integrity-'));
    const directory = join(root, 'packages/eslint-plugin-exojs');
    mkdirSync(directory, { recursive: true });
    const tarball = join(directory, 'codexo-eslint-plugin-exojs-0.1.0.tgz');
    writeFileSync(tarball, 'prepared bytes');
    const runner = createRecordingRunner(invocation =>
      invocation.args[2] === 'dist.integrity'
        ? ok(matching ? integrityOf(tarball) : 'sha512-different')
        : respondKnownPackage(['0.1.0'])(invocation),
    );

    try {
      const report = bootstrapPublish('@codexo/eslint-plugin-exojs', { dryRun: false, skipBuild: false, mode: 'release' }, runner, root);

      expect(report.ok).toBe(matching);
      expect(report.status).toBe(matching ? 'already-published' : 'conflict');
      expect(npmCalls(runner.invocations, 'publish')).toHaveLength(0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('does not publish when registry availability cannot establish absence', () => {
    const runner = createRecordingRunner(invocation =>
      invocation.args[2] === 'version' ? fail('npm error code E503\nnpm error registry unavailable') : respondKnownPackage()(invocation),
    );
    const report = bootstrapPublish('@codexo/eslint-plugin-exojs', { dryRun: false, skipBuild: false, mode: 'release' }, runner, repoRoot);

    expect(report.ok).toBe(false);
    expect(report.failedStep).toBe('registry-check');
    expect(report.reason).toContain('registry unavailable');
    expect(npmCalls(runner.invocations, 'publish')).toHaveLength(0);
  });

  it('keeps the actual npm error and recovery instead of its debug-log footer', () => {
    const runner = createRecordingRunner(invocation =>
      invocation.command === 'npm' && invocation.args[0] === 'publish'
        ? fail(
            'npm error code E403\nnpm error 403 Publishing access denied\nnpm error A complete log of this run can be found in: /gone/debug.log',
          )
        : respondKnownPackage()(invocation),
    );
    const report = bootstrapPublish('@codexo/eslint-plugin-exojs', { dryRun: false, skipBuild: false, mode: 'release' }, runner, repoRoot);

    expect(report.reason).toBe('403 Publishing access denied');
    expect(report.failure?.kind).toBe('permission');
    expect(report.failure?.advice).toContain('Trusted Publisher');
  });

  it('can validate independent package contents without republishing their existing version', () => {
    const runner = createRecordingRunner(respondKnownPackage(['0.1.0']));
    const report = bootstrapPublish(
      '@codexo/eslint-plugin-exojs',
      { dryRun: true, skipBuild: true, checkExisting: false, mode: 'release' },
      runner,
      repoRoot,
    );
    expect(report.ok).toBe(true);
    expect(report.status).toBe('dry-run');
    expect(npmCalls(runner.invocations, 'publish')[0]?.args).toContain('--dry-run');
    const forbidden = bootstrapPublish(
      '@codexo/eslint-plugin-exojs',
      { dryRun: false, skipBuild: true, checkExisting: false, mode: 'release' },
      runner,
      repoRoot,
    );
    expect(forbidden.ok).toBe(false);
    expect(forbidden.reason).toContain('only be skipped for a dry run');
  });

  it('refuses a lockstep package, which the coordinated release owns', () => {
    const runner = createRecordingRunner(invocation => (invocation.args[0] === 'view' ? ok('@codexo/exojs-tiled\n') : ok()));
    const report = bootstrapPublish('@codexo/exojs-tiled', { dryRun: true, skipBuild: false, mode: 'release' }, runner, repoRoot);

    expect(report.ok).toBe(false);
    expect(report.reason).toMatch(/coordinated release publishes it/);
  });

  it('refuses a name that does not exist yet and points at the bootstrap', () => {
    const runner = createRecordingRunner(respondNewPackage());
    const report = bootstrapPublish('@codexo/eslint-plugin-exojs', { dryRun: true, skipBuild: false, mode: 'release' }, runner, repoRoot);

    expect(report.ok).toBe(false);
    expect(report.reason).toMatch(/bootstrap publish first/);
  });
});
