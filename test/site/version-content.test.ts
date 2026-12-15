import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ContentStore, jsonBytes } from '../../scripts/pages/versioned/store';
import { englishCompatibilityHref } from '../../site/src/lib/site-locales';
import { extractSnippetRegionFromText } from '../../site/src/lib/source-snippets';
import {
  archiveGuideHref,
  parseVersionManifest,
  parseVersionRegistry,
  parseVersionSearchIndex,
  resolveVersion,
  resolveVersionResource,
  resourceBlobPath,
  searchVersionRecords,
  versionNavigationHref,
  type VersionSearchRecord,
} from '../../site/src/lib/version-content';

const sha = 'a'.repeat(40);
const nextSha = 'b'.repeat(40);
const release = { id: 'v0.21.0', sourceSha: sha, packageVersion: '0.21.0', applicationBase: null };
const next = { id: `next-${nextSha}`, sourceSha: nextSha, packageVersion: '0.21.0', applicationBase: null };
let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'version-content-'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('versioned content storage', () => {
  it('deduplicates unchanged bytes independent of logical name and preserves changed or removed content', () => {
    const store = new ContentStore(root);
    const original = store.resource('examples/old.ts', 'example', Buffer.from('old'));
    const shared = store.resource('guide/start.mdx', 'guide', Buffer.from('shared prose'));
    const renamed = store.resource('examples/new.ts', 'example', Buffer.from('old'));
    const update = store.resource('guide/start.mdx', 'guide', Buffer.from('new prose'));
    expect(renamed.sha256).toBe(original.sha256);
    expect(shared.sha256).not.toBe(update.sha256);
    const a = store.manifest(release, [original, shared]);
    const b = store.manifest(next, [renamed, update]);
    store.publish({ schemaVersion: 1, stable: a.id, next: b.id, versions: [b, a] });
    expect(resolveVersion(store.readRegistry(), 'latest')).toEqual(a);
    expect(resolveVersion(store.readRegistry(), 'next')).toEqual(b);
    expect(resolveVersion(store.readRegistry(), 'v0.19.0')).toBeNull();
    expect(resolveVersionResource(store.loadManifest(b), original.path)).toBeNull();
    expect(store.read(resolveVersionResource(store.loadManifest(a), shared.path)!.sha256).toString()).toBe('shared prose');
  });

  it('produces deterministic manifests and rejects duplicate paths and malformed identities', () => {
    const store = new ContentStore(root);
    const a = store.resource('a.json', 'api', jsonBytes({ value: 1 }));
    const b = store.resource('b.json', 'api', jsonBytes({ value: 2 }));
    expect(store.manifest(release, [a, b])).toEqual(store.manifest(release, [b, a]));
    expect(() => store.manifest(release, [a, a])).toThrow();
    expect(() => store.resource('../secret', 'asset', Buffer.from('x'))).toThrow();
    expect(() => resourceBlobPath('../bad')).toThrow();
    expect(() => parseVersionManifest({ schemaVersion: 1, ...release, id: 'v0.20.0', resources: [] })).toThrow();
    expect(() => parseVersionRegistry({ schemaVersion: 1, stable: 'unknown', next: null, versions: [] })).toThrow();
  });

  it('rejects tampered bytes, preserves immutable releases, and never collects shared references', () => {
    const store = new ContentStore(root);
    const shared = store.resource('same', 'guide', Buffer.from('shared'));
    const garbage = store.put(Buffer.from('garbage'));
    const a = store.manifest(release, [shared]);
    const b = store.manifest(next, [shared]);
    store.publish({ schemaVersion: 1, stable: a.id, next: b.id, versions: [a, b] });
    const before = readFileSync(join(root, 'registry.json'));
    expect(() => store.publish({ schemaVersion: 1, stable: null, next: b.id, versions: [b] })).toThrow('immutable release');
    expect(readFileSync(join(root, 'registry.json'))).toEqual(before);
    expect(store.garbageCollect()).toContain(garbage.sha256);
    expect(store.read(garbage.sha256).toString()).toBe('garbage');
    store.garbageCollect(false);
    expect(() => store.read(garbage.sha256)).toThrow();
    expect(store.read(shared.sha256).toString()).toBe('shared');
    writeFileSync(join(root, resourceBlobPath(shared.sha256)), 'mutated');
    expect(() => store.garbageCollect(false)).toThrow('integrity');
  });

  it('keeps snippet prose and source revisions independent and reports removed regions', () => {
    const store = new ContentStore(root);
    const prose = store.resource('guide.mdx', 'guide', Buffer.from('Same guide'));
    const snippet = (value: string): string =>
      extractSnippetRegionFromText(`// #region guide:setup\n  ${value}\n// #endregion guide:setup`, 'example.ts', 'setup');
    const old = store.resource('snippet', 'snippet', Buffer.from(snippet('old()')));
    const updated = store.resource('snippet', 'snippet', Buffer.from(snippet('new()')));
    const a = store.loadManifest(store.manifest(release, [prose, old]));
    const b = store.loadManifest(store.manifest(next, [prose, updated]));
    expect(resolveVersionResource(a, prose.path)).toEqual(resolveVersionResource(b, prose.path));
    expect(resolveVersionResource(a, 'snippet')?.sha256).not.toBe(resolveVersionResource(b, 'snippet')?.sha256);
    expect(() => extractSnippetRegionFromText('no region', 'example.ts', 'setup')).toThrow('not found');
  });

  it('preserves explicit version navigation, locale, query and anchors without inventing an application', () => {
    const entry = { ...release, applicationBase: '/ExoJS/v0.21.0/', manifest: 'a'.repeat(64) };
    expect(versionNavigationHref(entry, '/ExoJS/next/', '/ExoJS/next/de/api/sprite/', '?a=1', '#methods')).toBe(
      '/ExoJS/v0.21.0/de/api/sprite/?a=1#methods',
    );
    expect(versionNavigationHref({ ...entry, applicationBase: null }, '/ExoJS/', '/ExoJS/en/')).toBeNull();
    expect(versionNavigationHref(entry, '/ExoJS/', '/elsewhere/')).toBeNull();
  });

  it('preserves the application base and deep route for German compatibility paths', () => {
    expect(englishCompatibilityHref('/ExoJS/', '/ExoJS/de/')).toBe('/ExoJS/en/');
    expect(englishCompatibilityHref('/ExoJS/next/', '/ExoJS/next/de/api/application/')).toBe('/ExoJS/next/en/api/application/');
    expect(englishCompatibilityHref('/ExoJS/next/', '/ExoJS/next/de/guide/start')).toBe('/ExoJS/next/en/guide/start/');
    expect(englishCompatibilityHref('/ExoJS/v0.21.0/', '/ExoJS/v0.21.0/de/playground/')).toBe('/ExoJS/v0.21.0/en/playground/');
    expect(() => englishCompatibilityHref('/ExoJS/next/', '/ExoJS/de/api/application/')).toThrow();
  });

  it('retains explicit release identity in rendered guide navigation and denies active or current-version-only content', () => {
    const href = (value: string) => archiveGuideHref(value, release.id, 'en', 'guide/start/');
    expect(href('/ExoJS/de/api/sprite/#methods')).toBe('/ExoJS/v0.21.0/de/api/sprite/#methods');
    expect(href('/ExoJS/next/en/playground/#/current/2d/sprite')).toBe('/ExoJS/v0.21.0/en/playground/?example=2d%2Fsprite.js');
    expect(href('#setup')).toBe('#setup');
    expect(href('javascript:alert(1)')).toBeNull();
    expect(href('/ExoJS/en/tools/asset-browser/')).toBeNull();
    expect(href('https://github.com/Exoridus/ExoJS')).toBe('https://github.com/Exoridus/ExoJS');
  });

  it('rejects external, traversing and mismatched archive search destinations', () => {
    const row = { id: 'api/sprite', kind: 'api', title: 'Sprite', text: 'sprite', route: 'api/sprite/' };
    expect(parseVersionSearchIndex([row])).toEqual([row]);

    for (const route of ['//evil.example/', 'api/../sprite/', 'api/%2e%2e/', 'api/other/', 'javascript:alert(1)']) {
      expect(() => parseVersionSearchIndex([{ ...row, route }])).toThrow();
    }

    expect(() => parseVersionSearchIndex([row, row])).toThrow();
    expect(
      parseVersionSearchIndex([{ ...row, kind: 'example', id: 'example/2d/sprite.js', route: 'playground/?example=2d%2Fsprite.js' }]),
    ).toHaveLength(1);
    expect(() =>
      parseVersionSearchIndex([{ ...row, kind: 'example', id: 'example/../x.js', route: 'playground/?example=..%2Fx.js' }]),
    ).toThrow();
  });

  it('ranks an exact missing-slug title ahead of symbols that only mention it in their text', () => {
    const records: VersionSearchRecord[] = [
      { id: 'api/alpha', kind: 'api', title: 'Alpha', text: 'sprite', route: 'api/alpha/' },
      { id: 'api/sprite', kind: 'api', title: 'Sprite', text: 'transform', route: 'api/sprite/' },
    ];
    expect(searchVersionRecords(new Map([[release.id, records]]), release.id, 'sprite')[0]?.title).toBe('Sprite');
  });

  it('groups unchanged search revisions but marks new and changed API data unavailable in the old release', () => {
    const common: VersionSearchRecord = { id: 'api/sprite', kind: 'api', title: 'Sprite', text: 'sprite transform', route: 'api/sprite/' };
    const newApi = { ...common, id: 'api/spatial-sprite', title: 'Spatial sprite', text: 'sprite spatial transform' };
    const updated = { ...common, text: 'sprite new transform' };
    const indexes = new Map([
      [release.id, [common]],
      [next.id, [updated, newApi]],
      ['v0.20.0', [common]],
    ]);
    expect(searchVersionRecords(indexes, release.id, 'spatial')).toEqual([]);
    expect(searchVersionRecords(indexes, release.id, 'spatial', 'all')[0]?.available).toBe(false);
    const hits = searchVersionRecords(indexes, release.id, 'sprite', 'all');
    expect(hits[0]?.versions).toEqual([release.id, 'v0.20.0']);
    expect(hits.filter(hit => !hit.available)).toHaveLength(2);
  });
});
