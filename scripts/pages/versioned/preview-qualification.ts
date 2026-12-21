import type { GitHubClient } from '../github-api.ts';

const CI_PATH = '.github/workflows/ci.yml';

interface GitHubIdentity {
  login: string;
}

interface CandidateRun {
  id: number;
  run_attempt: number;
  head_sha: string;
  path: string;
  event: string;
  status: string;
  conclusion: string | null;
  actor: GitHubIdentity;
  triggering_actor: GitHubIdentity;
  head_repository: { full_name: string };
  pull_requests: Array<{ number: number }>;
}

export interface PreviewPull {
  number: number;
  state: 'open' | 'closed';
  merged_at: string | null;
  head: { sha: string; repo: { full_name: string } | null };
  base: { ref: string; repo: { full_name: string } | null };
}

export const maintainer = async (client: GitHubClient, login: string): Promise<boolean> => {
  if (!/^[\w-]+$/.test(login)) {
    return false;
  }

  const permission = await client.getJson<{ permission: string; role_name?: string }>(
    `/repos/${client.repository}/collaborators/${encodeURIComponent(login)}/permission`,
    { allowMissing: true },
  );

  return permission !== null && (['admin', 'maintain'].includes(permission.permission) || permission.role_name === 'maintain');
};

export const trustedPull = (client: GitHubClient, pull: PreviewPull): boolean =>
  pull.head.repo?.full_name === client.repository &&
  pull.base.repo?.full_name === client.repository &&
  ['main', 'next'].includes(pull.base.ref) &&
  /^[a-f0-9]{40}$/.test(pull.head.sha);

/** Qualify the current PR head through the repository's CI run and its required verdict job. */
export const previewQualification = async (client: GitHubClient, pull: PreviewPull): Promise<'pending' | 'failed' | CandidateRun> => {
  if (!trustedPull(client, pull) || pull.state !== 'open') {
    return 'failed';
  }

  const api = `/repos/${client.repository}/actions`;
  const runs = await client.getJson<{ workflow_runs: CandidateRun[] }>(
    `${api}/workflows/ci.yml/runs?event=pull_request&head_sha=${pull.head.sha}&per_page=50`,
  );
  const run = runs?.workflow_runs.find(
    item =>
      item.path === CI_PATH &&
      item.event === 'pull_request' &&
      item.head_sha === pull.head.sha &&
      item.head_repository?.full_name === client.repository &&
      item.pull_requests.some(pr => pr.number === pull.number),
  );

  if (!run || run.status !== 'completed') {
    return 'pending';
  }

  if (run.conclusion !== 'success') {
    return 'failed';
  }

  if (!(await maintainer(client, run.actor.login)) || !(await maintainer(client, run.triggering_actor.login))) {
    return 'failed';
  }

  for (let page = 1; ; page++) {
    const jobs = await client.getJson<{ jobs: Array<{ name: string; conclusion: string | null }> }>(
      `${api}/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=100&page=${page}`,
    );

    if (jobs?.jobs.some(job => job.name === 'verdict' && job.conclusion === 'success')) {
      return run;
    }

    if (jobs?.jobs.length !== 100) {
      return 'failed';
    }
  }
};
