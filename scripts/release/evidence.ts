/**
 * Where release qualification evidence lives and which commit it describes.
 *
 * Evidence is bound to the commit it was produced on. Commits that change only
 * release claim files - the changelog and the parity matrix - cannot change what
 * was qualified, so they are walked back over: the changelog can be reviewed and
 * the parity matrix recorded in either order after a preflight without making
 * the other stale.
 *
 * Preflight reports are written below the Git common directory, so a preflight
 * run in one linked worktree is visible to the cut run in another, and nothing
 * lands in a working tree.
 */
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

import type { BenchmarkEvidence } from './benchmark-evidence.ts';
import { CHANGELOG_PATH } from './changelog.ts';
import { INDEPENDENT_PACKAGES } from './lockstep-packages.ts';
import { EVIDENCE_PATH } from './parity-evidence.ts';

/** Files a release claim may change after qualification without invalidating it. */
export const CLAIM_PATHS: readonly string[] = [CHANGELOG_PATH, EVIDENCE_PATH];

const git = (rootDir: string, args: readonly string[]): string =>
  execFileSync('git', args, { cwd: rootDir, encoding: 'utf8', stdio: 'pipe' }).trim();

/**
 * The commits from `revision` down to its claim head: `revision` first, then
 * every commit below it while the one above changed only {@link CLAIM_PATHS},
 * ending with the newest commit whose change is not confined to them.
 * Evidence measured on any of them describes the same source tree.
 */
export const claimChain = (rootDir: string, revision = 'HEAD'): string[] => {
  const chain = [git(rootDir, ['rev-parse', `${revision}^{commit}`])];

  for (;;) {
    const head = chain.at(-1)!;
    let parent: string;

    try {
      // `~1` rather than `^`: cmd.exe treats a trailing `^` as its escape character.
      parent = git(rootDir, ['rev-parse', `${head}~1`]);
    } catch {
      return chain;
    }

    const changed = git(rootDir, ['diff', '--name-only', parent, head]).split('\n').filter(Boolean);

    if (changed.length === 0 || changed.some(path => !CLAIM_PATHS.includes(path))) {
      return chain;
    }

    chain.push(parent);
  }
};

/** The full SHA of the newest commit at or below `revision` whose change is not confined to {@link CLAIM_PATHS}. */
export const resolveClaimHead = (rootDir: string, revision = 'HEAD'): string => claimChain(rootDir, revision).at(-1)!;

export interface PreflightStep {
  readonly id: string;
  readonly title: string;
  readonly command: string;
  readonly status: 'passed' | 'failed' | 'skipped';
  readonly ms: number;
  /** Last lines of output for a failed step, or why it was skipped. */
  readonly detail?: string;
  /** Complete output of the step. */
  readonly log?: string;
}

export interface PreflightReport {
  readonly schema: 1;
  readonly version: string;
  /** Claim head of the qualified source revision. */
  readonly sourceRevision: string;
  readonly projectionFingerprint: string;
  readonly ok: boolean;
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly host: { readonly platform: string; readonly node: string };
  readonly steps: readonly PreflightStep[];
  /** Optional candidate-source evidence, revalidated independently of projected package checks. */
  readonly benchmark?: BenchmarkEvidence;
}

/** Coverage required before a report can be used by the cut, regardless of its `ok` flag. */
export const requiredPreflightSteps = (site = false): readonly string[] => [
  'worktree',
  'install',
  'project',
  'cut-requirements',
  'lockstep',
  'release-matrix',
  'legacy-shims',
  'build',
  ...(site ? ['site'] : []),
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
];

const reportStructureValid = (report: Partial<PreflightReport>): report is PreflightReport =>
  report.schema === 1 &&
  typeof report.version === 'string' &&
  /^\d+\.\d+\.\d+$/.test(report.version) &&
  typeof report.sourceRevision === 'string' &&
  /^[0-9a-f]{40}$/.test(report.sourceRevision) &&
  typeof report.projectionFingerprint === 'string' &&
  /^[0-9a-f]{64}$/.test(report.projectionFingerprint) &&
  typeof report.ok === 'boolean' &&
  typeof report.startedAt === 'string' &&
  typeof report.finishedAt === 'string' &&
  Number.isFinite(Date.parse(report.startedAt)) &&
  Number.isFinite(Date.parse(report.finishedAt)) &&
  Date.parse(report.finishedAt) >= Date.parse(report.startedAt) &&
  typeof report.host?.platform === 'string' &&
  typeof report.host.node === 'string' &&
  Array.isArray(report.steps) &&
  report.steps.every(
    step =>
      step !== null &&
      typeof step === 'object' &&
      typeof step.id === 'string' &&
      typeof step.title === 'string' &&
      typeof step.command === 'string' &&
      ['passed', 'failed', 'skipped'].includes(step.status) &&
      Number.isFinite(step.ms) &&
      step.ms >= 0,
  );

/** Absolute path of the preflight report for `version` of the repository at `rootDir`. */
export const preflightReportPath = (rootDir: string, version: string): string =>
  resolve(rootDir, git(rootDir, ['rev-parse', '--git-common-dir']), 'exojs-release', `preflight-v${version}.json`);

/** The report at `path`; `undefined` when it is missing, unreadable or not a complete schema-1 report. */
export const readPreflightReport = (path: string): PreflightReport | undefined => {
  if (!existsSync(path)) {
    return undefined;
  }

  try {
    const report = JSON.parse(readFileSync(path, 'utf8')) as Partial<PreflightReport>;

    return reportStructureValid(report) ? report : undefined;
  } catch {
    return undefined;
  }
};

export const writePreflightReport = (path: string, report: PreflightReport): void => {
  mkdirSync(dirname(path), { recursive: true });
  const history = join(dirname(path), `${basename(path, '.json')}-history`);
  mkdirSync(history, { recursive: true });
  const id = `${report.startedAt.replaceAll(':', '-')}-${randomUUID()}`;
  const contents = `${JSON.stringify(report, null, 2)}\n`;
  writeFileSync(join(history, `${id}.json`), contents, { flag: 'wx' });
  const temporary = `${path}.${id}.tmp`;
  writeFileSync(temporary, contents, { flag: 'wx' });
  renameSync(temporary, path);
};

/**
 * Why `report` does not qualify the cut of `expected.version` at
 * `expected.claimHead` with `expected.fingerprint`, or `undefined` when it does.
 */
export const preflightMismatch = (
  report: PreflightReport | undefined,
  expected: { readonly version: string; readonly claimHead: string; readonly fingerprint: string; readonly site?: boolean },
): string | undefined => {
  if (report === undefined) {
    return `no preflight report for ${expected.version}`;
  }

  if (report.version !== expected.version) {
    return `the report qualifies ${report.version}, not ${expected.version}`;
  }

  if (!report.ok) {
    const failed = report.steps.filter(step => step.status === 'failed').map(step => step.id);

    return `the preflight of ${report.sourceRevision.slice(0, 9)} failed (${failed.join(', ') || 'incomplete'})`;
  }

  if (report.sourceRevision !== expected.claimHead) {
    return `the preflight qualified ${report.sourceRevision.slice(0, 9)}, the cut would release ${expected.claimHead.slice(0, 9)}`;
  }

  if (report.projectionFingerprint !== expected.fingerprint) {
    return 'the manifests the cut would write differ from the ones the preflight qualified';
  }

  if (!reportStructureValid(report)) {
    return 'the preflight report is malformed or incomplete';
  }

  const ids = report.steps.map(step => step.id);
  const missing = requiredPreflightSteps(expected.site).filter(id => !ids.includes(id));

  if (new Set(ids).size !== ids.length || missing.length > 0 || report.steps.some(step => step.status !== 'passed')) {
    return `the preflight coverage is incomplete${missing.length ? ` (missing ${missing.join(', ')})` : ' (duplicate, failed or skipped steps)'}`;
  }

  if (report.benchmark !== undefined && (report.benchmark.status !== 'qualified' || !ids.includes('benchmark-evidence'))) {
    return 'the explicitly supplied benchmark evidence did not qualify';
  }

  return undefined;
};
