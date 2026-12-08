import { spawnSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/**
 * Decides whether a release tag may be published without re-running CI: the
 * tagged commit must carry the package.json version, sit on `main`, and have a
 * green `verdict` check run - the required check that only passes when every
 * lane the plan asked for succeeded on the push that brought the commit there.
 *
 * The Release workflow's `trust` job and the pre-push hook's tag path both run
 * this, so what a developer's push accepts is exactly what the workflow
 * accepts. Dependency-free and type-strippable like `lanes.ts`: plain `node`
 * runs it before any install.
 *
 * Usage: node scripts/ci/trust.ts <tag> [--main <ref>]
 *   --main defaults to `origin/main`; the caller fetches it first.
 */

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

/** Only Actions' exact CI main-push run can authorize a release candidate. */
export const qualifiedMainRun = (run: ReleaseTrustRun, sha: string, repository: string): boolean =>
  Number.isSafeInteger(run?.id) &&
  run.id > 0 &&
  Number.isSafeInteger(run.run_attempt) &&
  run.run_attempt > 0 &&
  run.path === '.github/workflows/ci.yml' &&
  run.event === 'push' &&
  run.head_branch === 'main' &&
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

const main = (): void => {
  const args = process.argv.slice(2);
  const tag = args.find(arg => !arg.startsWith('--'));
  const mainIndex = args.indexOf('--main');
  const mainRef = mainIndex === -1 ? 'origin/main' : (args[mainIndex + 1] ?? 'origin/main');

  const fail: (message: string) => never = message => {
    process.stdout.write(`${process.env['GITHUB_ACTIONS'] ? '::error::' : '[trust] '}${message}\n`);
    process.exit(1);
  };

  const capture = (command: string, commandArgs: readonly string[]): string | null => {
    const result = spawnSync(command, commandArgs, { encoding: 'utf8' });

    return result.status === 0 ? result.stdout.trim() : null;
  };

  if (!tag) {
    fail('usage: node scripts/ci/trust.ts <tag> [--main <ref>]');
  }

  const sha = capture('git', ['rev-parse', `${tag}^{commit}`]);

  if (!sha) {
    fail(`Tag '${tag}' does not exist locally.`);
  }

  const version = `v${(JSON.parse(readFileSync('package.json', 'utf8')) as { version: string }).version}`;

  if (tag !== version) {
    fail(`Tag '${tag}' does not match package.json version '${version}'.`);
  }

  const onMain = spawnSync('git', ['merge-base', '--is-ancestor', sha, mainRef], { stdio: 'ignore' });

  if (onMain.status !== 0) {
    fail(`${tag} (${sha}) is not on ${mainRef}. Releases are cut from main only.`);
  }

  const repository =
    process.env['GITHUB_REPOSITORY'] ?? capture('gh', ['repo', 'view', '--json', 'nameWithOwner', '--jq', '.nameWithOwner']);

  if (!repository || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository)) {
    fail('Could not resolve the release repository.');
  }

  const rawRuns = capture('gh', ['api', `repos/${repository}/actions/runs?head_sha=${sha}&event=push&per_page=100`]);

  if (rawRuns === null) {
    fail("Could not read the tag commit's CI workflow runs - is gh authenticated?");
  }

  let runs: ReleaseTrustRun[];

  try {
    runs = (JSON.parse(rawRuns) as { workflow_runs: ReleaseTrustRun[] }).workflow_runs;

    if (!Array.isArray(runs)) {
      fail('GitHub returned no workflow-run inventory.');
    }
  } catch {
    fail('GitHub returned malformed workflow-run metadata.');
  }

  for (const run of runs.filter(candidate => qualifiedMainRun(candidate, sha, repository))) {
    const rawJobs = capture('gh', ['api', `repos/${repository}/actions/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=100`]);

    if (rawJobs === null) {
      continue;
    }

    let jobs: ReleaseTrustJob[];

    try {
      jobs = (JSON.parse(rawJobs) as { jobs: ReleaseTrustJob[] }).jobs;
    } catch {
      continue;
    }

    if (!Array.isArray(jobs) || !jobs.some(job => qualifiedVerdict(job, run))) {
      continue;
    }

    if (process.env['GITHUB_OUTPUT']) {
      appendFileSync(process.env['GITHUB_OUTPUT'], `ci_run_id=${run.id}\nci_run_attempt=${run.run_attempt}\n`);
    }

    process.stdout.write(`${tag} = ${sha}, on ${mainRef}, CI main push ${run.id} attempt ${run.run_attempt}, verdict green.\n`);

    return;
  }

  fail(`No successful verdict from the repository's CI main-push workflow on ${sha}. Let CI finish on main before tagging.`);
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
