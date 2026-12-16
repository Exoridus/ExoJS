import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { createSiteBuildManifest, SITE_BUILD_FILE, verifySiteTree } from '../../scripts/pages/site-manifest';
import { archiveApplication, materializeApplication } from '../../scripts/pages/versioned/application';
import { projectRenderedGuide } from '../../scripts/pages/versioned/rendered-guide';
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

  for (const locale of ['en', 'de']) {
    write(
      path,
      `${locale}/guide/start/index.html`,
      `<article class="chapter-prose"><h1 id="start">${channel} start</h1><p>Guide prose.</p><pre><code>setup()</code></pre></article>`,
    );
  }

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

  it('adds language-neutral archive routes without changing either qualified app', () => {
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
        jsonBytes([
          { id: 'api/sprite', kind: 'api', title: 'Sprite', text: 'sprite', route: 'api/sprite/' },
          { id: 'guide/start', kind: 'guide', title: 'Start', text: 'setup', route: 'guide/start/' },
        ]),
      );
      const entry = store.manifest(release, [resource, index]);
      const next = store.manifest({ id: `next-${nextSha}`, sourceSha: nextSha, packageVersion: '0.21.0', applicationBase: null }, [
        resource,
        index,
      ]);
      store.publish({ schemaVersion: 1, stable: release.id, next: next.id, versions: [entry, next] });
      const output = join(work, 'output');
      const projection = composeArchivePlatform(composed, store.root, output);
      expect(projection.pages).toBeGreaterThan(0);
      expect(projection.renderedGuides).toBe(2);
      const readerStore = new ContentStore(join(output, '_versions'));
      const releaseEntry = readerStore.readRegistry().versions.find(version => version.id === release.id)!;
      const guide = readerStore.loadManifest(releaseEntry).resources.find(ref => ref.path === 'rendered-guides/start.json')!;
      expect(readerStore.read(guide.sha256).toString()).toContain('stable start');
      expect(readerStore.loadManifest(releaseEntry).resources.some(ref => ref.path === 'provenance/rendered-guides.json')).toBe(true);
      expect(readFileSync(join(output, 'en/api/sprite/index.html'), 'utf8')).toBe('fixture sprite stable');
      expect(readFileSync(join(output, 'next/en/api/sprite/index.html'), 'utf8')).toBe('fixture sprite next');
      const archive = readFileSync(join(output, 'v0.21.0/api/sprite/index.html'), 'utf8');
      expect(archive).toContain('data-version="v0.21.0"');
      expect(archive).toContain('Read-only source archive');
      const mismatch = join(work, 'mismatch');
      build(mismatch, 'stable', nextSha);
      expect(() => composeArchivePlatform(mismatch, store.root, join(work, 'rejected'))).toThrow('qualified channel identities');
      expect(readFileSync(join(output, '_versions/version-content-client.js'), 'utf8')).toContain('./version-content.js');
      expect(() => composeArchivePlatform(composed, store.root, output)).toThrow('empty');
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });

  it('projects rendered guide headings, snippets and links without executing HTML or scripts', () => {
    const nodes = projectRenderedGuide(`<script>throw new Error('never run')</script><article class="chapter-prose">
      <h2 id="setup">Setup</h2><pre><code><span>first()</span>\n<span>second()</span></code></pre>
      <a href="/ExoJS/en/api/sprite/" onclick="alert(1)">Sprite</a><script>bad()</script><iframe src="https://example.com"></iframe>
      <img src="some.png" alt="Example screenshot"><astro-island><p>Static fallback</p></astro-island></article>`);
    const serialized = JSON.stringify(nodes);
    expect(serialized).toContain('"id":"setup"');
    expect(serialized).toContain('first()\\nsecond()');
    expect(serialized).toContain('Static fallback');
    expect(serialized).toContain('Example screenshot');
    expect(serialized).not.toMatch(/onclick|bad\(\)|iframe|script|some\.png/);
    expect(() => projectRenderedGuide('<article>Wrong article</article>')).toThrow('Unsupported');
  });

  it('keeps projected guide prose identical when a tracked snippet changes', () => {
    const base = `<article class="chapter-prose"><h2>Example</h2><figure class="source-snippet">
      <a href="https://github.com/Exoridus/ExoJS/blob/${sha}/examples/example.ts">Full source</a>
      <pre><code>setup()</code></pre></figure></article>`;
    const older: string[] = [];
    const newer: string[] = [];
    const original = projectRenderedGuide(base, undefined, code => {
      older.push(code);

      return 'rendered-snippets/guide/start/1.txt';
    });
    const update = projectRenderedGuide(base.replace(sha, nextSha).replace('setup()', 'setup(2)'), undefined, code => {
      newer.push(code);

      return 'rendered-snippets/guide/start/1.txt';
    });
    expect(update).toEqual(original);
    expect(older).toEqual(['setup()']);
    expect(newer).toEqual(['setup(2)']);
  });

  it('searches published exact revisions, never presents unpublished PRs or stale Next snapshots', async () => {
    const work = mkdtempSync(join(tmpdir(), 'version-search-'));

    try {
      const store = new ContentStore(work);
      const row = { id: 'api/sprite', kind: 'api', title: 'Sprite', text: 'sprite', route: 'api/sprite/' };
      const fresh = { id: 'api/spatial', kind: 'api', title: 'Spatial', text: 'spatial', route: 'api/spatial/' };
      const index = (rows: object[]) => store.resource('indexes/search.json', 'search', jsonBytes(rows));
      const stable = store.manifest(release, [index([row])]);
      const next = store.manifest({ id: `next-${nextSha}`, sourceSha: nextSha, packageVersion: '0.21.0', applicationBase: null }, [
        index([row, fresh]),
      ]);
      const stale = store.manifest({ id: `next-${sha}`, sourceSha: sha, packageVersion: '0.21.0', applicationBase: null }, [
        index([{ ...fresh, title: 'Stale spatial' }]),
      ]);
      store.publish({ schemaVersion: 1, stable: stable.id, next: next.id, versions: [stable, next, stale] });
      let requests = 0;

      const request: typeof fetch = async input => {
        requests++;

        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;

        return new Response(new Uint8Array(readFileSync(join(work, url.replace('/test/', '')))));
      };

      const client = new VersionContentClient('/test/', request);
      expect(await client.searchArchives(stable.id, 'spatial', 'selected')).toEqual([]);
      expect(await client.searchArchives(next.id, 'spatial', 'stable')).toEqual([]);
      expect(await client.searchArchives(stable.id, 'spatial', 'all')).toMatchObject([
        { title: 'Spatial', available: false, versions: [next.id] },
      ]);
      expect(await client.searchArchives(stable.id, 'sprite', 'all')).toMatchObject([{ title: 'Sprite', available: true }]);
      const count = requests;
      await client.searchArchives(stable.id, 'sprite', 'all');
      expect(requests).toBe(count);
      await expect(client.searchArchives(stale.id, 'spatial', 'selected')).rejects.toThrow('not available');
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
      expect(await browser.json(await browser.resolve('stable'), 'api.json')).toEqual({ title: 'Original' });
      await expect(browser.resolve('v0.22.0')).rejects.toThrow('not available');
      await expect(browser.text(entry, 'unknown')).rejects.toThrow('not available');
      corrupt = true;
      await expect(browser.json(entry, 'api.json')).rejects.toThrow('integrity');
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });
});
