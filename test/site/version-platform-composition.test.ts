import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { createSiteBuildManifest, SITE_BUILD_FILE, verifySiteTree } from '../../scripts/pages/site-manifest';
import { archiveApplication, materializeApplication } from '../../scripts/pages/versioned/application';
import { composeArchivePlatform } from '../../scripts/pages/versioned/static-platform';
import { ContentStore, jsonBytes } from '../../scripts/pages/versioned/store';
import { VersionContentClient } from '../../site/src/lib/version-content-client';

const sha = 'a'.repeat(40);
const nextSha = 'b'.repeat(40);
const release = { id: 'v0.21.0', sourceSha: sha, packageVersion: '0.21.0', applicationBase: null };

const write = (dir: string, path: string, value: string): void => {
  const full = join(dir, path);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, value);
};

const build = (path: string, channel: 'stable' | 'next', sourceSha: string): void => {
  write(path, 'index.html', `fixture ${channel}`);
  write(path, 'en/api/sprite/index.html', `fixture sprite ${channel}`);
  const manifest = createSiteBuildManifest(path, {
    channel,
    sourceSha,
    packageVersion: '0.21.0',
    localTest: false,
    basePath: channel === 'stable' ? '/ExoJS/' : '/ExoJS/next/',
    assetProfile: 'standard',
    createdAt: '2026-12-15T00:00:00Z',
  });
  write(path, SITE_BUILD_FILE, JSON.stringify(manifest));
};

describe('versioned application and source composition', () => {
  it('round-trips an exact runtime tree without treating independent imports as blobs', () => {
    const work = mkdtempSync(join(tmpdir(), 'version-app-'));

    try {
      const app = join(work, 'application');
      build(app, 'stable', sha);
      const store = new ContentStore(join(work, 'content'));
      const entry = archiveApplication(store, app, release.id, sha);
      expect(entry.applicationBase).toBeNull();
      const materialized = join(work, 'restored');
      materializeApplication(store, entry, materialized);
      expect(verifySiteTree(materialized, JSON.parse(readFileSync(join(app, SITE_BUILD_FILE), 'utf8')))).toEqual([]);
      expect(() => materializeApplication(store, entry, materialized)).toThrow('empty');
      expect(() => archiveApplication(store, app, release.id, nextSha)).toThrow('verification');
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });

  it('adds explicit archive routes and latest aliases without changing either qualified app', () => {
    const work = mkdtempSync(join(tmpdir(), 'version-compose-'));

    try {
      const composed = join(work, 'composed');
      build(composed, 'stable', sha);
      build(join(composed, 'next'), 'next', nextSha);
      const store = new ContentStore(join(work, 'source'));
      const resource = store.resource(
        'site/src/content/api/sprite.json',
        'api',
        jsonBytes({ symbol: 'Sprite', title: 'Sprite', sections: [] }),
      );
      const index = store.resource(
        'indexes/search.json',
        'search',
        jsonBytes([{ id: 'api/sprite', kind: 'api', title: 'Sprite', text: 'sprite', route: 'api/sprite/' }]),
      );
      const entry = store.manifest(release, [resource, index]);
      store.publish({ schemaVersion: 1, stable: release.id, next: null, versions: [entry] });
      const output = join(work, 'output');
      expect(composeArchivePlatform(composed, store.root, output).pages).toBeGreaterThan(0);
      expect(readFileSync(join(output, 'en/api/sprite/index.html'), 'utf8')).toBe('fixture sprite stable');
      expect(readFileSync(join(output, 'next/en/api/sprite/index.html'), 'utf8')).toBe('fixture sprite next');
      expect(readFileSync(join(output, 'latest/en/api/sprite/index.html'), 'utf8')).toContain('location.search+location.hash');
      const archive = readFileSync(join(output, 'v0.21.0/de/api/sprite/index.html'), 'utf8');
      expect(archive).toContain('data-version="v0.21.0"');
      expect(archive).toContain('not a qualified historical runtime');
      expect(readFileSync(join(output, '_versions/version-content-client.js'), 'utf8')).toContain('./version-content.js');
      expect(() => composeArchivePlatform(composed, store.root, output)).toThrow('empty');
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });

  it('fetches exact historical records and rejects a corrupted blob rather than using another version', async () => {
    const work = mkdtempSync(join(tmpdir(), 'version-client-'));

    try {
      const store = new ContentStore(work);
      const data = store.resource('api.json', 'api', jsonBytes({ title: 'Original' }));
      const entry = store.manifest(release, [data]);
      store.publish({ schemaVersion: 1, stable: release.id, next: null, versions: [entry] });
      let corrupt = false;

      const request: typeof fetch = async input => {
        let url: string;

        if (typeof input === 'string') {
          url = input;
        } else if (input instanceof URL) {
          url = input.href;
        } else {
          url = input.url;
        }

        const path = url.replace('/test/', '');
        const bytes = corrupt && path.endsWith(data.sha256) ? Buffer.from('tampered') : readFileSync(join(work, path));

        return new Response(new Uint8Array(bytes));
      };

      const browser = new VersionContentClient('/test/', request);
      expect(await browser.json(await browser.resolve('latest'), 'api.json')).toEqual({ title: 'Original' });
      await expect(browser.resolve('v0.22.0')).rejects.toThrow('not available');
      await expect(browser.text(entry, 'unknown')).rejects.toThrow('not available');
      corrupt = true;
      await expect(browser.json(entry, 'api.json')).rejects.toThrow('integrity');
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });
});
