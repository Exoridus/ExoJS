import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

import { assertPromotableTree, measuredRevision } from './build-artifact.ts';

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

export const measuredDist = (run: ReleaseTrustRun, artifact: RunArtifact | undefined): boolean =>
  run.id === 52729188322 &&
  run.head_branch === 'main' &&
  run.event === 'push' &&
  run.run_attempt === 1 &&
  run.head_sha === measuredRevision &&
  artifact?.id === 18232676468 &&
  artifact.name === 'dist' &&
  !artifact.expired &&
  artifact.digest === 'sha256:37977773e0d36677da82bf5cb410ea2593fadf83fea7588be6bf22db9254faaf';

export const measuredTarget = (name: unknown): boolean =>
  name === undefined || name === '' || name === '@codexo/exojs-build' || name === '@codexo/exojs-cli';

const main = (): void => {
  const [id] = process.argv.slice(2);
  const repository = process.env['GITHUB_REPOSITORY'];

  if (!id || (id !== '--find-next' && !/^[1-9][0-9]*$/.test(id)) || !repository || !/^[\w.-]+\/[\w.-]+$/.test(repository)) {
    throw new Error('Pass the successful CI run ID and set GITHUB_REPOSITORY.');
  }

  const api = <T>(endpoint: string): T => {
    const result = spawnSync('gh', ['api', `repos/${repository}/actions/${endpoint}`], { encoding: 'utf8' });

    if (result.status !== 0) {
      throw new Error(result.stderr || `Cannot read GitHub Actions ${endpoint}.`);
    }

    return JSON.parse(result.stdout) as T;
  };

  const qualify = (id: string, branch?: string): { run: ReleaseTrustRun; distId: number } => {
    const run = api<ReleaseTrustRun>(`runs/${id}`);

    if (
      String(run.id) !== id ||
      !qualifiedIntegrationRun(run, run.head_sha, repository) ||
      (branch !== undefined && run.head_branch !== branch)
    ) {
      throw new Error('Production outputs must come from successful repository CI on main or next.');
    }

    const measured = assertPromotableTree(process.cwd(), run.head_sha, gitRevision(), branch === undefined);
    const { jobs } = api<{ jobs: ReleaseTrustJob[] }>(`runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=100`);

    if (!jobs.some(job => qualifiedVerdict(job, run))) {
      throw new Error('The selected CI attempt has no successful verdict.');
    }

    const { artifacts } = api<{ artifacts: RunArtifact[] }>(`runs/${id}/artifacts?per_page=100`);
    const distId = retainedArtifactId(artifacts, 'dist');

    if (distId === undefined || (run.event === 'workflow_dispatch' && retainedArtifactId(artifacts, 'full-qualification') === undefined)) {
      throw new Error('The selected run has no retained production artifact and required qualification.');
    }

    if (
      measured &&
      !measuredDist(
        run,
        artifacts.find(artifact => artifact.id === distId),
      )
    ) {
      throw new Error('Publication tooling promotion requires the original measured CI artifact.');
    }

    if (measured && process.env['GITHUB_ACTIONS'] === 'true') {
      const event = JSON.parse(readFileSync(process.env['GITHUB_EVENT_PATH']!, 'utf8')) as {
        inputs?: { ci_run: string; independent_package?: string };
      };

      if (
        process.env['GITHUB_WORKFLOW'] !== 'Release' ||
        process.env['GITHUB_REF'] !== 'refs/heads/main' ||
        process.env['GITHUB_EVENT_NAME'] !== 'workflow_dispatch' ||
        event.inputs?.ci_run !== id ||
        !measuredTarget(event.inputs.independent_package)
      ) {
        throw new Error('Unsupported measured publication target.');
      }
    }

    return { run, distId };
  };

  if (id === '--find-next') {
    const { workflow_runs } = api<{ workflow_runs: ReleaseTrustRun[] }>(
      'workflows/ci.yml/runs?branch=next&event=push&status=success&per_page=12',
    );

    for (const candidate of workflow_runs) {
      try {
        const { run } = qualify(String(candidate.id), 'next');
        appendFileSync(process.env['GITHUB_OUTPUT']!, `reused=${run.id}\n`);
        console.log(`Reusing CI qualification from next at ${run.head_sha} (run ${run.id}).`);

        return;
      } catch (error) {
        console.log(`CI ${candidate.id} could not be reused: ${String(error)}`);
      }
    }

    console.log('No equivalent qualified next build; running normal main validation.');

    return;
  }

  const { run, distId } = qualify(id);
  appendFileSync(process.env['GITHUB_OUTPUT']!, `sha=${run.head_sha}\nrun_id=${run.id}\ndist_id=${distId}\n`);
  console.log(`CI ${run.id} attempt ${run.run_attempt} qualified production outputs at ${run.head_sha}`);
};

const gitRevision = (): string => execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
