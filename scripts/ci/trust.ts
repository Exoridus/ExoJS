import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { extractZip, readZipEntries } from '../pages/archive-safety.ts';
import { openChannelArchive, verifyDigest } from '../pages/channel-artifact.ts';
import { INDEPENDENT_PACKAGES } from '../release/lockstep-packages.ts';
import { assertPromotableTree, BUILD_ARTIFACT_PATH, type BuildArtifact, verifyBuildArtifact } from './build-artifact.ts';

export interface ReleaseTrustRun {
  readonly id: number;
  readonly run_attempt: number;
  readonly path: string;
  readonly head_sha: string;
  readonly head_branch: string;
  readonly event: string;
  readonly status: string;
  readonly conclusion: string | null;
  readonly repository: { readonly full_name: string };
  readonly head_repository: { readonly full_name: string };
}

export interface ReleaseTrustJob {
  readonly run_id: number;
  readonly head_sha: string;
  readonly name: string;
  readonly status: string;
  readonly conclusion: string | null;
}

interface RunArtifact {
  readonly id: number;
  readonly name: string;
  readonly expired: boolean;
  readonly digest?: string;
}

export const retainedArtifactId = (artifacts: readonly RunArtifact[], name: string): number | undefined =>
  artifacts
    .filter(artifact => artifact.name === name && !artifact.expired && /^sha256:[a-f0-9]{64}$/.test(artifact.digest ?? ''))
    .map(artifact => artifact.id)
    .filter(id => Number.isSafeInteger(id) && id > 0)
    .sort((a, b) => b - a)[0];

/** Only successful repository CI on an integration branch may supply release artifacts. */
export const qualifiedIntegrationRun = (run: ReleaseTrustRun, sha: string, repository: string): boolean =>
  Number.isSafeInteger(run?.id) &&
  run.id > 0 &&
  Number.isSafeInteger(run.run_attempt) &&
  run.run_attempt > 0 &&
  run.path === '.github/workflows/ci.yml' &&
  (run.event === 'push' || run.event === 'workflow_dispatch') &&
  (run.head_branch === 'main' || run.head_branch === 'next') &&
  run.head_sha === sha &&
  run.repository?.full_name === repository &&
  run.head_repository?.full_name === repository &&
  run.status === 'completed' &&
  run.conclusion === 'success';

/** A same-named external check cannot substitute for the job in the trusted run. */
export const qualifiedVerdict = (job: ReleaseTrustJob, run: ReleaseTrustRun): boolean =>
  job?.run_id === run.id &&
  job.head_sha === run.head_sha &&
  job.name === 'verdict' &&
  job.status === 'completed' &&
  job.conclusion === 'success';

type Query = <T>(endpoint: string) => T;
interface Candidate {
  run: ReleaseTrustRun;
  dist: RunArtifact;
  reports?: RunArtifact;
  site?: RunArtifact;
}

const artifact = (items: RunArtifact[], name: string): RunArtifact | undefined => {
  const id = retainedArtifactId(items, name);

  return id === undefined ? undefined : items.find(item => item.id === id);
};

const checkRun = (api: Query, repository: string, run: ReleaseTrustRun, requireTests = false): RunArtifact[] => {
  if (!qualifiedIntegrationRun(run, run.head_sha, repository)) {
    throw new Error('Production outputs require successful repository CI on main or next.');
  }

  const { jobs } = api<{ jobs: ReleaseTrustJob[] }>(`runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=100`);

  if (!jobs.some(job => qualifiedVerdict(job, run))) {
    throw new Error('The selected CI attempt has no successful verdict.');
  }

  if (requireTests) {
    const passed = new Set(
      jobs
        .filter(job => job.run_id === run.id && job.head_sha === run.head_sha && job.status === 'completed' && job.conclusion === 'success')
        .map(job => job.name),
    );

    for (const name of [
      'test (unit)',
      'test (unit-packages)',
      'test (unit-perf)',
      'coverage',
      'skip-budget',
      'gates (typecheck)',
      'gates (sync)',
      'gates (lint)',
    ]) {
      if (!passed.has(name)) {
        throw new Error(`Missing prior qualification for ${name}.`);
      }
    }
  }

  const { artifacts } = api<{ artifacts: RunArtifact[] }>(`runs/${run.id}/artifacts?per_page=100`);

  if (run.event === 'workflow_dispatch' && !artifact(artifacts, 'full-qualification')) {
    throw new Error('Missing full qualification marker.');
  }

  return artifacts;
};

type Purpose = 'promotion' | 'build' | 'release' | 'measure' | 'independent';

/** A different source can supply bytes, never the missing verdict for a release checkout. */
export const findProduction = (root: string, repository: string, api: Query, purpose: Purpose): Candidate | undefined => {
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  const runs = (filter: string): ReleaseTrustRun[] =>
    api<{ workflow_runs: ReleaseTrustRun[] }>(`workflows/ci.yml/runs?${filter}&per_page=30`).workflow_runs;

  if (purpose === 'release' || purpose === 'measure' || purpose === 'independent') {
    const current = runs(`head_sha=${head}`).find(
      run =>
        run.head_sha === head &&
        (run.event === 'push' || run.event === 'workflow_dispatch') &&
        (run.head_branch === 'main' || (purpose === 'measure' && run.head_branch === 'next')),
    );

    if (!current) {
      throw new Error('No CI for this candidate. Wait for integration CI or request full qualification.');
    }

    const items = checkRun(api, repository, current);
    const dist = artifact(items, 'dist');
    const site = items
      .filter(item => {
        const prefix = `ci-site-stable-${head}-`;
        const attempt = item.name.slice(prefix.length);

        return (
          item.name.startsWith(prefix) &&
          /^[1-9]\d*$/.test(attempt) &&
          Number(attempt) <= current.run_attempt &&
          artifact(items, item.name)?.id === item.id
        );
      })
      .sort((a, b) => b.id - a.id)[0];

    // A later manual full CI build can embed a different BuildInfo revision.
    // Prefer the actual measured producer after checking the current verdict.
    if (purpose === 'release') {
      const result = JSON.parse(readFileSync(join(root, 'packages/exojs-bench/results/release.json'), 'utf8'));
      const measured = result.execution?.runtime?.revision;

      if (typeof measured === 'string' && /^[a-f0-9]{7,40}$/.test(measured) && !head.startsWith(measured)) {
        const sha = execFileSync('git', ['rev-parse', '--verify', `${measured}^{commit}`], { cwd: root, encoding: 'utf8' }).trim();
        assertPromotableTree(root, sha, head, true);

        for (const run of runs(`head_sha=${sha}&status=success`)) {
          if (!qualifiedIntegrationRun(run, sha, repository)) {
            continue;
          }

          try {
            const original = artifact(checkRun(api, repository, run), 'dist');

            if (original) {
              return { run, dist: original, ...(site ? { site } : {}) };
            }
          } catch (error) {
            // A partial manual run can precede an eligible push for this producer.
            console.log(`Ineligible producer CI ${run.id}: ${String(error)}`);
          }
        }
      }
    }

    if (dist) {
      return { run: current, dist, ...(site ? { site } : {}) };
    }
  }

  const filter = purpose === 'promotion' ? 'branch=next&' : '';

  for (const run of runs(`${filter}event=push&status=success`)) {
    if (
      run.event !== 'push' ||
      (purpose === 'promotion' && run.head_branch !== 'next') ||
      !qualifiedIntegrationRun(run, run.head_sha, repository)
    ) {
      continue;
    }

    try {
      const differences = assertPromotableTree(root, run.head_sha, head, purpose !== 'promotion');
      const items = checkRun(api, repository, run, purpose === 'promotion' && process.env['GITHUB_REF_NAME'] === 'next');
      const dist = artifact(items, 'dist');

      if (dist) {
        // Only result data and detached docs leave both package tests and their inputs unchanged.
        const reports = differences.every(path => path === 'packages/exojs-bench/results/release.json' || path.startsWith('docs/'))
          ? artifact(items, 'junit-build')
          : undefined;

        return { run, dist, ...(reports ? { reports } : {}) };
      }
    } catch (error) {
      console.log(`Ineligible CI ${run.id}: ${String(error)}`);
    }
  }

  return undefined;
};

const unpack = (bytes: Buffer, artifact: RunArtifact, target: string, reports = false): void => {
  const problem = verifyDigest(bytes, artifact.digest ?? '');

  if (problem) {
    throw new Error(problem);
  }

  const allowed = reports
    ? /^(?:production-stripping|build)\.junit\.xml$/
    : /^(?:dist|packages\/[\w.-]+\/dist|packages\/exojs-assets\/media)\//;

  if (readZipEntries(bytes).some(entry => entry.type !== 'directory' && !allowed.test(entry.name))) {
    throw new Error(`Unexpected file in ${artifact.name}.`);
  }

  extractZip(bytes, target, { maxUnpackedBytes: reports ? 32_000_000 : 1_000_000_000 });
};

/** No code from an archive runs before its digest, paths, checkout and file inventory have passed. */
export const restoreProduction = (root: string, candidate: Candidate, download: (id: number) => Buffer, reuseReports = false): boolean => {
  const temp = mkdtempSync(join(root, '.release-input-'));

  try {
    unpack(download(candidate.dist.id), candidate.dist, temp);
    const previous = verifyBuildArtifact(root, candidate.run.head_sha, 'ci', temp);

    if (existsSync(join(root, BUILD_ARTIFACT_PATH))) {
      const local = verifyBuildArtifact(root, candidate.run.head_sha, 'ci');

      if (JSON.stringify(local) !== JSON.stringify(previous)) {
        throw new Error('Different local production artifact.');
      }

      return false;
    }

    for (const path of previous.roots) {
      if (existsSync(join(root, path))) {
        throw new Error(`Use a clean checkout. Refusing to replace ${path}.`);
      }
    }

    for (const path of previous.roots) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      renameSync(join(temp, path), join(root, path));
    }

    if (reuseReports && candidate.reports) {
      const reports = join(temp, 'reports');
      unpack(download(candidate.reports.id), candidate.reports, reports, true);

      if (['build', 'production-stripping'].every(name => existsSync(join(reports, `${name}.junit.xml`)))) {
        renameSync(reports, join(root, 'test-results'));

        return true;
      }
    }

    return false;
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
};

export const useProduction = (purpose: Purpose, repository: string): void => {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository)) {
    throw new Error('Set GITHUB_REPOSITORY.');
  }

  const fetch = (path: string): Buffer =>
    execFileSync('gh', ['api', `repos/${repository}/actions/${path}`], {
      maxBuffer: 512 * 1024 * 1024,
    });
  const api: Query = <T>(path: string): T => JSON.parse(fetch(path).toString()) as T;
  const root = process.cwd();
  const candidate = findProduction(root, repository, api, purpose);

  if (!candidate) {
    if (purpose === 'promotion' || purpose === 'build') {
      console.log('No equivalent retained CI artifact. Running normal CI.');

      return;
    }

    throw new Error('No compatible production artifact. Run full CI on the candidate.');
  }

  const { run, dist } = candidate;
  console.log(`Using CI ${run.id} attempt ${run.run_attempt}, ${run.head_sha}, dist ${dist.id} ${dist.digest}`);

  if (purpose === 'independent' && !INDEPENDENT_PACKAGES.some(pkg => pkg.name === process.env['INDEPENDENT_PACKAGE'])) {
    throw new Error('Expected an independent package from the release matrix.');
  }

  if (purpose === 'independent' && process.env['PUBLISH'] === 'true') {
    appendFileSync(process.env['GITHUB_OUTPUT']!, `id=${dist.id}\nrun=${run.id}\nsha=${run.head_sha}\n`);

    return;
  }

  const reports = purpose !== 'promotion' && restoreProduction(root, candidate, id => fetch(`artifacts/${id}/zip`), purpose === 'build');
  let restored = false;

  if (purpose === 'release' && candidate.site) {
    const site = candidate.site;

    if (existsSync(join(root, 'site/dist'))) {
      throw new Error('Refusing to overwrite an existing site.');
    }

    const { manifest } = openChannelArchive(fetch(`artifacts/${site.id}/zip`), {
      channel: 'stable',
      sourceSha: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
      digest: site.digest!,
      outDir: join(root, 'site/dist'),
    });
    const build = JSON.parse(readFileSync(join(root, BUILD_ARTIFACT_PATH), 'utf8')) as BuildArtifact;
    const vendor = new Map(manifest.files.map(file => [file.path, file.sha256]));
    restored = build.files
      .filter(file => file.path.startsWith('dist/esm/') && file.path.endsWith('.js'))
      .every(file => vendor.get(file.path.replace('dist/', 'vendor/exojs/')) === file.sha256);

    if (!restored) {
      // A newer manual CI can qualify a different build at this site revision.
      rmSync(join(root, 'site/dist'), { recursive: true, force: true });
    }
  }

  const output = process.env['GITHUB_OUTPUT'];

  if (output) {
    appendFileSync(output, `reused=${run.id}\nsha=${run.head_sha}\nreports=${reports}\nsite=${restored}\n`);
  }
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const purpose = process.argv[2];

  if (purpose !== 'promotion' && purpose !== 'build' && purpose !== 'release' && purpose !== 'measure' && purpose !== 'independent') {
    throw new Error('Expected promotion, build, release, independent or measure.');
  }

  useProduction(purpose, process.env['GITHUB_REPOSITORY'] ?? 'Exoridus/ExoJS');
}
