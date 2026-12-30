import { describe, expect, it } from 'vitest';

import {
  measuredDist,
  measuredTarget,
  qualifiedIntegrationRun,
  qualifiedVerdict,
  type ReleaseTrustRun,
  retainedArtifactId,
} from '../../scripts/ci/trust';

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

it('pins the exact main push attempt and retained archive for measured publication', () => {
  const source = { ...run, id: 52729188322, run_attempt: 1, head_sha: '39cdeac75126582df1b8431cb04bac6e023d1671' };
  const dist = {
    id: 18232676468,
    name: 'dist',
    expired: false,
    digest: 'sha256:37977773e0d36677da82bf5cb410ea2593fadf83fea7588be6bf22db9254faaf',
  };
  expect(measuredDist(source, dist)).toBe(true);

  for (const change of [{ id: 1 }, { head_branch: 'next' }, { run_attempt: 2 }, { event: 'workflow_dispatch' }, { head_sha: sha }]) {
    expect(measuredDist({ ...source, ...change }, dist)).toBe(false);
  }

  for (const change of [{ id: 1 }, { digest: `sha256:${sha}` }, { expired: true }, { name: 'other' }]) {
    expect(measuredDist(source, { ...dist, ...change })).toBe(false);
  }
});

it('restricts measured promotion to the stable train and its two requested tools', () => {
  for (const name of [undefined, '', '@codexo/exojs-build', '@codexo/exojs-cli']) {
    expect(measuredTarget(name)).toBe(true);
  }

  for (const name of ['@codexo/eslint-plugin-exojs', 'other', null, false]) {
    expect(measuredTarget(name)).toBe(false);
  }
});
