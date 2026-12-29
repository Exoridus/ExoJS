// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createSiteBuildManifest, SITE_BUILD_FILE, type SiteBuildIdentity } from '../../scripts/pages/site-manifest';
import { API_SNAPSHOT, decodeApiSnapshot, encodeApiSnapshot, readApiSnapshot } from '../../scripts/pages/versioned/api-snapshot';
import { snapshotSource } from '../../scripts/pages/versioned/source-snapshot';
import { ContentStore } from '../../scripts/pages/versioned/store';
import { apiInputs } from '../../site/scripts/api-cache';
import { pinBuildApi, writeProvisionalSiteBuild } from '../../site/scripts/write-site-build';

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'exo-api-'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const write = (file: string, value: string | Buffer) => {
  mkdirSync(join(root, file, '..'), { recursive: true });
  writeFileSync(join(root, file), value);
};

describe('API generation inputs', () => {
  it('invalidates dependent programs, additions, removals and toolchain changes', () => {
    write('src/entry.ts', 'export interface A {}');
    write('packages/b/src/index.ts', 'export interface B {}');
    const original = apiInputs(root);
    const files = ['src/entry.ts'];
    write('packages/b/src/index.ts', '/** B */ export interface B {}');
    const edit = apiInputs(root);
    expect(edit.key).not.toBe(original.key);
    expect(edit.fingerprint(files)).toBe(original.fingerprint(files));
    write('src/entry.ts', '/** A */ export interface A {}');
    const comment = apiInputs(root);
    expect(comment.fingerprint(files)).not.toBe(original.fingerprint(files));
    write('src/other.ts', '');
    expect(apiInputs(root).fingerprint(files)).not.toBe(comment.fingerprint(files));
    rmSync(join(root, 'src/other.ts'));
    expect(apiInputs(root).key).toBe(comment.key);

    for (const file of ['pnpm-lock.yaml', 'site/scripts/build-api.ts', 'site/src/lib/api-schema.ts', 'packages/b/tsconfig.json']) {
      const before = apiInputs(root);
      write(file, 'changed');
      expect(apiInputs(root).fingerprint(files)).not.toBe(before.fingerprint(files));
    }
  });
});

describe('versioned API records', () => {
  const identity: SiteBuildIdentity = {
    channel: 'next',
    sourceSha: 'a'.repeat(40),
    basePath: '/ExoJS/next/',
    packageVersion: '0.22.0',
    localTest: false,
    assetProfile: 'standard',
    createdAt: '2026-01-01T00:00:00.000Z',
  };
  const records = { sprite: { symbol: 'Sprite', sections: [] } };

  it('archives the rendered API even if a concurrent edit keeps the same slug', () => {
    write('api.json', JSON.stringify(records));
    const pinned = pinBuildApi(root);
    write('api.json', JSON.stringify({ sprite: { ...records.sprite, description: 'Later edit' } }));
    writeProvisionalSiteBuild(root, identity, pinned);
    expect(decodeApiSnapshot(readFileSync(join(root, API_SNAPSHOT)), identity)).toEqual(records);
  });

  const build = (payload: Buffer) => {
    write('api/all/index.html', '');
    write('api/sprite/index.html', '');
    write(API_SNAPSHOT, payload);
    write(SITE_BUILD_FILE, JSON.stringify(createSiteBuildManifest(root, identity)));
  };

  it('round-trips only the selected source, channel, version and inventoried bytes', () => {
    const bytes = encodeApiSnapshot(identity, records);
    expect(encodeApiSnapshot(identity, records)).toEqual(bytes);
    build(bytes);
    expect(readApiSnapshot(root, identity)).toEqual(records);

    for (const change of [{ sourceSha: 'b'.repeat(40) }, { channel: 'stable' as const }, { packageVersion: '0.21.0' }]) {
      expect(() => readApiSnapshot(root, { ...identity, ...change })).toThrow(/matching API/);
    }

    write(API_SNAPSHOT, 'damaged');
    expect(() => readApiSnapshot(root, identity)).toThrow(/integrity/);
  });

  it('refuses relabelled payloads and incomplete or unsafe routes', () => {
    build(encodeApiSnapshot({ ...identity, sourceSha: 'b'.repeat(40) }, records));
    expect(() => readApiSnapshot(root, identity)).toThrow(/identity/);

    for (const pages of [{}, { '../sprite': records.sprite }, { ...records, unexpected: records.sprite }]) {
      build(encodeApiSnapshot(identity, pages));
      expect(() => readApiSnapshot(root, identity)).toThrow(/routes|schema/);
    }
  });
});

it('keeps Git-era release records and indexes next from its exact build', () => {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], {
      cwd: root,
      env,
      encoding: 'utf8',
    }).trim();
  const record = (symbol: string) => ({ symbol, title: symbol, kind: 'class', description: '', sections: [] });
  const api = 'site/src/content/api/sprite.json';
  git('init', '-q');
  write('package.json', JSON.stringify({ version: '1.0.0' }));
  write('examples/examples.json', '{}');
  write('site/src/content/guide/start.mdx', 'Start');
  write(api, JSON.stringify(record('Released')));
  git('add', '.');
  git('commit', '-qm', 'release');
  git('tag', 'v1.0.0');
  git('rm', '-q', api);
  git('commit', '-qm', 'next');
  const sha = git('rev-parse', 'HEAD');
  const store = new ContentStore(join(root, 'store'));
  const site = join(root, 'dist');
  const identity: SiteBuildIdentity = {
    channel: 'next',
    sourceSha: sha,
    basePath: '/ExoJS/next/',
    packageVersion: '1.0.0',
    localTest: false,
    assetProfile: 'standard',
    createdAt: '2026-01-01T00:00:00.000Z',
  };
  write('dist/api/sprite/index.html', '');
  write(`dist/${API_SNAPSHOT}`, encodeApiSnapshot(identity, { sprite: record('Upcoming') }));
  write(`dist/${SITE_BUILD_FILE}`, JSON.stringify(createSiteBuildManifest(site, identity)));
  write(api, JSON.stringify(record('Dirty')));
  expect(() => snapshotSource(store, root, sha, 'next')).toThrow(/built site/);
  const old = snapshotSource(store, root, 'v1.0.0', 'release');
  const current = snapshotSource(store, root, sha, 'next', undefined, site);

  for (const [entry, symbol] of [
    [old, 'Released'],
    [current, 'Upcoming'],
  ] as const) {
    const resources = store.loadManifest(entry).resources;

    for (const path of [api, 'indexes/api.json', 'indexes/search.json']) {
      const file = resources.find(ref => ref.path === path)!;
      expect(store.read(file.sha256).toString()).toContain(symbol);
    }
  }
});
