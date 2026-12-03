import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, stat } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import type { BrowserContext, Route } from 'playwright';

import { type GalleryMediaManifest, parseGalleryMediaManifest } from '../src/lib/gallery-media';
import { type GalleryCaptureIdentity, selectGalleryMovie } from './gallery-e2e-media';
import { getGalleryRuntimeFingerprint } from './gallery-runtime-fingerprint';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const runFile = promisify(execFile);

export interface GalleryCaptureOptions {
  executablePath?: string;
  browserArgsFile?: string;
}

export interface GalleryMediaFixture {
  manifest: GalleryMediaManifest;
  files: ReadonlyMap<string, { path: string; contentType: string }>;
  evidenceDirectory?: string;
}

export const readGalleryCaptureIdentity = async (): Promise<GalleryCaptureIdentity> => ({
  packageVersion: (JSON.parse(await readFile(join(repoRoot, 'package.json'), 'utf8')) as { version: string }).version,
  runtimeFingerprint: getGalleryRuntimeFingerprint(repoRoot),
});

/** Record one real current example only when the built candidate has no compatible movie. */
export const prepareGalleryMovie = async (
  baseUrl: string,
  manifest: GalleryMediaManifest,
  identity: GalleryCaptureIdentity,
  catalog: ReadonlySet<string>,
  options: GalleryCaptureOptions,
): Promise<GalleryMediaFixture> => {
  const files = new Map<string, { path: string; contentType: string }>();

  if (selectGalleryMovie(manifest, identity, catalog)) {
    return { manifest, files };
  }

  const reports = join(repoRoot, '.workspace/reports/playground-e2e');
  await mkdir(reports, { recursive: true });
  const evidence = await mkdtemp(join(reports, 'gallery-media-'));
  const output = join(evidence, 'playground-media');
  const args = [
    '--import',
    'tsx',
    join(repoRoot, 'site/scripts/capture-gallery.ts'),
    '--base-url',
    baseUrl,
    '--only',
    'lighting/shadow-casters',
    '--out',
    output,
    '--evidence-dir',
    join(evidence, 'capture'),
  ];

  if (options.executablePath) {
    args.push('--executable-path', resolve(options.executablePath));
  }

  if (options.browserArgsFile) {
    args.push('--browser-args-file', resolve(options.browserArgsFile));
  }

  const result = await runFile(process.execPath, args, { cwd: repoRoot, maxBuffer: 4 * 1024 * 1024 });
  process.stdout.write(result.stdout);
  const captured = parseGalleryMediaManifest(JSON.parse(await readFile(join(output, 'manifest.json'), 'utf8')));
  assert.ok(captured, 'The isolated Gallery capture must write a valid manifest.');
  const movie = selectGalleryMovie(captured, identity, catalog);
  assert.ok(movie?.video, 'The Gallery capture must produce compatible current motion; stale or missing media cannot qualify playback.');
  assert.equal(captured.entries.length, 1, 'The Gallery check captures one explicit example.');

  for (const [path, contentType] of [
    [movie.poster, 'image/png'],
    [movie.video, 'video/webm'],
  ] as const) {
    const file = join(output, path.slice('playground-media/'.length));
    assert.ok((await stat(file)).size > 0, 'Captured Gallery media must contain actual image and movie bytes.');
    files.set(new URL(path, baseUrl).toString(), { path: file, contentType });
  }

  return {
    manifest: {
      schemaVersion: 1,
      entries: [...manifest.entries.filter(entry => entry.version !== movie.version || entry.examplePath !== movie.examplePath), movie],
    },
    files,
    evidenceDirectory: evidence,
  };
};

/** Supply genuine capture bytes at the product's data boundary without changing the site artifact. */
export const installGalleryMedia = async (
  context: BrowserContext,
  baseUrl: string,
  fixture: GalleryMediaFixture,
): Promise<() => Promise<void>> => {
  const handlers: Array<readonly [string, (route: Route) => Promise<void>]> = [
    [new URL('playground-media/manifest.json', baseUrl).toString(), route => route.fulfill({ json: fixture.manifest })],
    ...[...fixture.files].map(([url, file]) => [url, (route: Route) => route.fulfill(file)] as const),
  ];

  for (const [url, handler] of handlers) {
    await context.route(url, handler);
  }

  return async () => {
    for (const [url, handler] of handlers) {
      await context.unroute(url, handler);
    }
  };
};
