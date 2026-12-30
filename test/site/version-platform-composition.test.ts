import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { createSiteBuildManifest, SITE_BUILD_FILE, verifySiteTree } from '../../scripts/pages/site-manifest';
import { archiveApplication, materializeApplication } from '../../scripts/pages/versioned/application';
import { websiteReleases } from '../../scripts/pages/versioned/compose-deployment';
import { projectRenderedGuide } from '../../scripts/pages/versioned/rendered-guide';
import { publishArchiveRuntime } from '../../scripts/pages/versioned/runtime';
import { composeArchivePlatform } from '../../scripts/pages/versioned/static-platform';
import { ContentStore, digest, jsonBytes } from '../../scripts/pages/versioned/store';
import { VersionContentClient } from '../../site/src/lib/version-content-client';

const sha = 'a'.repeat(40);
const nextSha = 'b'.repeat(40);
const release = { id: 'v0.21.0', sourceSha: sha, packageVersion: '0.21.0', applicationBase: null };

describe('published website history', () => {
  const publishedV0230 = '9a4c76f17c1cdc9db35313d338b0d21a29b2dea3';

  it('starts with the exact official v0.23.0 archive', () => {
    expect([...websiteReleases('v0.23.0', publishedV0230)]).toEqual([['v0.23.0', publishedV0230]]);
    expect([...websiteReleases('v0.23.0', sha)]).toEqual([['v0.23.0', publishedV0230]]);
  });

  it('retains the official v0.23.0 revision when Stable advances to v0.23.1', () => {
    expect([...websiteReleases('v0.23.1', sha)]).toEqual([
      ['v0.23.0', publishedV0230],
      ['v0.23.1', sha],
    ]);
  });

  it('does not republish older GitHub releases as website archives', () => {
    for (const tag of ['v0.20.0', 'v0.21.0', 'v0.22.0', 'v0.22.99']) {
      expect(() => websiteReleases(tag, sha)).toThrow('v0.23.0');
    }
  });
});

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
  it('shares standalone release media by bytes and retains local sidecars', () => {
    const work = mkdtempSync(join(tmpdir(), 'version-media-'));
    const vendor = 'vendor/exojs-demo-assets';
    const catalog = `${vendor}/esm/standard.generated.js`;
    const media = `${vendor}/media`;
    const output = join(work, 'output');
    const source = `const ship = new URL('../media/ship.png', import.meta.url);
const spare = new URL('../media/spare.png', import.meta.url);
const audio = new URL('../media/sprite.ogg', import.meta.url);
const fontPage = new URL('../media/font.png', import.meta.url);`;

    try {
      const publish = (name: string, ship: string, library = false) => {
        const path = join(work, name);
        const packageName = library ? '@codexo/exojs-assets' : '@codexo/exojs-demo-assets';
        const vendorRoot = `vendor/${packageName.slice('@codexo/'.length)}`;
        const modulePath = library ? `${vendorRoot}/esm/assetUrl.js` : catalog;
        const moduleSource = library
          ? "export const assetUrl = (path) => new URL(path, new URL(/* @vite-ignore */ '../media/', import.meta.url)).href;"
          : source;
        const mediaFiles = {
          'ship.png': ship,
          'spare.png': ship,
          'sprite.ogg': 'sound data',
          'sprite.json': 'segments',
          'font.png': 'font page',
        };
        write(path, 'preview.html', 'preview');
        write(path, 'vendor/exojs/esm/index.js', 'engine');
        write(path, modulePath, moduleSource);
        write(
          path,
          `${vendorRoot}/manifest.json`,
          JSON.stringify({
            package: packageName,
            schemaVersion: library ? 2 : 1,
            entries: [
              { path: 'ship.png' },
              { path: 'spare.png' },
              { path: 'sprite.ogg', transitive: ['sprite.json'] },
              { path: 'font.fnt', transitive: ['font.png'] },
            ],
            files: Object.entries(mediaFiles).map(([file, bytes]) => ({
              path: file,
              role: 'entry',
              ...(library ? {} : { profile: 'standard' }),
              bytes: bytes.length,
              sha256: digest(bytes),
            })),
          }),
        );

        for (const [file, bytes] of Object.entries(mediaFiles)) {
          write(path, `${vendorRoot}/media/${file}`, bytes);
        }

        build(path, 'stable', sha);
        const manifest = JSON.parse(readFileSync(join(path, SITE_BUILD_FILE), 'utf8'));

        return { path, manifest, runtime: publishArchiveRuntime(output, path, manifest)! };
      };

      const first = publish('first', 'original');
      const same = publish('same', 'original');
      const changed = publish('changed', 'redrawn');
      const categorized = publish('categorized', 'original', true);
      const firstMedia = `_versions/media/${digest('original')}.png`;
      const nextMedia = `_versions/media/${digest('redrawn')}.png`;
      const firstRuntime = join(output, '_versions', 'runtimes', first.runtime.identity);
      const libraryRoot = join(output, '_versions', 'runtimes', categorized.runtime.identity, 'vendor/exojs-assets');

      expect(same.runtime.identity).toBe(first.runtime.identity);
      expect(changed.runtime.identity).not.toBe(first.runtime.identity);
      expect(first.runtime.files).toContainEqual({
        path: `${media}/ship.png`,
        size: 8,
        sha256: digest('original'),
        sharedPath: firstMedia,
      });
      expect(readFileSync(join(output, firstMedia), 'utf8')).toBe('original');
      expect(readFileSync(join(output, nextMedia), 'utf8')).toBe('redrawn');
      expect(existsSync(join(firstRuntime, media, 'ship.png'))).toBe(false);
      expect(readFileSync(join(firstRuntime, media, 'sprite.json'), 'utf8')).toBe('segments');
      expect(readFileSync(join(firstRuntime, media, 'font.png'), 'utf8')).toBe('font page');
      const projected = readFileSync(join(firstRuntime, catalog), 'utf8');
      expect(projected).toContain(`new URL("/ExoJS/${firstMedia}?asset=/ship.png", import.meta.url)`);
      expect(projected).toContain(`new URL("/ExoJS/${firstMedia}?asset=/spare.png", import.meta.url)`);
      expect(readFileSync(join(firstRuntime, catalog), 'utf8')).toContain("new URL('../media/sprite.ogg', import.meta.url)");
      expect(readFileSync(join(first.path, catalog), 'utf8')).toBe(source);
      const assetUrlModule = readFileSync(join(libraryRoot, 'esm/assetUrl.js'), 'utf8');
      expect(assetUrlModule).toContain(
        `[["ship.png","/ExoJS/${firstMedia}?asset=/ship.png"],["spare.png","/ExoJS/${firstMedia}?asset=/spare.png"]]`,
      );
      expect(assetUrlModule).toContain("new URL(sharedMedia.get(path) ?? path, new URL(/* @vite-ignore */ '../media/', import.meta.url))");
      expect(existsSync(join(libraryRoot, 'media/ship.png'))).toBe(false);
      expect(readFileSync(join(libraryRoot, 'media/font.png'), 'utf8')).toBe('font page');

      write(first.path, `${media}/ship.png`, 'changed!');
      expect(() => publishArchiveRuntime(output, first.path, first.manifest)).toThrow('changed after verification');

      write(first.path, `${media}/ship.png`, 'original');
      write(first.path, `${vendor}/manifest.json`, 'null');
      build(first.path, 'stable', sha);
      const unusable = JSON.parse(readFileSync(join(first.path, SITE_BUILD_FILE), 'utf8'));
      const fallback = publishArchiveRuntime(output, first.path, unusable)!;
      const fallbackRoot = join(output, '_versions', 'runtimes', fallback.identity);
      expect(readFileSync(join(fallbackRoot, catalog), 'utf8')).toBe(source);
      expect(readFileSync(join(fallbackRoot, media, 'ship.png'), 'utf8')).toBe('original');
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });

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
      const canonical = '<link rel="canonical" href="https://exoridus.github.io/ExoJS/blog/">';
      write(composed, 'next/blog/index.html', `<meta name="robots" content="noindex, nofollow">${canonical}`);
      build(join(composed, 'next'), 'next', nextSha);
      write(composed, 'blog/index.html', canonical);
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
      expect(readFileSync(join(output, 'blog/index.html'), 'utf8')).toBe(canonical);
      write(composed, 'blog/index.html', 'wrong');
      expect(() => composeArchivePlatform(composed, store.root, join(work, 'altered'))).toThrow('failed verification');
      write(composed, 'blog/index.html', canonical);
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
      expect(archive).toContain('<a href="/ExoJS/blog/">Blog</a>');
      const legacy = join(work, 'legacy');
      build(legacy, 'stable', sha);
      build(join(legacy, 'next'), 'next', nextSha);
      const oldOutput = join(work, 'old-output');
      composeArchivePlatform(legacy, store.root, oldOutput);
      expect(readFileSync(join(oldOutput, 'v0.21.0/index.html'), 'utf8')).not.toContain('/ExoJS/blog/');
      const mismatch = join(work, 'mismatch');
      build(mismatch, 'stable', nextSha);
      build(join(mismatch, 'next'), 'next', nextSha);
      expect(() => composeArchivePlatform(mismatch, store.root, join(work, 'rejected'))).toThrow('qualified channel identities');

      const historical = join(work, 'historical');
      build(historical, 'stable', sha);
      const refreshed = join(work, 'refreshed');
      composeArchivePlatform(mismatch, store.root, refreshed, new Map([[release.id, historical]]));
      expect(JSON.parse(readFileSync(join(refreshed, SITE_BUILD_FILE), 'utf8')).sourceSha).toBe(nextSha);
      const refreshedStore = new ContentStore(join(refreshed, '_versions'));
      expect(refreshedStore.readRegistry().versions.find(version => version.id === release.id)?.sourceSha).toBe(sha);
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

  it('round-trips compressed archive text and rejects a false decoded digest or size', async () => {
    const work = mkdtempSync(join(tmpdir(), 'version-compressed-'));

    try {
      const store = new ContentStore(work);
      const text = 'sample content'.repeat(1000);
      const bytes = Buffer.from(text);
      const data = store.readerResource('api.json', 'api', bytes);
      expect(data.gzip).toEqual({ sha256: digest(bytes), size: bytes.length });
      expect(store.readerResource('poster.webp', 'media', bytes).gzip).toBeUndefined();
      const search = store.readerResource('indexes/search.json', 'search', jsonBytes([text]));
      expect(search.gzip).toBeUndefined();
      expect(() => store.manifest(release, [{ ...data, kind: 'search' }], 'reader')).toThrow('Invalid');
      expect(JSON.parse(store.read(search.sha256, search.size).toString())).toEqual([text]);
      expect(store.readResource(data)).toEqual(bytes);
      const entry = store.manifest(release, [data], 'reader');
      const client = new VersionContentClient(
        '/test/',
        async input =>
          new Response(
            new Uint8Array(
              readFileSync(join(work, (typeof input === 'string' ? input : input instanceof URL ? input.href : input.url).slice(6))),
            ),
          ),
      );
      expect(await client.text(entry, data.path)).toBe(text);
      const invalid = { ...data, gzip: { sha256: sha.padEnd(64, '0'), size: bytes.length } };
      expect(() => store.manifest(release, [invalid], 'reader')).toThrow('integrity');
      const bad = { ...store.loadManifest(entry), resources: [invalid] };
      const altered = { ...entry, manifest: store.put(jsonBytes(bad)).sha256 };
      await expect(client.text(altered, data.path)).rejects.toThrow('integrity');
      invalid.gzip.size--;
      await expect(client.text({ ...entry, manifest: store.put(jsonBytes(bad)).sha256 }, data.path)).rejects.toThrow('declared size');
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
