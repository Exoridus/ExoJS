#!/usr/bin/env tsx
/**
 * Qualifies the next release before its cut, in a disposable worktree.
 *
 *   pnpm release:preflight --version 0.22.0 [--ref <revision>] [--site] [--keep]
 *
 * The preflight checks out the claim head of `--ref` (default `HEAD`) into a
 * detached worktree under the system temporary directory, installs from the
 * lockfile, writes the projection the cut would write (`projection.ts`) and
 * commits it there, and then runs the release qualification against that
 * projected tree: the lockstep and matrix gates, the release build, packing with
 * attw and the consumer smoke, the publish stage as a dry run, the legacy shim
 * and release-dist suites, the declaration and package checks, the scaffolder,
 * and the single-package path of every independent package as a dry run. Every
 * tarball a release would hand to npm is inspected for unpublishable
 * dependency specifiers. `--site` adds the production site build and the Full
 * ZIP, as the Release workflow does.
 *
 * The original working tree, its branches and tags, and the registry are never
 * changed: the projection commit exists only in the disposable worktree's
 * detached HEAD, and every command is screened by {@link assertReadOnly}. The
 * report is written below the Git common directory (`evidence.ts`), where
 * `release:cut` requires a passing one for the exact claim head and projection.
 */
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';

import { type BenchmarkEvidence, readBenchmarkEvidence, requiresBenchmarkEvidence } from './benchmark-evidence.ts';
import { type CommandInvocation, type CommandRunner, createExecRunner } from './command-runner.ts';
import {
  preflightMismatch,
  type PreflightReport,
  preflightReportPath,
  type PreflightStep,
  readPreflightReport,
  resolveClaimHead,
  writePreflightReport,
} from './evidence.ts';
import { INDEPENDENT_PACKAGES, LOCKSTEP_PACKAGES } from './lockstep-packages.ts';
import { applyProjection, blockingFindings, CORE_NAME, projectRelease, readProjectionInput, satisfiesRange } from './projection.ts';
import { readRegistryField } from './publish.ts';

/** A dependency specifier npm cannot resolve for a consumer of the published tarball. */
const UNPUBLISHABLE_SPECIFIER = /^(?:workspace|link|file|catalog|portal):/;

const PNPM_SCRIPTS =
  /^(?:install|build|pack|site:build|legacy-shims:check|test:release-dist|verify:[a-z-]+|release:(?:prepare|publish|publish-independent|bootstrap|registry-plan))$/;
const GIT_COMMANDS = new Set(['checkout', 'commit', 'diff', 'rev-parse', 'show', 'status']);

/**
 * The preflight runs only the commands it knows to be read-only outside its
 * worktree: an allowlist, not a denylist, checked for every invocation it makes,
 * including those inside in-process steps. With `worktree`, every Git and pnpm
 * command must also run inside it, except the one that creates it.
 */
export const assertReadOnly = (invocation: CommandInvocation, worktree?: string): void => {
  const { command, args } = invocation;
  let allowed = false;
  let createsWorktree = false;

  if (command === 'npm') {
    allowed = args[0] === 'view' || args[0] === 'pack' || (args[0] === 'publish' && args.includes('--dry-run'));
  } else if (command === 'pnpm') {
    const script = args[0] === '--filter' ? args[2] : args[0];

    allowed = script !== undefined && PNPM_SCRIPTS.test(script) && !args.includes('--execute');
  } else if (command === 'git') {
    let index = 0;

    while (args[index] === '-c') {
      index += 2;
    }

    createsWorktree = args[index] === 'worktree' && args[index + 1] === 'add';
    allowed = createsWorktree || GIT_COMMANDS.has(args[index] ?? '');
  }

  const canonical = (path: string): string => (existsSync(path) ? realpathSync(path) : resolve(path));

  const inside = (path: string | undefined): boolean => {
    if (path === undefined || worktree === undefined) {
      return false;
    }

    const distance = relative(canonical(worktree), canonical(path));

    return (
      distance === '' ||
      (!isAbsolute(distance) && distance !== '..' && !distance.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`))
    );
  };

  const placed = worktree === undefined || (command === 'npm' && args[0] === 'view') || createsWorktree || inside(invocation.cwd);

  if (!allowed || !placed) {
    throw new Error(
      `preflight refused ${allowed ? 'a command outside its worktree' : 'a command it does not know to be read-only'}: ${command} ${args.join(' ')}`,
    );
  }
};

/** `runner` with every invocation screened by {@link assertReadOnly}. */
export const guardRunner = (runner: CommandRunner, worktree: string): CommandRunner => ({
  run: invocation => {
    assertReadOnly(invocation, worktree);

    return runner.run(invocation);
  },
});

/** The `package.json` inside a packed npm tarball. */
export const readPackedManifest = (tarball: string): Record<string, unknown> => {
  const archive = gunzipSync(readFileSync(tarball));

  for (let offset = 0; offset + 512 <= archive.length;) {
    const header = archive.subarray(offset, offset + 512);
    const name = header.subarray(0, 100).toString('utf8').replace(/\0.*$/s, '');

    if (name === '') {
      break;
    }

    const size = Number.parseInt(header.subarray(124, 136).toString('utf8').replace(/\0.*$/s, '').trim() || '0', 8);
    const body = offset + 512;

    if (/^[^/]+\/package\.json$/.test(name)) {
      return JSON.parse(archive.subarray(body, body + size).toString('utf8')) as Record<string, unknown>;
    }

    offset = body + Math.ceil(size / 512) * 512;
  }

  throw new Error(`${tarball}: no package.json in the archive`);
};

/**
 * Why a packed manifest cannot be installed by a consumer of the release:
 * workspace-only specifiers, or an engine peer the release Core does not
 * satisfy.
 */
export const packedManifestIssues = (manifest: Record<string, unknown>, coreVersion: string): string[] => {
  const issues: string[] = [];
  const name = String(manifest['name']);

  for (const field of ['dependencies', 'peerDependencies', 'optionalDependencies']) {
    for (const [dep, spec] of Object.entries((manifest[field] as Record<string, string> | undefined) ?? {})) {
      if (UNPUBLISHABLE_SPECIFIER.test(spec)) {
        issues.push(`${name}: ${field}.${dep} is "${spec}", which no registry install can resolve`);
      }
    }
  }

  const corePeer = (manifest['peerDependencies'] as Record<string, string> | undefined)?.[CORE_NAME];

  if (name !== CORE_NAME && corePeer !== undefined && satisfiesRange(coreVersion, corePeer) === false) {
    issues.push(`${name}: peer ${CORE_NAME} "${corePeer}" excludes the release Core ${coreVersion}`);
  }

  return issues;
};

export interface StepSpec {
  readonly id: string;
  readonly title: string;
  /** A failure here makes every later step meaningless; they are skipped. */
  readonly critical: boolean;
  readonly commands?: readonly CommandInvocation[];
  /** In-process work; returns failure details, or nothing on success. */
  readonly run?: () => string | undefined;
}

export interface PreflightOptions {
  readonly rootDir: string;
  readonly version: string;
  readonly ref: string;
  readonly site: boolean;
  /** Directory the disposable worktree is created in; must not exist yet. */
  readonly worktree: string;
  readonly runner: CommandRunner;
  /** Whether the registry knows a package name, for choosing its single-package path. */
  readonly onRegistry: (name: string) => boolean;
  readonly benchmark?: BenchmarkEvidence;
}

const pnpm = (cwd: string, ...args: string[]): CommandInvocation => ({
  command: 'pnpm',
  args,
  cwd,
  // The disposable projection has its own commit. Inherited CI identities
  // describe the outer checkout and must not label this different executable.
  env: { EXOJS_REVISION: '', GITHUB_SHA: '', CI_COMMIT_SHA: '', GIT_COMMIT: '', BITBUCKET_COMMIT: '' },
});

const newestTarball = (dir: string, since: number): string | undefined =>
  readdirSync(dir)
    .filter(file => file.endsWith('.tgz'))
    .map(file => join(dir, file))
    .filter(file => statSync(file).mtimeMs >= since)
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];

/** What the projection step learned, for the report. */
export interface PreflightState {
  /** Fingerprint of the projection read at the source revision, before it was written. */
  fingerprint?: string;
}

/** The ordered qualification of a projected release. Describes the steps; {@link executeSteps} runs them. */
export const preflightSteps = (options: PreflightOptions, sourceRevision: string, state: PreflightState = {}): StepSpec[] => {
  const { rootDir, worktree: dir, version, runner } = options;
  let blockers: string[] = [];
  const steps: StepSpec[] = [
    {
      id: 'worktree',
      title: `disposable worktree at ${sourceRevision.slice(0, 12)}`,
      critical: true,
      commands: [{ command: 'git', args: ['worktree', 'add', '--detach', dir, sourceRevision], cwd: rootDir }],
    },
    {
      id: 'install',
      title: 'install from the lockfile',
      critical: true,
      commands: [pnpm(dir, 'install', '--frozen-lockfile', '--prefer-offline', '--ignore-scripts')],
    },
    {
      id: 'project',
      title: `write and commit the ${version} projection`,
      critical: true,
      run: () => {
        const projection = projectRelease(readProjectionInput(dir, version));
        const errors = projection.findings.filter(finding => finding.severity === 'error');

        state.fingerprint = projection.fingerprint;
        blockers = blockingFindings(projection.findings).map(
          finding =>
            `${finding.package ? `${finding.package}: ` : ''}${finding.message}${finding.action ? `\n  -> ${finding.action}` : ''}`,
        );

        if (errors.length > 0) {
          return errors.map(finding => `${finding.code}: ${finding.message}`).join('\n');
        }

        const written = applyProjection(dir, projection);

        if (written.length > 0) {
          const commit = runner.run({
            command: 'git',
            args: [
              '-c',
              'user.name=ExoJS release preflight',
              '-c',
              'user.email=preflight@invalid',
              'commit',
              '--no-verify',
              '--quiet',
              '-m',
              `chore(release): preflight projection to ${version}`,
              '--',
              ...written,
            ],
            cwd: dir,
          });

          if (commit.code !== 0) {
            return commit.stderr || commit.stdout;
          }
        }

        return;
      },
    },
    {
      id: 'cut-requirements',
      title: 'what the cut requires of the projection',
      // Not critical: the rest of the qualification shows what else the projected tree breaks.
      critical: false,
      run: () => (blockers.length > 0 ? blockers.join('\n') : undefined),
    },
    { id: 'lockstep', title: 'lockstep versions and peers', critical: false, commands: [pnpm(dir, 'verify:lockstep')] },
    { id: 'release-matrix', title: 'release matrix', critical: false, commands: [pnpm(dir, 'verify:release-matrix')] },
    { id: 'legacy-shims', title: 'generated legacy shims', critical: false, commands: [pnpm(dir, 'legacy-shims:check')] },
    {
      id: 'build',
      title: 'release build (Core with its runtime modules, the lockstep and the independent packages)',
      critical: true,
      // The lockstep lines are the Release workflow's; the independent packages
      // are built too because the package checks and their dry runs pack them.
      commands: [
        pnpm(dir, 'build'),
        ...[...LOCKSTEP_PACKAGES.filter(pkg => pkg.dir !== '.'), ...INDEPENDENT_PACKAGES].map(pkg =>
          pnpm(dir, '--filter', pkg.name, 'build'),
        ),
      ],
    },
  ];

  if (options.benchmark !== undefined) {
    steps.push({
      id: 'benchmark-evidence',
      title: 'validate supplied candidate benchmark evidence without acquisition',
      critical: false,
      run: () => (options.benchmark?.status === 'qualified' ? undefined : options.benchmark?.blockers.join('\n')),
    });
  }

  if (options.site) {
    steps.push({ id: 'site', title: 'production site build', critical: true, commands: [pnpm(dir, 'site:build')] });
  }

  // The site build rewrites tracked files with platform-dependent output and the
  // release freeze refuses a dirty tree; the Release workflow resets them too.
  steps.push(
    {
      id: 'reset',
      title: 'reset tracked build side effects',
      critical: true,
      commands: [{ command: 'git', args: ['checkout', '--', '.'], cwd: dir }],
    },
    {
      id: 'prepare',
      title: 'pack, hash, attw and consumer smoke of the release tarballs',
      critical: true,
      commands: [pnpm(dir, 'release:prepare', ...(options.site ? [] : ['--skip-zip']))],
    },
    {
      id: 'packed-manifests',
      title: 'packed manifests are installable from the registry',
      critical: false,
      run: () => {
        const manifestPath = join(dir, '.release', 'artifacts', 'release-manifest.json');
        const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { packages: Array<{ file: string }> };
        const issues = manifest.packages.flatMap(pkg =>
          packedManifestIssues(readPackedManifest(join(dirname(manifestPath), pkg.file)), version),
        );

        return issues.length > 0 ? issues.join('\n') : undefined;
      },
    },
    { id: 'publish-dry-run', title: 'publish stage as a dry run', critical: false, commands: [pnpm(dir, 'release:publish')] },
    {
      id: 'consumers',
      title: 'additional legacy consumers against the already qualified Core tarball',
      critical: false,
      commands: [pnpm(dir, 'verify:external-consumers', '--legacy-only', '--prepared', '.release/artifacts/release-manifest.json')],
    },
    {
      id: 'release-dist',
      title: 'release-dist suites against the projected build',
      critical: false,
      commands: [pnpm(dir, 'test:release-dist')],
    },
    {
      id: 'declarations',
      title: 'export mappings and declaration semantics',
      critical: false,
      commands: [pnpm(dir, 'verify:exports'), pnpm(dir, 'verify:declaration-imports'), pnpm(dir, 'verify:declaration-semantics')],
    },
    {
      id: 'package-policy',
      title: 'publint and pack of every published package',
      critical: false,
      commands: [pnpm(dir, 'verify:publish')],
    },
    {
      id: 'create-exo-app',
      title: 'scaffolded projects against the projected packages',
      critical: false,
      commands: [pnpm(dir, 'verify:create-exo-app')],
    },
    ...INDEPENDENT_PACKAGES.map((pkg): StepSpec => ({
      id: `independent:${pkg.name}`,
      title: `${pkg.name} through its single-package path (dry run)`,
      critical: false,
      run: () => {
        const since = Date.now() - 1000;
        const command = options.onRegistry(pkg.name) ? 'release:publish-independent' : 'release:bootstrap';
        // Independent version lines are not advanced by an engine cut. Validate
        // their current package contents without claiming that an existing
        // independent version can be republished. Real publication always checks integrity.
        const result = runner.run(pnpm(dir, command, pkg.name, '--skip-build', '--no-check-existing'));

        if (result.code !== 0) {
          return `${command} ${pkg.name}: ${(result.stderr || result.stdout).trim().split('\n').slice(-6).join('\n')}`;
        }

        const tarball = newestTarball(join(dir, pkg.dir), since);

        if (tarball === undefined) {
          return `${command} ${pkg.name} left no tarball to inspect`;
        }

        try {
          const issues = packedManifestIssues(readPackedManifest(tarball), version);

          return issues.length > 0 ? issues.join('\n') : undefined;
        } finally {
          rmSync(tarball, { force: true });
        }
      },
    })),
    { id: 'registry-plan', title: 'registry plan', critical: false, commands: [pnpm(dir, 'release:registry-plan', '--version', version)] },
  );

  return steps;
};

const tail = (text: string, lines = 15): string => text.trim().split('\n').slice(-lines).join('\n');

/** Runs the steps in order; a critical failure skips the rest, any other failure is recorded and the run goes on. */
export const executeSteps = (
  steps: readonly StepSpec[],
  runner: CommandRunner,
  onStep?: (step: PreflightStep) => void,
  interrupted: () => boolean = () => false,
): PreflightStep[] => {
  const results: PreflightStep[] = [];
  let stoppedBy: string | undefined;

  for (const step of steps) {
    const command = step.commands?.map(invocation => `${invocation.command} ${invocation.args.join(' ')}`).join(' && ') ?? '(in process)';

    if (stoppedBy === undefined && interrupted()) {
      stoppedBy = 'interrupt';
    }

    if (stoppedBy !== undefined) {
      const detail = stoppedBy === 'interrupt' ? 'skipped after an interruption' : `skipped after ${stoppedBy} failed`;

      results.push({ id: step.id, title: step.title, command, status: 'skipped', ms: 0, detail });
      onStep?.(results.at(-1)!);
      continue;
    }

    const started = Date.now();
    let failure: { detail: string; log?: string } | undefined;

    try {
      for (const invocation of step.commands ?? []) {
        assertReadOnly(invocation);
        const result = runner.run(invocation);

        if (result.code !== 0) {
          failure = { detail: tail(`${result.stdout}\n${result.stderr}`), ...(result.logPath ? { log: result.logPath } : {}) };
          break;
        }
      }

      if (failure === undefined && step.run) {
        const detail = step.run();

        if (detail !== undefined) {
          failure = { detail };
        }
      }
    } catch (error) {
      failure = { detail: (error as Error).message };
    }

    results.push({
      id: step.id,
      title: step.title,
      command,
      status: failure ? 'failed' : 'passed',
      ms: Date.now() - started,
      ...(failure ? { detail: failure.detail, ...(failure.log ? { log: failure.log } : {}) } : {}),
    });
    onStep?.(results.at(-1)!);

    if (failure && step.critical) {
      stoppedBy = step.id;
    }
  }

  return results;
};

/**
 * Removes the disposable worktree `dir` of the repository at `rootDir` and the
 * temporary directory that holds it. Deletes nothing unless `dir`'s `.git` file
 * names an administrative entry below the common directory's `worktrees/` that
 * points back at `dir`. The directory goes through Node, which unlinks pnpm's
 * junctions instead of following them; then exactly its own Git entry.
 */
export const removeWorktree = (dir: string, rootDir: string): string | undefined => {
  const parent = dirname(dir);

  const removeParent = (): void => {
    if (basename(parent).startsWith('exojs-preflight-') && existsSync(parent) && readdirSync(parent).length === 0) {
      rmdirSync(parent);
    }
  };

  if (!existsSync(dir)) {
    removeParent();

    return undefined;
  }

  try {
    const pointer = /^gitdir: (.+)$/m.exec(readFileSync(join(dir, '.git'), 'utf8'))?.[1]?.trim();
    const commonDir = resolve(rootDir, execFileSync('git', ['rev-parse', '--git-common-dir'], { cwd: rootDir, encoding: 'utf8' }).trim());
    const adminDir = pointer === undefined ? undefined : resolve(dir, pointer);
    const linked = adminDir !== undefined && dirname(adminDir) === join(commonDir, 'worktrees') && existsSync(join(adminDir, 'gitdir'));

    if (!linked || resolve(readFileSync(join(adminDir, 'gitdir'), 'utf8').trim()) !== resolve(dir, '.git')) {
      return `not removing ${dir}: it is not a linked worktree of ${rootDir}`;
    }

    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
    rmSync(adminDir, { recursive: true, force: true });
    removeParent();

    return undefined;
  } catch (error) {
    return `could not remove ${dir}: ${(error as Error).message}`;
  }
};

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const argv = process.argv.slice(2);

  const option = (name: string): string | undefined => {
    const index = argv.indexOf(name);

    return index === -1 ? undefined : argv[index + 1];
  };

  const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
  const version = option('--version');

  if (version === undefined || !/^\d+\.\d+\.\d+$/.test(version)) {
    process.stderr.write(
      'Usage: pnpm release:preflight --version X.Y.Z [--ref <revision>] [--site] [--keep] [--fresh] [--benchmark-evidence PATH]\n',
    );
    process.exit(1);
  }

  const ref = option('--ref') ?? 'HEAD';
  const sourceRevision = resolveClaimHead(rootDir, ref);
  const benchmarkPath = option('--benchmark-evidence');

  if (argv.includes('--benchmark-evidence') && (!benchmarkPath || benchmarkPath.startsWith('--'))) {
    throw new Error('--benchmark-evidence requires a benchmark.json path');
  }

  const sourceVersion = (
    JSON.parse(execFileSync('git', ['show', `${sourceRevision}:package.json`], { cwd: rootDir, encoding: 'utf8' })) as { version: string }
  ).version;
  const benchmark =
    benchmarkPath === undefined
      ? undefined
      : await readBenchmarkEvidence({ rootDir, revision: sourceRevision, version: sourceVersion, path: benchmarkPath });
  const reportPath = preflightReportPath(rootDir, version);
  const previous = readPreflightReport(reportPath);

  // Only reuse the committed default revision. Arbitrary --ref checkouts and
  // dirty manifests must go through the isolated projection before comparison.
  if (
    ref === 'HEAD' &&
    !argv.includes('--fresh') &&
    previous !== undefined &&
    previous.host.platform === `${process.platform}-${process.arch}` &&
    previous.host.node === process.version &&
    benchmark?.documentSha256 === previous.benchmark?.documentSha256 &&
    (benchmark === undefined || benchmark.status === 'qualified') &&
    execFileSync('git', ['status', '--porcelain', '--untracked-files=no'], { cwd: rootDir, encoding: 'utf8' }).trim() === ''
  ) {
    const projection = projectRelease(readProjectionInput(rootDir, version));
    const mismatch = preflightMismatch(previous, {
      version,
      claimHead: sourceRevision,
      fingerprint: projection.fingerprint,
      site: argv.includes('--site'),
    });

    if (mismatch === undefined) {
      process.stdout.write(
        `Reused passing release preflight for ${version} at ${sourceRevision}: ${reportPath}\nNo build, browser, packing or publication was repeated. Use --fresh to repeat qualification.\n`,
      );
      process.exit(0);
    }
  }

  const worktree = join(mkdtempSync(join(tmpdir(), `exojs-preflight-${version}-`)), 'repo');
  const logDirectory = join(dirname(preflightReportPath(rootDir, version)), `preflight-v${version}-logs`);
  const runner = guardRunner(createExecRunner({ logDirectory }), worktree);

  // Unlogged: an unknown name answers E404, which is the expected outcome here, not a failure.
  const quiet = guardRunner(createExecRunner(), worktree);

  const onRegistry = (name: string): boolean => {
    const result = readRegistryField(quiet, name, 'name');

    if (result.state === 'unknown') {
      throw new Error(`cannot determine whether ${name} has a Trusted Publisher target: ${result.detail}`);
    }

    return result.state === 'found' && result.value === name;
  };

  const options: PreflightOptions = {
    rootDir,
    version,
    ref,
    site: argv.includes('--site'),
    worktree,
    runner,
    onRegistry,
    ...(benchmark ? { benchmark } : {}),
  };
  const startedAt = new Date().toISOString();

  process.stdout.write(`release:preflight ${version} at ${sourceRevision.slice(0, 12)} (from ${ref}) in ${worktree}\n\n`);

  const state: PreflightState = {};
  let interrupted = false;

  process.once('SIGINT', () => {
    interrupted = true;
    process.stdout.write('\n  interrupted: finishing the current step, then cleaning up\n');
  });

  const steps = executeSteps(
    preflightSteps(options, sourceRevision, state),
    runner,
    step => {
      const mark = step.status === 'passed' ? 'ok  ' : step.status === 'failed' ? 'FAIL' : 'skip';

      process.stdout.write(`  ${mark} ${step.id.padEnd(40)} ${(step.ms / 1000).toFixed(1).padStart(6)} s  ${step.title}\n`);

      if (step.status === 'failed') {
        process.stdout.write(`${(step.detail ?? '').replace(/^/gm, '         | ')}\n${step.log ? `         full log: ${step.log}\n` : ''}`);
      }
    },
    () => interrupted,
  );

  const ok = steps.every(step => step.status === 'passed');
  const report: PreflightReport = {
    schema: 1,
    version,
    sourceRevision,
    projectionFingerprint: state.fingerprint ?? '',
    ok,
    startedAt,
    finishedAt: new Date().toISOString(),
    host: { platform: `${process.platform}-${process.arch}`, node: process.version },
    steps,
    ...(benchmark ? { benchmark } : {}),
  };

  writePreflightReport(reportPath, report);

  // The release scripts log every npm and pnpm call inside the worktree; keep them before it goes.
  if (!ok && existsSync(join(worktree, '.workspace', 'logs'))) {
    cpSync(join(worktree, '.workspace', 'logs'), join(logDirectory, 'worktree'), { recursive: true });
  }

  const cleanup = argv.includes('--keep') ? `kept ${worktree}` : (removeWorktree(worktree, rootDir) ?? 'worktree removed');

  process.stdout.write(
    `\n${ok ? 'PASSED' : 'FAILED'}: release:preflight ${version} at ${sourceRevision.slice(0, 12)}\n  report: ${reportPath}\n  ${cleanup}\n`,
  );

  if (requiresBenchmarkEvidence(version)) {
    process.stdout.write(
      '  Publication remains unqualified: this package projection is not a tagged executable. Final-tag hardware evidence and explicit review are required before npm publication.\n',
    );
  }

  process.exitCode = ok ? 0 : 1;
}
