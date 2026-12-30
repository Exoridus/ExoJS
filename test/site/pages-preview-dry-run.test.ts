import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { GitHubClient } from '../../scripts/pages/github-api';
import { resolveSiteChannel } from '../../scripts/pages/site-channel';
import { createSiteBuildManifest, SITE_BUILD_FILE } from '../../scripts/pages/site-manifest';
import {
  authorizePreview,
  type PreviewArtifact,
  previewBase,
  removePreviewFromLedger,
  updatePreviewLedger,
  verifyPreviewRun,
  verifyPreviewTree,
} from '../../scripts/pages/versioned/preview';

const sha = 'a'.repeat(40);
const repo = 'Exoridus/ExoJS';
const now = '2026-12-15T12:00:00.000Z';
const requestedAt = '2026-12-15T11:00:00.000Z';
const artifact: PreviewArtifact = {
  id: 1,
  name: `preview-42-${sha}-1`,
  digest: `sha256:${'b'.repeat(64)}`,
  expired: false,
  expires_at: '2026-12-29T11:00:00Z',
  workflow_run: { id: 12 },
};
const request = { pr: 42, sourceSha: sha, repository: repo, actor: 'Maintainer', runId: 12, requestedAt };

const client = (permissions: string, headRepo = repo): GitHubClient => ({
  repository: repo,
  getJson: async <T>(path: string): Promise<T> =>
    (path.includes('/permission')
      ? { permission: permissions === 'maintain' ? 'write' : permissions, role_name: permissions }
      : {
          number: 42,
          state: 'open',
          head: { sha, ref: 'feature', repo: { full_name: headRepo } },
          base: { repo: { full_name: repo } },
        }) as T,
  download: async () => {
    throw new Error('not used');
  },
});

describe('manual preview qualification', () => {
  it('authorizes actual maintain/admin permissions and freezes only a same-repo open PR', async () => {
    await expect(authorizePreview(client('maintain'), '42', 'Maintainer', 'Maintainer', 12, requestedAt)).resolves.toEqual(request);
    await expect(authorizePreview(client('write'), '42', 'Maintainer', 'Maintainer', 12, requestedAt)).rejects.toThrow('not a maintainer');
    await expect(authorizePreview(client('admin', 'fork/repo'), '42', 'Maintainer', 'Maintainer', 12, requestedAt)).rejects.toThrow(
      'same-repository',
    );
    await expect(authorizePreview(client('admin'), '42;evil', 'Maintainer', 'Maintainer', 12, requestedAt)).rejects.toThrow('Invalid');
  });

  it('binds the artifact to the exact manually dispatched trusted workflow commit', async () => {
    const trusted = 'c'.repeat(40);
    const underlying = client('admin');
    const api: GitHubClient = {
      ...underlying,
      getJson: async <T>(path: string): Promise<T | null> => {
        if (path.includes('/actions/runs/')) {
          return {
            id: 12,
            event: 'workflow_dispatch',
            path: '.github/workflows/preview-deploy.yml',
            head_sha: trusted,
            repository: { full_name: repo },
            head_repository: { full_name: repo },
            run_attempt: 1,
            actor: { login: 'Maintainer' },
            triggering_actor: { login: 'Maintainer' },
          } as T;
        }

        return underlying.getJson<T>(path);
      },
    };
    await expect(verifyPreviewRun(api, request, 1, artifact, now, trusted)).resolves.toBeUndefined();
    await expect(verifyPreviewRun(api, request, 1, artifact, now, sha)).rejects.toThrow('provenance');
    await expect(verifyPreviewRun(api, request, 1, { ...artifact, expired: true }, now, trusted)).rejects.toThrow('expired');
  });

  it('requires a frozen source SHA and stable PR path for a preview build in CI', () => {
    const basePath = previewBase(42, sha);
    const env = {
      CI: 'true',
      EXOJS_SITE_CHANNEL: 'next',
      EXOJS_SITE_LOCAL_TEST: '1',
      EXOJS_SITE_BASE: basePath,
      EXOJS_SITE_PREVIEW_PR: '42',
      EXOJS_SITE_SOURCE_SHA: sha,
    };
    expect(resolveSiteChannel(env)).toEqual({ channel: 'next', basePath, localTest: true });
    expect(() => resolveSiteChannel({ ...env, EXOJS_SITE_SOURCE_SHA: 'not-a-commit' })).toThrow('refused on CI');
    expect(() => resolveSiteChannel({ ...env, EXOJS_SITE_BASE: `/ExoJS/pr/42/${sha}/` })).toThrow('refused on CI');
  });

  it('verifies exact bytes and rejects mismatched heads, stale requests and tampering', () => {
    const dir = mkdtempSync(join(tmpdir(), 'preview-fixture-'));

    try {
      mkdirSync(join(dir, 'en'));
      writeFileSync(join(dir, 'en/index.html'), 'preview fixture');
      const manifest = createSiteBuildManifest(dir, {
        channel: 'next',
        basePath: previewBase(42, sha),
        packageVersion: '0.21.0',
        sourceSha: sha,
        assetProfile: 'standard',
        createdAt: '2026-12-15T11:30:00Z',
        localTest: true,
      });
      writeFileSync(join(dir, SITE_BUILD_FILE), JSON.stringify(manifest));
      const metadata = verifyPreviewTree(dir, request, artifact, now);
      expect(metadata.base).toBe(previewBase(42, sha));
      expect(() => verifyPreviewTree(dir, { ...request, sourceSha: 'b'.repeat(40) }, artifact, now)).toThrow();
      expect(() => updatePreviewLedger([metadata], metadata, now)).toThrow('Stale');
      expect(updatePreviewLedger([metadata], { ...metadata, pr: 43 }, now, 1)).toHaveLength(1);
      expect(removePreviewFromLedger([metadata], 42)).toEqual([]);
      expect(() => removePreviewFromLedger([metadata], 0)).toThrow('Invalid');
      writeFileSync(join(dir, 'en/index.html'), 'tampered');
      expect(() => verifyPreviewTree(dir, request, artifact, now)).toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
