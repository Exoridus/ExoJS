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
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';

import { type CommandInvocation, type CommandRunner, createExecRunner } from './command-runner.ts';
import { type PreflightReport, preflightReportPath, type PreflightStep, resolveClaimHead, writePreflightReport } from './evidence.ts';
import { INDEPENDENT_PACKAGES, LOCKSTEP_PACKAGES } from './lockstep-packages.ts';
import { applyProjection, blockingFindings, CORE_NAME, projectRelease, readProjectionInput, satisfiesRange } from './projection.ts';

/** A dependency specifier npm cannot resolve for a consumer of the published tarball. */
const UNPUBLISHABLE_SPECIFIER = /^(?:workspace|link|file|catalog|portal):/;

/** Commands that change a registry, a remote or a shared ref. The preflight never runs one. */
export const assertReadOnly = (invocation: CommandInvocation): void => {
  const [first = '', second = ''] = invocation.args;
  const joined = invocation.args.join(' ');
  const refused =
    (invocation.command === 'npm' && first === 'publish' && !invocation.args.includes('--dry-run')) ||
    (invocation.command === 'npm' && ['dist-tag', 'deprecate', 'unpublish', 'owner', 'access'].includes(first)) ||
    (invocation.command === 'git' && ['push', 'tag', 'fetch', 'pull'].includes(first)) ||
    (invocation.command === 'git' && first === 'branch') ||
    (invocation.command === 'gh' &&
      !(first === 'api' || (first === 'run' && second === 'list') || (first === 'release' && second === 'view'))) ||
    (invocation.command === 'pnpm' &&
      /\brelease:(?:cut|publish|publish-independent|bootstrap)\b/.test(joined) &&
      invocation.args.includes('--execute')) ||
    (invocation.command === 'pnpm' && /\brelease:cut\b/.test(joined));

  if (refused) {
    throw new Error(`preflight refused a mutating command: ${invocation.command} ${joined}`);
  }
};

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
}

const pnpm = (cwd: string, ...args: string[]): CommandInvocation => ({ command: 'pnpm', args, cwd });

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
      commands: [pnpm(dir, 'install', '--frozen-lockfile', '--prefer-offline')],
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
      title: 'external consumers, legacy shims included',
      critical: false,
      commands: [pnpm(dir, 'verify:external-consumers')],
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
        const result = runner.run(pnpm(dir, command, pkg.name));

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
): PreflightStep[] => {
  const results: PreflightStep[] = [];
  let stoppedBy: string | undefined;

  for (const step of steps) {
    const command = step.commands?.map(invocation => `${invocation.command} ${invocation.args.join(' ')}`).join(' && ') ?? '(in process)';

    if (stoppedBy !== undefined) {
      results.push({ id: step.id, title: step.title, command, status: 'skipped', ms: 0, detail: `skipped after ${stoppedBy} failed` });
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
 * Removes the disposable worktree: the directory through Node, which unlinks
 * pnpm's junctions instead of following them, then exactly its own Git
 * administrative entry.
 */
export const removeWorktree = (dir: string): string | undefined => {
  let adminDir: string | undefined;

  try {
    adminDir = execFileSync('git', ['rev-parse', '--absolute-git-dir'], { cwd: dir, encoding: 'utf8', stdio: 'pipe' }).trim();
  } catch {
    adminDir = undefined;
  }

  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });

    if (adminDir !== undefined && /[\\/]worktrees[\\/][^\\/]+$/.test(adminDir)) {
      rmSync(adminDir, { recursive: true, force: true });
    }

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
    process.stderr.write('Usage: pnpm release:preflight --version X.Y.Z [--ref <revision>] [--site] [--keep]\n');
    process.exit(1);
  }

  const ref = option('--ref') ?? 'HEAD';
  const sourceRevision = resolveClaimHead(rootDir, ref);
  const worktree = join(mkdtempSync(join(tmpdir(), `exojs-preflight-${version}-`)), 'repo');
  const logDirectory = join(dirname(preflightReportPath(rootDir, version)), `preflight-v${version}-logs`);
  const runner = createExecRunner({ logDirectory });

  const onRegistry = (name: string): boolean => {
    const result = runner.run({ command: 'npm', args: ['view', name, 'name'] });

    return result.code === 0 && result.stdout.trim() === name;
  };

  const options: PreflightOptions = { rootDir, version, ref, site: argv.includes('--site'), worktree, runner, onRegistry };
  const startedAt = new Date().toISOString();

  process.stdout.write(`release:preflight ${version} at ${sourceRevision.slice(0, 12)} (from ${ref}) in ${worktree}\n\n`);

  const state: PreflightState = {};
  const steps = executeSteps(preflightSteps(options, sourceRevision, state), runner, step => {
    const mark = step.status === 'passed' ? 'ok  ' : step.status === 'failed' ? 'FAIL' : 'skip';

    process.stdout.write(`  ${mark} ${step.id.padEnd(40)} ${(step.ms / 1000).toFixed(1).padStart(6)} s  ${step.title}\n`);

    if (step.status === 'failed') {
      process.stdout.write(`${(step.detail ?? '').replace(/^/gm, '         | ')}\n${step.log ? `         full log: ${step.log}\n` : ''}`);
    }
  });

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
  };

  const reportPath = preflightReportPath(rootDir, version);
  writePreflightReport(reportPath, report);

  // The release scripts log every npm and pnpm call inside the worktree; keep them before it goes.
  if (!ok && existsSync(join(worktree, '.workspace', 'logs'))) {
    cpSync(join(worktree, '.workspace', 'logs'), join(logDirectory, 'worktree'), { recursive: true });
  }

  const cleanup = argv.includes('--keep') ? `kept ${worktree}` : (removeWorktree(worktree) ?? 'worktree removed');

  process.stdout.write(
    `\n${ok ? 'PASSED' : 'FAILED'}: release:preflight ${version} at ${sourceRevision.slice(0, 12)}\n  report: ${reportPath}\n  ${cleanup}\n`,
  );
  process.exitCode = ok ? 0 : 1;
}
