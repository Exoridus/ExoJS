import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { GitHubClient } from '../../scripts/pages/github-api';
import { createSiteBuildManifest, SITE_BUILD_FILE } from '../../scripts/pages/site-manifest';
import { restorePreviewHtml } from '../../scripts/pages/versioned/preview-html';
import { type PreviewPull, previewQualification } from '../../scripts/pages/versioned/preview-qualification';
import {
  expirePreview,
  observePreview,
  parsePreviewCommand,
  type PreviewDeployment,
  publishPreview,
} from '../../scripts/pages/versioned/preview-state';
import { type PreviewApplication, stagePreview } from '../../scripts/pages/versioned/preview-storage';
import { servePreview } from '../../scripts/pages/versioned/preview-worker';

const now = '2026-12-16T00:00:00Z';
const oldHead = 'a'.repeat(40);
const head = 'b'.repeat(40);
const published: PreviewDeployment = {
  pr: 42,
  sourceSha: oldHead,
  repository: 'Exoridus/ExoJS',
  actor: 'maintainer',
  runId: 1,
  requestedAt: now,
  artifactId: 123,
  contentHash: 'c'.repeat(64),
  applicationHash: 'd'.repeat(64),
  base: '/ExoJS/pr/42/',
  builtAt: now,
  deployedAt: now,
  qualifiedRun: 12,
  qualifiedAttempt: 1,
  packageVersion: '0.22.0',
  bytes: 42,
};

describe('isolated preview lifecycle', () => {
  it('only accepts complete maintainer command forms', () => {
    expect(parsePreviewCommand(' /preview refresh\n')).toBe('refresh');
    expect(parsePreviewCommand('/preview status')).toBe('status');
    expect(parsePreviewCommand('/preview refresh\nanything')).toBeUndefined();
    expect(parsePreviewCommand('/previewer')).toBeUndefined();
  });

  it('keeps the previous deployment during an update and refuses obsolete or deleted builds', () => {
    const active = { ...observePreview(undefined, oldHead, now, 14), state: 'current' as const, deployment: published };
    const pending = { ...observePreview(active, head, now, 14), state: 'building' as const, attempt: 2 };
    expect(pending.deployment).toBe(published);
    expect(() => publishPreview(pending, published, oldHead, 2)).toThrow('changed');
    expect(() => publishPreview(pending, { ...published, sourceSha: head }, head, 1)).toThrow('changed');
    expect(() => publishPreview({ ...pending, activation: 'deleted' }, { ...published, sourceSha: head }, head, 2)).toThrow('changed');
    expect(publishPreview(pending, { ...published, sourceSha: head }, head, 2).deployment?.sourceSha).toBe(head);
  });

  it('expires merged, unmerged and inactive previews on their respective schedule', () => {
    const active = { ...observePreview(undefined, head, now, 14), deployment: published };
    expect(expirePreview(active, now, now, 3, true).expiresAt).toBe('2026-12-19T00:00:00.000Z');
    expect(expirePreview(active, now, now, 0, true).deployment).toBeUndefined();
    expect(expirePreview(active, now, null, 3, true).activation).toBe('expired');
    expect(expirePreview(active, '2026-12-30T00:00:00Z', null, 3, false).deployment).toBeUndefined();
  });

  it('serves the deployed app and live update state while keeping private bucket paths inaccessible', async () => {
    const sha256 = 'f'.repeat(64);
    const state = { ...observePreview(undefined, head, now, 14), state: 'pending', deployment: published };
    const objects = new Map([
      ['previews.json', JSON.stringify({ 42: state })],
      [`applications/${published.applicationHash}.json`, JSON.stringify({ files: [{ path: 'guide/index.html', size: 12, sha256 }] })],
      [`blobs/${sha256}`, '<h1>Old</h1>'],
    ]);
    let applicationReads = 0;
    const bucket = {
      async get(key: string) {
        if (key.startsWith('applications/')) {
          applicationReads++;
        }

        const value = objects.get(key);

        if (!value) {
          return null;
        }

        const response = new Response(value);

        return { body: response.body!, size: value.length, json: <T>() => response.json() as Promise<T> };
      },
    };
    const request = (path: string) => servePreview(new Request(`https://previews.example${path}`), bucket, Date.parse(now));
    const page = await request('/ExoJS/pr/42/guide/');
    expect(page.headers.get('Cache-Control')).toBe('no-store');
    expect(await page.text()).toBe('<h1>Old</h1>');
    expect(await (await request('/ExoJS/pr/42/status.json')).json()).toMatchObject({
      currentHead: head,
      deployedSha: oldHead,
      state: 'pending',
    });
    expect((await request('/ExoJS/pr/42/guide?theme=light')).headers.get('Location')).toBe(
      'https://previews.example/ExoJS/pr/42/guide/?theme=light',
    );
    expect((await request('/previews.json')).status).toBe(404);
    expect((await request('/ExoJS/pr/43/guide/')).status).toBe(404);
    expect(applicationReads).toBe(1);

    const applicationHash = '1'.repeat(64);
    const updatedBlob = '2'.repeat(64);
    objects.set(
      `applications/${applicationHash}.json`,
      JSON.stringify({ files: [{ path: 'guide/index.html', size: 12, sha256: updatedBlob }] }),
    );
    objects.set(`blobs/${updatedBlob}`, '<h1>New</h1>');
    objects.set(
      'previews.json',
      JSON.stringify({ 42: { ...state, state: 'current', deployment: { ...published, sourceSha: head, applicationHash } } }),
    );
    expect(await (await request('/ExoJS/pr/42/guide/')).text()).toBe('<h1>New</h1>');
    expect(applicationReads).toBe(2);
  });

  it('stores shared HTML once and restores the exact source SHA and base for every deployment', () => {
    const root = mkdtempSync(join(tmpdir(), 'preview-template-'));

    try {
      const create = (pr: number, sourceSha: string) => {
        const basePath = `/ExoJS/pr/${pr}/`;
        const site = join(root, String(pr));
        mkdirSync(site);
        mkdirSync(join(site, '_astro'));
        const asset = `_astro/Header.${sourceSha.slice(0, 8)}.js`;
        writeFileSync(join(site, asset), `export const build = "${sourceSha}";`);
        const index = `<!doctype html><astro-island uid="island${pr}"><script type="module" src="${basePath}${asset}"></script><a href="${basePath}guide/" title="${sourceSha}">PR #${pr} · ${sourceSha.slice(0, 12)}</a></astro-island>\n`;
        writeFileSync(join(site, 'index.html'), index);
        const manifest = createSiteBuildManifest(site, {
          basePath,
          sourceSha,
          packageVersion: '0.22.0',
          assetProfile: 'standard',
          channel: 'next',
          createdAt: now,
          localTest: true,
        });
        writeFileSync(join(site, SITE_BUILD_FILE), JSON.stringify(manifest));
        const stage = join(site, 'objects');
        const id = stagePreview(site, stage);
        const application = JSON.parse(readFileSync(join(stage, 'applications', `${id}.json`), 'utf8')) as PreviewApplication;
        const file = application.files.find(item => item.path === 'index.html')!;
        const template = readFileSync(join(stage, 'blobs', file.sha256), 'utf8');
        expect(restorePreviewHtml(template, sourceSha, basePath, application.assets, file.islands)).toBe(index);

        return file.sha256;
      };

      expect(create(42, oldHead)).toBe(create(430, head));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('requires a successful verdict for the latest attempt of the exact trusted head', async () => {
    const repository = { full_name: 'Exoridus/ExoJS' };
    const pull: PreviewPull = {
      number: 42,
      state: 'open',
      merged_at: null,
      head: { sha: head, repo: repository },
      base: { ref: 'next', repo: repository },
    };
    const run = {
      id: 12,
      run_attempt: 2,
      head_sha: head,
      path: '.github/workflows/ci.yml',
      event: 'pull_request',
      status: 'completed',
      conclusion: 'success',
      actor: { login: 'owner' },
      triggering_actor: { login: 'owner' },
      head_repository: repository,
      pull_requests: [{ number: 42 }],
    };
    const client = (headSha = head, conclusion = 'success', permission = 'maintain'): GitHubClient => ({
      repository: repository.full_name,
      async getJson<T>(path: string) {
        if (path.includes('/workflows/ci.yml/runs')) {
          return { workflow_runs: [{ ...run, head_sha: headSha }] } as T;
        }

        if (path.endsWith('/owner/permission')) {
          return { permission } as T;
        }

        if (path.includes('/12/attempts/2/jobs?')) {
          return { jobs: [{ name: 'verdict', conclusion }] } as T;
        }

        return null;
      },
      async download() {
        throw new Error('Qualification must not download executable content');
      },
    });
    await expect(previewQualification(client(), pull)).resolves.toMatchObject({ id: 12, run_attempt: 2 });
    await expect(previewQualification(client(oldHead), pull)).resolves.toBe('pending');
    await expect(previewQualification(client(head, 'failure'), pull)).resolves.toBe('failed');
    await expect(previewQualification(client(head, 'success', 'write'), pull)).resolves.toBe('failed');
    await expect(previewQualification(client(), { ...pull, head: { sha: head, repo: { full_name: 'fork/ExoJS' } } })).resolves.toBe(
      'failed',
    );
  });
});
