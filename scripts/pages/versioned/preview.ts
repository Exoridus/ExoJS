import { checkTreeSafety, extractZip } from '../archive-safety.ts';
import { verifyDigest } from '../channel-artifact.ts';
import type { GitHubClient } from '../github-api.ts';
import { evaluateSiteSize, SITE_SIZE_REFUSE_BYTES } from '../site-budget.ts';
import { readSiteBuildManifest, verifySiteTree } from '../site-manifest.ts';

const SHA = /^[a-f0-9]{40}$/;
const DIGEST = /^sha256:[a-f0-9]{64}$/;
export const PREVIEW_RETENTION_DAYS = 14;

export interface PreviewRequest {
  pr: number;
  sourceSha: string;
  repository: string;
  actor: string;
  runId: number;
  requestedAt: string;
}

export interface PreviewArtifact {
  id: number;
  name: string;
  digest: string;
  expired: boolean;
  expires_at: string;
  workflow_run: { id: number };
}

export interface PreviewMetadata extends PreviewRequest {
  artifactId: number;
  contentHash: string;
  base: string;
  builtAt: string;
  expiresAt: string;
  status: 'build-verified-dry-run';
}

const positive = (value: number): boolean => Number.isSafeInteger(value) && value > 0;

const time = (value: string): number => {
  const ms = Date.parse(value);

  if (!Number.isFinite(ms)) {
    throw new Error('Invalid preview timestamp');
  }

  return ms;
};

export const previewBase = (pr: number, sha: string): string => {
  if (!positive(pr) || !SHA.test(sha)) {
    throw new Error('Invalid preview identity');
  }

  return `/ExoJS/pr/${pr}/${sha}/`;
};

export const previewArtifactName = (request: PreviewRequest, attempt: number): string =>
  `preview-${request.pr}-${request.sourceSha}-${attempt}`;

interface PullRequest {
  number: number;
  state: string;
  head: { sha: string; ref: string; repo: { full_name: string } | null };
  base: { repo: { full_name: string } | null };
}
interface Permission {
  permission: string;
  role_name?: string;
}
interface WorkflowRun {
  id: number;
  event: string;
  path: string;
  status: string;
  conclusion: string | null;
  run_attempt: number;
  head_sha: string;
  repository: { full_name: string };
  head_repository: { full_name: string };
  actor: { login: string };
  triggering_actor: { login: string };
}

/** A permission read is authoritative; association or PR author fields are not. */
export const authorizePreview = async (
  client: GitHubClient,
  rawPr: string,
  actor: string,
  triggeringActor: string,
  runId: number,
  now: string,
): Promise<PreviewRequest> => {
  if (
    !/^[1-9]\d*$/.test(rawPr) ||
    !positive(Number(rawPr)) ||
    !positive(runId) ||
    !actor ||
    !triggeringActor ||
    !/^[\w-]+$/.test(actor) ||
    !/^[\w-]+$/.test(triggeringActor)
  ) {
    throw new Error('Invalid preview request');
  }

  time(now);
  const api = `/repos/${client.repository}`;

  for (const login of new Set([actor, triggeringActor])) {
    const permission = await client.getJson<Permission>(`${api}/collaborators/${encodeURIComponent(login)}/permission`);

    if (!permission || (permission.permission !== 'admin' && permission.permission !== 'maintain' && permission.role_name !== 'maintain')) {
      throw new Error('Preview requester is not a maintainer or administrator');
    }
  }

  const pr = await client.getJson<PullRequest>(`${api}/pulls/${rawPr}`);

  if (
    !pr ||
    pr.number !== Number(rawPr) ||
    pr.state !== 'open' ||
    pr.head.repo?.full_name !== client.repository ||
    pr.base.repo?.full_name !== client.repository ||
    !SHA.test(pr.head.sha)
  ) {
    throw new Error('Preview requires an open trusted same-repository PR');
  }

  return { pr: pr.number, sourceSha: pr.head.sha, repository: client.repository, actor, runId, requestedAt: now };
};

/** Recheck the request against GitHub immediately before accepting a candidate, even on a rerun. */
export const verifyPreviewRun = async (
  client: GitHubClient,
  request: PreviewRequest,
  attempt: number,
  artifact: PreviewArtifact,
  now: string,
  workflowSha: string,
): Promise<void> => {
  const api = `/repos/${client.repository}`;
  const run = await client.getJson<WorkflowRun>(`${api}/actions/runs/${request.runId}`);

  if (
    !run ||
    run.id !== request.runId ||
    run.event !== 'workflow_dispatch' ||
    !SHA.test(workflowSha) ||
    run.head_sha !== workflowSha ||
    run.path !== '.github/workflows/preview-deploy.yml' ||
    run.repository.full_name !== client.repository ||
    run.head_repository.full_name !== client.repository ||
    run.run_attempt !== attempt ||
    run.actor.login !== request.actor
  ) {
    throw new Error('Preview workflow provenance mismatch');
  }

  const current = await authorizePreview(client, String(request.pr), run.actor.login, run.triggering_actor.login, request.runId, now);

  if (current.sourceSha !== request.sourceSha || current.repository !== request.repository) {
    throw new Error('Preview request is stale: PR head changed');
  }

  const age = time(now) - time(request.requestedAt);

  if (
    age < 0 ||
    age > PREVIEW_RETENTION_DAYS * 86400000 ||
    !positive(artifact.id) ||
    artifact.expired ||
    artifact.workflow_run.id !== request.runId ||
    artifact.name !== previewArtifactName(request, attempt) ||
    !DIGEST.test(artifact.digest) ||
    time(artifact.expires_at) <= time(now)
  ) {
    throw new Error('Preview artifact is expired, stale or not bound to the request');
  }
};

export const verifyPreviewTree = (dir: string, request: PreviewRequest, artifact: PreviewArtifact, now: string): PreviewMetadata => {
  const manifest = readSiteBuildManifest(dir);
  const base = previewBase(request.pr, request.sourceSha);
  const problems = [...verifySiteTree(dir, manifest), ...checkTreeSafety(dir)];

  if (
    manifest.sourceSha !== request.sourceSha ||
    manifest.basePath !== base ||
    !manifest.localTest ||
    manifest.channel !== 'next' ||
    problems.length ||
    evaluateSiteSize(manifest.totalBytes).level === 'refuse'
  ) {
    throw new Error(`Preview tree does not match the frozen request: ${problems.join('; ')}`);
  }

  if (artifact.expired || artifact.workflow_run.id !== request.runId || time(artifact.expires_at) <= time(now)) {
    throw new Error('Preview artifact expired or mismatched');
  }

  const builtAt = time(manifest.createdAt);

  if (builtAt < time(request.requestedAt) || builtAt > time(now)) {
    throw new Error('Preview was built outside the requested time window');
  }

  return {
    ...request,
    artifactId: artifact.id,
    contentHash: manifest.contentHash,
    base,
    builtAt: manifest.createdAt,
    expiresAt: new Date(Math.min(time(artifact.expires_at), builtAt + PREVIEW_RETENTION_DAYS * 86400000)).toISOString(),
    status: 'build-verified-dry-run',
  };
};

export const openPreviewArtifact = (
  zip: Buffer,
  artifact: PreviewArtifact,
  dir: string,
  request: PreviewRequest,
  now: string,
): PreviewMetadata => {
  const problem = verifyDigest(zip, artifact.digest);

  if (problem) {
    throw new Error(problem);
  }

  extractZip(zip, dir, { maxUnpackedBytes: SITE_SIZE_REFUSE_BYTES });

  return verifyPreviewTree(dir, request, artifact, now);
};

/** Replace the PR alias only with a newer request; keep immutable commits separately. */
export const updatePreviewLedger = (
  existing: readonly PreviewMetadata[],
  candidate: PreviewMetadata,
  now: string,
  maxPreviews = 5,
): PreviewMetadata[] => {
  if (!positive(maxPreviews)) {
    throw new Error('Invalid preview retention limit');
  }

  const timestamp = time(now);
  const live = existing.filter(entry => time(entry.expiresAt) > timestamp);
  const previous = live.find(entry => entry.pr === candidate.pr);

  if (time(candidate.expiresAt) <= timestamp || (previous && time(previous.requestedAt) >= time(candidate.requestedAt))) {
    throw new Error('Stale preview cannot replace a newer approval');
  }

  return [...live.filter(entry => entry.pr !== candidate.pr), candidate]
    .sort((a, b) => time(b.requestedAt) - time(a.requestedAt))
    .slice(0, maxPreviews);
};

/** Remove an explicitly selected PR from the dry-run ledger. Authorization belongs to the caller. */
export const removePreviewFromLedger = (existing: readonly PreviewMetadata[], pr: number): PreviewMetadata[] => {
  if (!positive(pr)) {
    throw new Error('Invalid preview PR number');
  }

  return existing.filter(entry => entry.pr !== pr);
};
