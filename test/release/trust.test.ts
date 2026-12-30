import { describe, expect, it } from 'vitest';

import { qualifiedIntegrationRun, qualifiedVerdict, type ReleaseTrustRun, retainedArtifactId } from '../../scripts/ci/trust';

const sha = 'a'.repeat(40);
const repository = 'Exoridus/ExoJS';
const run: ReleaseTrustRun = {
  id: 123,
  run_attempt: 2,
  path: '.github/workflows/ci.yml',
  head_sha: sha,
  head_branch: 'main',
  event: 'push',
  status: 'completed',
  conclusion: 'success',
  repository: { full_name: repository },
  head_repository: { full_name: repository },
};

describe('release trust boundary', () => {
  it('pins the newest retained artifact and ignores later invalid or unrelated artifacts', () => {
    const dist = { id: 21, name: 'dist', digest: `sha256:${'b'.repeat(64)}`, expired: false };
    const artifacts = [
      { ...dist, id: 25, expired: true },
      { ...dist, id: 23 },
      { ...dist, id: 24, digest: 'unknown' },
      { ...dist, id: 30, name: 'site' },
      dist,
    ];
    expect(retainedArtifactId(artifacts, 'dist')).toBe(23);
    expect(retainedArtifactId(artifacts, 'full-qualification')).toBeUndefined();
  });

  it('accepts only the completed CI main push and its successful verdict', () => {
    expect(qualifiedIntegrationRun(run, sha, repository)).toBe(true);
    expect(qualifiedIntegrationRun({ ...run, head_branch: 'next' }, sha, repository)).toBe(true);
    expect(qualifiedVerdict({ run_id: 123, head_sha: sha, name: 'verdict', status: 'completed', conclusion: 'success' }, run)).toBe(true);
  });

  it.each<Partial<ReleaseTrustRun>>([
    { event: 'pull_request' },
    { head_branch: 'untrusted' },
    { path: '.github/workflows/unrelated.yml' },
    { head_sha: 'b'.repeat(40) },
    { conclusion: 'failure' },
    { status: 'in_progress' },
    { repository: { full_name: 'fork/ExoJS' } },
    { head_repository: { full_name: 'fork/ExoJS' } },
    { id: 0 },
    { run_attempt: 0 },
  ])('refuses incorrect run provenance %j', difference => {
    expect(qualifiedIntegrationRun({ ...run, ...difference }, sha, repository)).toBe(false);
  });

  it('refuses a verdict attached to another run or revision, or one skipped', () => {
    const job = { run_id: 123, head_sha: sha, name: 'verdict', status: 'completed', conclusion: 'success' };

    for (const difference of [{ run_id: 456 }, { head_sha: 'b'.repeat(40) }, { conclusion: 'skipped' }, { name: 'unrelated' }]) {
      expect(qualifiedVerdict({ ...job, ...difference }, run)).toBe(false);
    }
  });
});
