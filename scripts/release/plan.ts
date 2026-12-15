#!/usr/bin/env tsx
/**
 * Release plan and status: one read-only report of what the release of a
 * version would do, what has already happened and what remains.
 *
 *   pnpm release:plan                      # the version Core carries now
 *   pnpm release:plan --version 0.22.0     # the next release, before its cut
 *   pnpm release:plan --offline            # skip registry, GitHub and remote Git
 *   pnpm release:plan --json               # machine-readable facts and assessment
 *   pnpm release:plan --check              # CI: project the next patch and minor
 *
 * Every fact is read from its owner on each run - the manifests and tags in Git,
 * npm, the GitHub check runs, workflow runs and releases, and the preflight
 * report - so the report cannot drift from them. Nothing here publishes,
 * commits, tags, fetches or writes outside standard output. A fact that cannot
 * be read is reported as unknown, never as passed.
 *
 * Exits 1 when the release has a blocker, or with `--check` when a projection
 * has an error.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { qualifiedMainRun, qualifiedVerdict, type ReleaseTrustJob, type ReleaseTrustRun } from '../ci/trust.ts';
import { type BenchmarkEvidence, readBenchmarkEvidence, requiresBenchmarkEvidence } from './benchmark-evidence.ts';
import { CHANGELOG_PATH, hasCuttableChangelog } from './changelog.ts';
import { latestReleaseTag } from './changelogFromCommits.ts';
import { type AsyncCommandRunner, createAsyncExecRunner } from './command-runner.ts';
import { claimChain, preflightMismatch, preflightReportPath, readPreflightReport, resolveClaimHead } from './evidence.ts';
import { generateChangelog } from './generate-changelog.ts';
import { RUNTIME_MODULES } from './lockstep-packages.ts';
import { integrityOf, type ReleaseManifest } from './manifest.ts';
import { readEvidence, staleEvidenceReasons } from './parity-evidence.ts';
import {
  blockingFindings,
  CORE_NAME,
  type Finding,
  nextVersions,
  projectRelease,
  readProjectionInput,
  type ReleaseProjection,
} from './projection.ts';

export type Unknown = 'unknown';

export interface RegistryState {
  readonly name: string;
  readonly version: string;
  readonly exists: boolean | Unknown;
  readonly published: boolean | Unknown;
  /** `dist.integrity` of the published version. */
  readonly integrity?: string;
}

export interface IndependentState {
  readonly name: string;
  readonly version: string;
  readonly versionAtLastTag?: string;
  readonly changedSinceLastTag: boolean | Unknown;
}

export interface WorkflowRunState {
  readonly id: number;
  readonly status: string;
  readonly conclusion: string;
  readonly url: string;
  readonly attempt: number;
}

export interface ReleaseFacts {
  readonly version: string;
  readonly offline: boolean;
  readonly lastTag?: string;
  readonly head: {
    readonly sha: string;
    readonly claimHead: string;
    readonly branch: string;
    readonly dirty: readonly string[];
    readonly onMain: boolean | Unknown;
  };
  readonly projection: ReleaseProjection;
  readonly subpaths:
    | { readonly current: readonly string[]; readonly added: readonly string[]; readonly removed: readonly string[] }
    | Unknown;
  readonly independent: readonly IndependentState[];
  readonly changelog: { readonly cuttable: boolean; readonly pendingEntries: number | Unknown };
  readonly parity: { readonly stale: readonly string[] };
  readonly preflight: { readonly path: string; readonly mismatch?: string; readonly finishedAt?: string };
  readonly benchmark?: BenchmarkEvidence;
  readonly tag: { readonly local?: string; readonly remote: string | null | Unknown };
  /** Green `verdict` check on the commit the release tags (the tag, or the claim head before the cut). */
  readonly verdict: boolean | Unknown;
  readonly registry: readonly RegistryState[];
  /** Integrity of the locally prepared tarballs, when `.release/artifacts` holds this version. */
  readonly artifacts?: { readonly revision: string; readonly integrity: Readonly<Record<string, string>> };
  readonly workflow: WorkflowRunState | null | Unknown;
  readonly githubRelease: { readonly url: string; readonly assets: readonly string[] } | null | Unknown;
  readonly pages: { readonly status: string; readonly conclusion: string; readonly url: string } | null | Unknown;
  readonly nextContainsTag: boolean | Unknown;
  /** Whether the Release workflow can publish an independent package (its `independent_package` input). */
  readonly independentDispatch: boolean;
}

export type ReleasePhase = 'invalid' | 'pre-cut' | 'cut' | 'tagged' | 'publishing' | 'partially-published' | 'published' | 'complete';

export interface Assessment {
  readonly phase: ReleasePhase;
  readonly blockers: readonly Finding[];
  readonly warnings: readonly Finding[];
  readonly info: readonly Finding[];
  /** Commands or decisions that move the release forward, in order. */
  readonly nextActions: readonly string[];
}

/** Assets the Release workflow attaches to the GitHub release. */
export const releaseAssets = (version: string): string[] => [
  `exojs-v${version}-full.zip`,
  `exojs-v${version}-full.zip.sha256`,
  'exojs-full.zip',
  'checksums.sha256',
  'release-manifest.json',
];

const published = (facts: ReleaseFacts): RegistryState[] => {
  const due = new Set(facts.projection.packages.filter(pkg => pkg.publish).map(pkg => pkg.name));

  return facts.registry.filter(state => due.has(state.name) && state.version === facts.version);
};

/** Pure evaluation of {@link ReleaseFacts}; everything the report concludes comes from here. */
export const assessRelease = (facts: ReleaseFacts): Assessment => {
  const findings: Finding[] = [...facts.projection.findings];
  const actions: string[] = [];
  const { version, projection } = facts;
  const tag = `v${version}`;

  const add = (finding: Finding): void => {
    findings.push(finding);
  };

  const finalBenchmarkRequired = requiresBenchmarkEvidence(version) && projection.kind === 'current';

  if (requiresBenchmarkEvidence(version) && projection.kind !== 'current') {
    add({
      severity: 'info',
      code: 'benchmark-final-runtime',
      message:
        'Publication will require one qualified campaign on the final tagged production executable. Candidate evidence remains optional and cannot qualify the later version bump or rebuilt npm tarball.',
    });
  }

  if (
    facts.benchmark?.status !== 'qualified' &&
    (facts.benchmark?.requested || finalBenchmarkRequired || (facts.benchmark !== undefined && !requiresBenchmarkEvidence(version)))
  ) {
    add({
      severity: finalBenchmarkRequired || facts.benchmark?.requested ? 'required' : 'warning',
      code: 'benchmark-evidence',
      message:
        facts.benchmark?.blockers.join('; ') ||
        'Canonical final-runtime hardware benchmark evidence is required before v0.22+ publication.',
      action: facts.benchmark?.path
        ? `pnpm bench --qualify=${JSON.stringify(facts.benchmark.path)} (${facts.benchmark.missingCellIds.length} mandatory cells missing; acquisition requires an explicit pnpm bench --complete request)`
        : 'Run pnpm bench on the final tagged production executable, then pass --benchmark-evidence PATH and submit its bundle for maintainer review. Candidate evidence cannot qualify the final npm tarball. Release planning never starts measurements.',
    });
  }

  const independentAction = (name: string): string =>
    facts.independentDispatch
      ? `gh workflow run release.yml --ref ${tag} -f tag=${tag} -f independent_package=${name}`
      : `pnpm release:publish-independent ${name} --execute`;

  // A due package without a readable registry state is unknown, never "not published".
  const dueNames = projection.packages.filter(pkg => pkg.publish).map(pkg => pkg.name);
  const due = published(facts);
  const registryRead = !facts.offline && dueNames.every(name => due.some(state => state.name === name && state.published !== 'unknown'));
  const onRegistry = due.filter(state => state.published === true);

  if (!registryRead) {
    add({
      severity: 'warning',
      code: 'registry-unread',
      message: facts.offline
        ? 'offline: the registry state of the release was not read'
        : 'the registry state of some packages could not be read',
      action: 'Run pnpm release:plan online before acting on publication state.',
    });
  }

  for (const state of due) {
    const local = facts.artifacts?.integrity[state.name];

    if (state.published === true && local !== undefined && state.integrity !== undefined && state.integrity !== local) {
      add({
        severity: 'error',
        code: 'registry-integrity-conflict',
        package: state.name,
        message: `${state.name}@${version} is on the registry with different bytes than the prepared tarball`,
        action:
          'Never republish a version. Publish the remaining packages from the artifacts of the run that published this one, or release a new patch version.',
      });
    }
  }

  if (facts.subpaths !== 'unknown' && facts.subpaths.removed.length > 0 && projection.kind !== 'current') {
    add({
      severity: projection.kind === 'patch' ? 'required' : 'warning',
      code: 'subpath-removed',
      package: CORE_NAME,
      message: `removes public subpath(s) ${facts.subpaths.removed.join(', ')} since ${facts.lastTag ?? 'the last release'}`,
      action:
        projection.kind === 'patch'
          ? 'A patch release must keep every public subpath; release it as a minor version.'
          : 'Name the replacement of each removed subpath under a breaking change in the changelog.',
    });
  }

  for (const pkg of facts.independent) {
    if (pkg.changedSinceLastTag === true && pkg.versionAtLastTag === pkg.version) {
      add({
        severity: 'info',
        code: 'independent-unreleased-changes',
        package: pkg.name,
        message: `changed since ${facts.lastTag ?? 'the last release'} but still at ${pkg.version}; bump it to publish the change`,
      });
    }

    const registry = facts.registry.find(state => state.name === pkg.name && state.version === pkg.version);

    if (registry?.exists === false) {
      add({
        severity: 'info',
        code: 'independent-not-on-registry',
        package: pkg.name,
        message: 'has never been published; its first version needs release:bootstrap',
      });
    } else if (registry?.published === false) {
      add({
        severity: 'info',
        code: 'independent-unpublished',
        package: pkg.name,
        message: `${pkg.version} is not on the registry; publish it after the coordinated release`,
        action: independentAction(pkg.name),
      });
    }
  }

  /** What the cut itself checks before it writes anything. */
  const cutRequirements = (): void => {
    if (facts.head.dirty.length > 0) {
      add({
        severity: 'required',
        code: 'dirty-tree',
        message: `${facts.head.dirty.length} changed file(s) in the working tree: ${facts.head.dirty.slice(0, 5).join(', ')}`,
        action: 'Commit or set the changes aside; the preflight and the cut qualify committed revisions only.',
      });
    }

    if (facts.tag.remote === 'unknown') {
      add({
        severity: 'warning',
        code: 'remote-tag-unknown',
        message: `could not read the remote tags; ${tag} may already exist on origin`,
      });
    }

    if (!facts.changelog.cuttable) {
      add({ severity: 'required', code: 'changelog-missing', message: `${CHANGELOG_PATH} has no [Unreleased] section` });
    } else if (typeof facts.changelog.pendingEntries === 'number' && facts.changelog.pendingEntries > 0) {
      add({
        severity: 'info',
        code: 'changelog-pending',
        message: `${facts.changelog.pendingEntries} squash commit(s) since ${facts.lastTag ?? 'the last tag'} are not in the changelog yet`,
        action: 'pnpm release:changelog --write, review the wording and commit it (the cut otherwise stops to do this)',
      });
    }

    if (facts.parity.stale.length > 0) {
      add({
        severity: 'required',
        code: 'parity-stale',
        message: `parity evidence is not current: ${facts.parity.stale.join('; ')}`,
        action: 'pnpm test:parity && pnpm test:parity:firefox, then commit test/rendering/parity/evidence.json',
      });
    }

    if (facts.preflight.mismatch !== undefined) {
      add({
        severity: 'required',
        code: 'preflight-missing',
        message: facts.preflight.mismatch,
        action: `pnpm release:preflight --version ${version}`,
      });
    }

    if (facts.head.onMain === false) {
      add({
        severity: 'warning',
        code: 'not-on-main',
        message: `HEAD ${facts.head.sha.slice(0, 9)} is not on origin/main (as of the last fetch)`,
        action: 'Merge next into main before the cut; the Release workflow publishes only commits on main.',
      });
    }

    if (facts.verdict === false) {
      add({ severity: 'warning', code: 'verdict-missing', message: `no green verdict check on ${facts.head.claimHead.slice(0, 9)} yet` });
    }
  };

  const cutActions = (cut: string): void => {
    const blockers = blockingFindings(findings);

    actions.push(
      ...(blockers.length === 0
        ? [cut, `git push origin HEAD:main, wait for the green verdict, then git push origin refs/tags/${tag}`]
        : blockers.map(finding => finding.action ?? finding.message)),
    );
  };

  let phase: ReleasePhase;

  if (projection.findings.some(finding => finding.severity === 'error')) {
    phase = 'invalid';
  } else if (projection.kind !== 'current') {
    phase = 'pre-cut';

    if (facts.tag.local !== undefined || (typeof facts.tag.remote === 'string' && facts.tag.remote !== 'unknown')) {
      add({
        severity: 'error',
        code: 'tag-exists',
        message: `${tag} already exists before the cut`,
        action: 'Choose the next unused version.',
      });
    }

    for (const state of due.filter(entry => entry.published === true)) {
      add({
        severity: 'error',
        code: 'version-on-registry',
        package: state.name,
        message: `${state.name}@${version} is already on the registry`,
        action: 'Choose the next unused version.',
      });
    }

    for (const state of due.filter(entry => entry.exists === false)) {
      add({
        severity: 'required',
        code: 'bootstrap-required',
        package: state.name,
        message: 'does not exist on the registry; Trusted Publishing cannot create it',
        action: `pnpm release:bootstrap ${state.name} --execute, then configure its Trusted Publisher`,
      });
    }

    cutRequirements();
    cutActions(`pnpm release:cut --version ${version}`);
  } else if (facts.tag.local === undefined && (facts.tag.remote === null || facts.tag.remote === 'unknown')) {
    phase = 'cut';
    cutRequirements();
    cutActions(`pnpm release:cut --version ${version} (the packages already carry ${version}; the cut stamps and tags)`);
  } else if (facts.tag.remote === null || facts.tag.remote === 'unknown') {
    phase = 'tagged';

    // Unknown includes a bump commit GitHub has not seen yet: it still has to reach main first.
    if (facts.verdict !== true) {
      actions.push(`git push origin HEAD:main and wait for the green verdict on ${facts.tag.local?.slice(0, 9) ?? 'the tag commit'}`);
    }

    actions.push(`git push origin refs/tags/${tag}`);

    if (facts.tag.remote === 'unknown') {
      add({ severity: 'warning', code: 'remote-tag-unknown', message: 'could not read the remote tags; the tag may already be pushed' });
    }
  } else {
    if (facts.tag.local !== undefined && facts.tag.local !== facts.tag.remote) {
      add({
        severity: 'error',
        code: 'tag-diverged',
        message: `local ${tag} is ${facts.tag.local.slice(0, 9)}, origin has ${facts.tag.remote.slice(0, 9)}`,
        action: 'Inspect both commits. Never move a tag whose packages are already published.',
      });
    }

    const pending = registryRead ? due.filter(state => state.published !== true) : [];
    const allPublished = registryRead && pending.length === 0;
    const run = facts.workflow;
    const release = facts.githubRelease;

    if (!registryRead || onRegistry.length === 0) {
      phase = 'publishing';
    } else if (pending.length > 0) {
      phase = 'partially-published';
      add({
        severity: 'warning',
        code: 'partially-published',
        message: `published: ${onRegistry.map(state => state.name).join(', ')}; pending: ${pending.map(state => state.name).join(', ')}`,
        action: 'npm publication is per package, never atomic: resume it, which skips the identical versions already published.',
      });
    } else {
      const releaseComplete =
        release !== null && release !== 'unknown' && releaseAssets(version).every(asset => release.assets.includes(asset));

      phase = releaseComplete && facts.nextContainsTag === true ? 'complete' : 'published';
    }

    if (registryRead && pending.length > 0 && run !== 'unknown') {
      if (run === null) {
        actions.push(`gh workflow run release.yml --ref ${tag} -f tag=${tag}`);
      } else if (run.status !== 'completed') {
        actions.push(`wait for the Release run ${run.url} (${run.status})`);
      } else if (run.conclusion !== 'success') {
        actions.push(`gh run rerun ${run.id} --failed (reuses the prepared artifacts of attempt ${run.attempt}; inspect ${run.url} first)`);
      }
    }

    if (allPublished) {
      if (release === 'unknown') {
        add({ severity: 'warning', code: 'github-release-unknown', message: `could not read the GitHub release for ${tag}` });
      } else {
        const missing = release === null ? releaseAssets(version) : releaseAssets(version).filter(asset => !release.assets.includes(asset));
        const rerun =
          run !== null && run !== 'unknown' ? `gh run rerun ${run.id} --failed` : `gh workflow run release.yml --ref ${tag} -f tag=${tag}`;

        if (missing.length > 0) {
          add({
            severity: 'warning',
            code: 'github-release-incomplete',
            message: release === null ? `no GitHub release for ${tag}` : `the GitHub release lacks ${missing.join(', ')}`,
            action: `${rerun} (republishing is skipped for identical versions)`,
          });
          actions.push(rerun);
        }
      }

      if (facts.pages === null) {
        add({ severity: 'info', code: 'pages-not-deployed', message: `no Deploy Pages run for ${tag} yet` });
      } else if (facts.pages !== 'unknown' && facts.pages.status === 'completed' && facts.pages.conclusion !== 'success') {
        add({
          severity: 'warning',
          code: 'pages-failed',
          message: `Deploy Pages concluded ${facts.pages.conclusion}`,
          action: `inspect and re-run ${facts.pages.url}`,
        });
      }

      if (facts.nextContainsTag === false) {
        actions.push('git switch next && git pull && git merge --ff-only main && git push');
      }

      for (const pkg of facts.independent) {
        const state = facts.registry.find(entry => entry.name === pkg.name && entry.version === pkg.version);

        if (state?.published === false && state.exists === true) {
          actions.push(independentAction(pkg.name));
        }
      }
    }
  }

  const severity = (finding: Finding): number => ['error', 'required', 'warning', 'info'].indexOf(finding.severity);
  const sorted = [...findings].sort((a, b) => severity(a) - severity(b));

  return {
    phase,
    blockers: blockingFindings(sorted),
    warnings: sorted.filter(finding => finding.severity === 'warning'),
    info: sorted.filter(finding => finding.severity === 'info'),
    nextActions: [...new Set(actions)],
  };
};

// ── Fact gathering ────────────────────────────────────────────────────────

const gitText = (rootDir: string, args: readonly string[]): string | undefined => {
  try {
    return execFileSync('git', args, { cwd: rootDir, encoding: 'utf8', stdio: 'pipe' }).trim();
  } catch {
    return undefined;
  }
};

const isAncestor = (rootDir: string, commit: string, ref: string): boolean | Unknown => {
  if (gitText(rootDir, ['rev-parse', '--verify', '--quiet', ref]) === undefined) {
    return 'unknown';
  }

  try {
    execFileSync('git', ['merge-base', '--is-ancestor', commit, ref], { cwd: rootDir, stdio: 'ignore' });

    return true;
  } catch {
    return false;
  }
};

const exportKeys = (manifestText: string | undefined): string[] | undefined =>
  manifestText === undefined
    ? undefined
    : Object.keys((JSON.parse(manifestText) as { exports?: Record<string, unknown> }).exports ?? {}).filter(
        key => key !== './package.json',
      );

const parseJson = <T>(text: string): T | undefined => {
  try {
    return JSON.parse(text) as T;
  } catch {
    return undefined;
  }
};

const registryState = async (runner: AsyncCommandRunner, name: string, version: string): Promise<RegistryState> => {
  const [versions, integrity] = await Promise.all([
    runner.run({ command: 'npm', args: ['view', name, 'versions', '--json'] }),
    runner.run({ command: 'npm', args: ['view', `${name}@${version}`, 'dist.integrity'] }),
  ]);
  const notFound = /E404|404 Not Found/.test(versions.stderr + versions.stdout);

  if (versions.code !== 0) {
    return { name, version, exists: notFound ? false : 'unknown', published: notFound ? false : 'unknown' };
  }

  const list = parseJson<string[] | string>(versions.stdout);
  const all = Array.isArray(list) ? list : typeof list === 'string' ? [list] : undefined;

  if (all === undefined) {
    return { name, version, exists: true, published: 'unknown' };
  }

  const isPublished = all.includes(version);
  const sri = integrity.code === 0 ? integrity.stdout.trim() : '';

  return { name, version, exists: true, published: isPublished, ...(isPublished && sri ? { integrity: sri } : {}) };
};

const ghJson = async <T>(runner: AsyncCommandRunner, rootDir: string, args: readonly string[]): Promise<T | null | Unknown> => {
  const result = await runner.run({ command: 'gh', args, cwd: rootDir });

  if (result.code !== 0) {
    return /not found|no releases? found|HTTP 404/i.test(result.stderr) ? null : 'unknown';
  }

  return parseJson<T>(result.stdout) ?? 'unknown';
};

/** Planning applies the same exact-run trust policy as the publication gate. */
export const readTrustedCiVerdict = async (runner: AsyncCommandRunner, rootDir: string, sha: string): Promise<boolean | Unknown> => {
  const [repository, inventory] = await Promise.all([
    ghJson<{ nameWithOwner: string }>(runner, rootDir, ['repo', 'view', '--json', 'nameWithOwner']),
    ghJson<{ workflow_runs: ReleaseTrustRun[] }>(runner, rootDir, [
      'api',
      `repos/{owner}/{repo}/actions/runs?head_sha=${sha}&event=push&per_page=100`,
    ]),
  ]);

  if (
    !repository ||
    repository === 'unknown' ||
    !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository.nameWithOwner) ||
    !inventory ||
    inventory === 'unknown' ||
    !Array.isArray(inventory.workflow_runs)
  ) {
    return 'unknown';
  }

  let unreadable = false;

  for (const run of inventory.workflow_runs.filter(candidate => qualifiedMainRun(candidate, sha, repository.nameWithOwner))) {
    const jobs = await ghJson<{ jobs: ReleaseTrustJob[] }>(runner, rootDir, [
      'api',
      `repos/${repository.nameWithOwner}/actions/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=100`,
    ]);

    if (!jobs || jobs === 'unknown' || !Array.isArray(jobs.jobs)) {
      unreadable = true;

      continue;
    }

    if (jobs.jobs.some(job => qualifiedVerdict(job, run))) {
      return true;
    }
  }

  return unreadable ? 'unknown' : false;
};

export interface GatherOptions {
  readonly rootDir: string;
  readonly version: string;
  readonly offline: boolean;
  readonly runner?: AsyncCommandRunner;
  readonly benchmarkEvidence?: string;
}

/** Reads every fact {@link assessRelease} needs. Network facts are `unknown` when offline or unreadable. */
export const gatherReleaseFacts = async (options: GatherOptions): Promise<ReleaseFacts> => {
  const { rootDir, version, offline } = options;
  const runner = options.runner ?? createAsyncExecRunner();
  const tag = `v${version}`;
  const input = readProjectionInput(rootDir, version);
  const projection = projectRelease(input);
  const sha = gitText(rootDir, ['rev-parse', 'HEAD']) ?? 'unknown';
  const claimHead = resolveClaimHead(rootDir);
  const dirty = (gitText(rootDir, ['diff', '--name-only', 'HEAD', '--']) ?? '').split('\n').filter(Boolean);
  let lastTag: string | undefined;

  try {
    lastTag = latestReleaseTag(rootDir);
  } catch {
    lastTag = undefined;
  }

  const currentExports = exportKeys(readFileSync(resolve(rootDir, 'package.json'), 'utf8')) ?? [];
  const taggedExports = lastTag ? exportKeys(gitText(rootDir, ['show', `${lastTag}:package.json`])) : undefined;
  const subpaths =
    taggedExports === undefined
      ? ('unknown' as const)
      : {
          current: currentExports,
          added: currentExports.filter(key => !taggedExports.includes(key)),
          removed: taggedExports.filter(key => !currentExports.includes(key)),
        };

  const independent: IndependentState[] = input.independent.map(pkg => {
    const atTag = lastTag
      ? parseJson<{ version: string }>(gitText(rootDir, ['show', `${lastTag}:${pkg.dir}/package.json`]) ?? '')
      : undefined;
    const changed =
      lastTag === undefined
        ? ('unknown' as const)
        : (gitText(rootDir, ['diff', '--name-only', lastTag, 'HEAD', '--', pkg.dir]) ?? '').length > 0;

    return { name: pkg.name, version: pkg.version, ...(atTag ? { versionAtLastTag: atTag.version } : {}), changedSinceLastTag: changed };
  });

  const changelogText = readFileSync(resolve(rootDir, CHANGELOG_PATH), 'utf8');
  let pendingEntries: number | Unknown;

  try {
    const generated = generateChangelog(rootDir, { write: false });
    pendingEntries = generated.rendered.length === 0 ? 0 : generated.rendered.split('\n').filter(line => line.startsWith('- ')).length;
  } catch {
    pendingEntries = 'unknown';
  }

  const reportPath = preflightReportPath(rootDir, version);
  const report = readPreflightReport(reportPath);
  const mismatch = preflightMismatch(report, { version, claimHead, fingerprint: projection.fingerprint });
  const localTag = gitText(rootDir, ['rev-parse', '--verify', '--quiet', `refs/tags/${tag}^{commit}`]);
  const benchmark = await readBenchmarkEvidence({
    rootDir,
    revision: localTag ?? sha,
    version: localTag ? version : projection.currentVersion,
    path: options.benchmarkEvidence,
  });

  let artifacts: ReleaseFacts['artifacts'];
  const manifestPath = resolve(rootDir, '.release', 'artifacts', 'release-manifest.json');

  if (existsSync(manifestPath)) {
    const manifest = parseJson<ReleaseManifest>(readFileSync(manifestPath, 'utf8'));

    if (manifest?.version === version) {
      const integrity: Record<string, string> = {};

      for (const pkg of manifest.packages) {
        const file = resolve(dirname(manifestPath), pkg.file);

        if (existsSync(file)) {
          integrity[pkg.name] = integrityOf(file);
        }
      }

      artifacts = { revision: manifest.revision, integrity };
    }
  }

  const base = {
    version,
    offline,
    ...(lastTag ? { lastTag } : {}),
    head: {
      sha,
      claimHead,
      branch: gitText(rootDir, ['branch', '--show-current']) || '(detached)',
      dirty,
      onMain: isAncestor(rootDir, sha, 'origin/main'),
    },
    projection,
    subpaths,
    independent,
    changelog: { cuttable: hasCuttableChangelog(changelogText, version), pendingEntries },
    parity: { stale: staleEvidenceReasons(readEvidence(rootDir), claimChain(rootDir)) },
    preflight: { path: reportPath, ...(mismatch ? { mismatch } : {}), ...(report ? { finishedAt: report.finishedAt } : {}) },
    benchmark,
    independentDispatch: /^\s+independent_package:/m.test(readFileSync(resolve(rootDir, '.github', 'workflows', 'release.yml'), 'utf8')),
    ...(artifacts ? { artifacts } : {}),
  };

  if (offline) {
    return {
      ...base,
      tag: { ...(localTag ? { local: localTag } : {}), remote: 'unknown' },
      verdict: 'unknown',
      registry: [],
      workflow: 'unknown',
      githubRelease: 'unknown',
      pages: 'unknown',
      nextContainsTag: localTag ? isAncestor(rootDir, localTag, 'origin/next') : 'unknown',
    };
  }

  const targets = [
    ...projection.packages.filter(pkg => pkg.publish).map(pkg => ({ name: pkg.name, version: pkg.to })),
    ...independent.map(pkg => ({ name: pkg.name, version: pkg.version })),
  ];
  const remoteTags = runner.run({
    command: 'git',
    args: ['ls-remote', '--tags', 'origin', `refs/tags/${tag}`, `refs/tags/${tag}^{}`],
    cwd: rootDir,
  });
  const [registry, remote, workflowRuns, githubRelease, pagesRuns] = await Promise.all([
    Promise.all(targets.map(target => registryState(runner, target.name, target.version))),
    remoteTags,
    ghJson<Array<{ databaseId: number; status: string; conclusion: string; url: string; attempt: number; event: string }>>(
      runner,
      rootDir,
      [
        'run',
        'list',
        '--workflow',
        'release.yml',
        '--branch',
        tag,
        '--limit',
        '10',
        '--json',
        'databaseId,status,conclusion,url,attempt,event',
      ],
    ),
    ghJson<{ url: string; assets: Array<{ name: string }> }>(runner, rootDir, ['release', 'view', tag, '--json', 'url,assets']),
    ghJson<Array<{ headSha: string; status: string; conclusion: string; url: string }>>(runner, rootDir, [
      'run',
      'list',
      '--workflow',
      'deploy-pages.yml',
      '--limit',
      '30',
      '--json',
      'headSha,status,conclusion,url',
    ]),
  ]);

  const remoteLines = remote.code === 0 ? remote.stdout.split('\n').filter(Boolean) : undefined;
  const peeled = remoteLines?.find(line => line.endsWith('^{}')) ?? remoteLines?.[0];
  const remoteSha: string | null | Unknown = remoteLines === undefined ? 'unknown' : peeled ? peeled.split(/\s+/)[0]! : null;
  const taggedCommit = typeof remoteSha === 'string' && remoteSha !== 'unknown' ? remoteSha : (localTag ?? claimHead);
  const verdict = await readTrustedCiVerdict(runner, rootDir, taggedCommit);
  // The tag push starts the coordinated run; a dispatch may also publish one independent package.
  const run = Array.isArray(workflowRuns) ? (workflowRuns.find(entry => entry.event === 'push') ?? workflowRuns[0] ?? null) : workflowRuns;
  const pages = Array.isArray(pagesRuns) ? (pagesRuns.find(entry => entry.headSha === taggedCommit) ?? null) : pagesRuns;

  return {
    ...base,
    tag: { ...(localTag ? { local: localTag } : {}), remote: remoteSha },
    verdict,
    registry,
    workflow:
      run === null || run === 'unknown'
        ? run
        : { id: run.databaseId, status: run.status, conclusion: run.conclusion, url: run.url, attempt: run.attempt },
    githubRelease:
      githubRelease === null || githubRelease === 'unknown'
        ? githubRelease
        : { url: githubRelease.url, assets: githubRelease.assets.map(asset => asset.name) },
    pages,
    nextContainsTag: isAncestor(rootDir, taggedCommit, 'origin/next'),
  };
};

// ── Rendering ─────────────────────────────────────────────────────────────

const show = (value: unknown): string =>
  value === 'unknown' ? 'unknown' : value === true ? 'yes' : value === false ? 'no' : String(value);

const renderFinding = (finding: Finding): string[] => [
  `  [${finding.severity}] ${finding.package ? `${finding.package}: ` : ''}${finding.message}`,
  ...(finding.action ? [`      -> ${finding.action}`] : []),
];

export const renderPlan = (facts: ReleaseFacts, assessment: Assessment): string => {
  const { projection } = facts;
  const lines = [
    `ExoJS release v${facts.version} - ${assessment.phase}${facts.offline ? ' (offline: registry, GitHub and remote tags not read)' : ''}`,
    '',
    `  current ${projection.currentVersion} -> ${facts.version} (${projection.kind}); last tag ${facts.lastTag ?? 'none'}`,
    `  HEAD ${facts.head.sha.slice(0, 12)} on ${facts.head.branch}; claim head ${facts.head.claimHead.slice(0, 12)}; dirty files ${facts.head.dirty.length}; on origin/main ${show(facts.head.onMain)}`,
    `  tag local ${facts.tag.local?.slice(0, 12) ?? 'none'}, origin ${show(facts.tag.remote === null ? 'none' : facts.tag.remote)}; verdict ${show(facts.verdict)}`,
    `  projection ${projection.fingerprint.slice(0, 16)}; preflight ${facts.preflight.mismatch ?? `qualified (${facts.preflight.finishedAt ?? '?'})`}`,
    ...(facts.benchmark
      ? [
          `  benchmark ${facts.benchmark.status}; runtime ${facts.benchmark.runtimeRevision ?? 'unqualified'}; harness ${facts.benchmark.harnessRevision ?? 'unknown'}; missing mandatory cells ${facts.benchmark.missingCellIds.length}`,
        ]
      : []),
    '',
    'Packages (publish order):',
  ];

  for (const pkg of projection.packages) {
    const registry = facts.registry.find(state => state.name === pkg.name && state.version === pkg.to);
    const peers = Object.entries(pkg.peers).map(([dep, range]) => `${dep} ${range.from} -> ${range.to}`);

    lines.push(
      `  ${pkg.publish ? '+' : '='} ${pkg.name} ${pkg.from}${pkg.from === pkg.to ? '' : ` -> ${pkg.to}`}${peers.length ? ` [peer ${peers.join(', ')}]` : ''}${pkg.publish ? '' : ` (kept: ${pkg.reason})`}${registry ? ` registry: ${registry.published === true ? 'published' : registry.exists === false ? 'missing name' : show(registry.published === false ? 'unpublished' : registry.published)}` : ''}`,
    );
  }

  lines.push('', 'Private runtime modules (in the Core tarball):');
  lines.push(`  ${RUNTIME_MODULES.map(module => `@codexo/exojs/${module.subpath}`).join(', ')}`);

  if (facts.subpaths !== 'unknown' && (facts.subpaths.added.length > 0 || facts.subpaths.removed.length > 0)) {
    lines.push(`  public subpaths since ${facts.lastTag}: +[${facts.subpaths.added.join(', ')}] -[${facts.subpaths.removed.join(', ')}]`);
  }

  lines.push('', 'Independent packages (never published by the coordinated release):');

  for (const pkg of facts.independent) {
    const registry = facts.registry.find(state => state.name === pkg.name && state.version === pkg.version);

    lines.push(
      `  ${pkg.name} ${pkg.version}; changed since ${facts.lastTag ?? 'last tag'}: ${show(pkg.changedSinceLastTag)}${registry ? `; registry: ${registry.exists === false ? 'missing name' : registry.published === true ? 'published' : registry.published === false ? 'unpublished' : 'unknown'}` : ''}`,
    );
  }

  if (facts.workflow !== 'unknown' || facts.githubRelease !== 'unknown' || facts.pages !== 'unknown') {
    lines.push('', 'Delivery:');
    lines.push(
      `  Release workflow: ${facts.workflow === null ? 'none' : facts.workflow === 'unknown' ? 'unknown' : `${facts.workflow.status}/${facts.workflow.conclusion || '-'} ${facts.workflow.url}`}`,
    );
    lines.push(
      `  GitHub release: ${facts.githubRelease === null ? 'none' : facts.githubRelease === 'unknown' ? 'unknown' : facts.githubRelease.url}`,
    );
    lines.push(
      `  Pages deployment: ${facts.pages === null ? 'none' : facts.pages === 'unknown' ? 'unknown' : `${facts.pages.status}/${facts.pages.conclusion || '-'} ${facts.pages.url}`}`,
    );
    lines.push(`  next contains the release: ${show(facts.nextContainsTag)}`);
  }

  for (const [title, list] of [
    ['Blockers', assessment.blockers],
    ['Warnings', assessment.warnings],
    ['Info', assessment.info],
  ] as const) {
    if (list.length > 0) {
      lines.push('', `${title}:`, ...list.flatMap(renderFinding));
    }
  }

  lines.push(
    '',
    'Next:',
    ...(assessment.nextActions.length ? assessment.nextActions.map(action => `  ${action}`) : ['  nothing; the release is complete']),
  );

  return `${lines.join('\n')}\n`;
};

/**
 * `--check`: the projections of the next patch and minor release, judged
 * offline from the manifests alone. Fails only on errors - a projection that is
 * wrong whatever happens before the cut. What a future cut will require is
 * reported, not failed: it cannot be resolved before that version is chosen.
 */
export const checkProjections = (rootDir: string): { ok: boolean; text: string } => {
  const current = (JSON.parse(readFileSync(resolve(rootDir, 'package.json'), 'utf8')) as { version: string }).version;
  const next = nextVersions(current);
  const lines: string[] = [];
  let ok = true;

  for (const [kind, version] of [
    ['patch', next.patch],
    ['minor', next.minor],
  ] as const) {
    const projection = projectRelease(readProjectionInput(rootDir, version));
    const errors = projection.findings.filter(finding => finding.severity === 'error');
    ok &&= errors.length === 0;
    lines.push(
      `next ${kind} ${current} -> ${version}: ${errors.length ? 'ERROR' : 'ok'} (${projection.packages.filter(pkg => pkg.publish).length} packages)`,
    );
    lines.push(...projection.findings.filter(finding => finding.severity !== 'info').flatMap(renderFinding));
  }

  return { ok, text: `${lines.join('\n')}\n` };
};

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const argv = process.argv.slice(2);
  const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

  if (argv.includes('--check')) {
    const result = checkProjections(rootDir);
    process.stdout.write(result.text);
    process.exitCode = result.ok ? 0 : 1;
  } else {
    const versionIndex = argv.indexOf('--version');
    const version =
      versionIndex === -1
        ? (JSON.parse(readFileSync(resolve(rootDir, 'package.json'), 'utf8')) as { version: string }).version
        : (argv[versionIndex + 1] ?? '');
    const benchmarkIndex = argv.indexOf('--benchmark-evidence');
    const benchmarkEvidence = benchmarkIndex === -1 ? undefined : argv[benchmarkIndex + 1];

    if (benchmarkIndex !== -1 && (!benchmarkEvidence || benchmarkEvidence.startsWith('--'))) {
      throw new Error('--benchmark-evidence requires a benchmark.json path');
    }

    const facts = await gatherReleaseFacts({
      rootDir,
      version,
      offline: argv.includes('--offline'),
      ...(benchmarkEvidence ? { benchmarkEvidence } : {}),
    });
    const assessment = assessRelease(facts);

    process.stdout.write(argv.includes('--json') ? `${JSON.stringify({ facts, assessment }, null, 2)}\n` : renderPlan(facts, assessment));
    process.exitCode = assessment.blockers.length > 0 ? 1 : 0;
  }
}
