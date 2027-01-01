import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { writeLocaleRedirects, writePlaygroundRedirects } from '../../scripts/pages/legacy-routes.ts';
import { publicationFiles } from '../../scripts/pages/publication.ts';
import { resolveSiteChannel } from '../../scripts/pages/site-channel.ts';
import {
  assertSiteBuildIdentity,
  createSiteBuildManifest,
  serializeSiteBuildManifest,
  SITE_BUILD_FILE,
  type SiteBuildIdentity,
} from '../../scripts/pages/site-manifest.ts';
import { API_SNAPSHOT, encodeApiSnapshot } from '../../scripts/pages/versioned/api-snapshot.ts';
import { EXAMPLE_ALIASES } from '../src/lib/example-aliases.ts';
import { STABLE_SITE } from '../src/lib/version-notice.ts';

/**
 * The identity of a site build and the step that turns it into the finished
 * `site-build.json`.
 *
 * The Astro config resolves the identity once, renders it into the pages and
 * leaves it in `dist/site-build.json` as a provisional record; after Pagefind
 * has written its index, this script lists and hashes the finished tree and
 * replaces the record with the manifest. The identity is therefore decided
 * exactly once per build, and the manifest covers every file Pages will
 * serve.
 */

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..');
const distDir = resolve(here, '..', 'dist');

type Env = Readonly<Record<string, string | undefined>>;

const resolveSourceSha = (env: Env): string => {
  const pinned = env['EXOJS_SITE_SOURCE_SHA'];

  if (pinned !== undefined && pinned !== '') {
    return pinned;
  }

  return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoRoot, encoding: 'utf8' }).trim();
};

/**
 * The identity of the build the current environment describes. Throws when
 * the channel contract or any identity field is invalid.
 */
export const resolveSiteBuild = (env: Env): SiteBuildIdentity => {
  const channel = resolveSiteChannel(env);
  const rootPackage = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')) as { version?: string };
  const identity: SiteBuildIdentity = {
    channel: channel.channel,
    basePath: channel.basePath,
    sourceSha: resolveSourceSha(env),
    packageVersion: rootPackage.version ?? '',
    assetProfile: 'standard',
    createdAt: env['EXOJS_SITE_BUILD_TIME'] || new Date().toISOString(),
    localTest: channel.localTest,
  };
  assertSiteBuildIdentity(identity);

  return identity;
};

const PROVISIONAL_MARKER = 'provisional';

/** Give the collection loader and archive writer one immutable input while the dev cache can refresh. */
export const pinBuildApi = (directory: string): string => {
  const file = join(directory, `build-${process.pid}.json`);
  copyFileSync(join(directory, 'api.json'), file);

  return file;
};

/** Leaves the identity in the built tree for `finalizeSiteBuild`. */
export const writeProvisionalSiteBuild = (dir: string, identity: SiteBuildIdentity, api: string): void => {
  const pages = JSON.parse(readFileSync(api, 'utf8'));
  writeFileSync(join(dir, API_SNAPSHOT), encodeApiSnapshot(identity, pages));
  writeFileSync(join(dir, SITE_BUILD_FILE), `${JSON.stringify({ [PROVISIONAL_MARKER]: true, ...identity }, null, 2)}\n`);
};

/** Only publish indexable pages that declare their own public address. */
export const writeSitemap = (dir: string): void => {
  const locations: string[] = [];

  for (const path of readdirSync(dir, { recursive: true, encoding: 'utf8' }).sort()) {
    const file = path.replaceAll('\\', '/');

    if (file !== 'index.html' && !file.endsWith('/index.html')) {
      continue;
    }

    const url = STABLE_SITE + file.slice(0, -'index.html'.length);
    const head = readFileSync(join(dir, path), 'utf8').split('</head>', 1)[0];

    if (head.includes(`<link rel="canonical" href="${url}"`) && !/name="robots"[^>]+noindex/i.test(head)) {
      locations.push(`  <url><loc>${url.replaceAll('&', '&amp;')}</loc></url>`);
    }
  }

  writeFileSync(
    join(dir, 'sitemap.xml'),
    [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
      ...locations,
      '</urlset>',
      '',
    ].join('\n'),
  );
};

/**
 * Replaces the provisional record in `dir` with the manifest of the finished
 * tree. Refuses a tree whose entry page was rendered for another base.
 */
export const finalizeSiteBuild = (dir: string): void => {
  const record = JSON.parse(readFileSync(join(dir, SITE_BUILD_FILE), 'utf8')) as Record<string, unknown>;

  if (record[PROVISIONAL_MARKER] !== true) {
    throw new Error(`[site-build] ${join(dir, SITE_BUILD_FILE)} is not the provisional record of an Astro build; run the whole site build`);
  }

  const { [PROVISIONAL_MARKER]: _marker, ...identity } = record;
  assertSiteBuildIdentity(identity as unknown as SiteBuildIdentity);
  const { basePath } = identity as unknown as SiteBuildIdentity;
  const entry = readFileSync(join(dir, 'index.html'), 'utf8');

  if (!entry.includes(`<meta name="exojs-site-base" content="${basePath}">`)) {
    throw new Error(`[site-build] index.html was not rendered for the recorded base ${basePath}`);
  }

  if (basePath === '/ExoJS/' && !identity.localTest) {
    writeSitemap(dir);
  }

  if (basePath === '/ExoJS/' || basePath === '/ExoJS/next/') {
    writePlaygroundRedirects(dir, basePath, EXAMPLE_ALIASES);
    writeLocaleRedirects(dir, basePath);
  }

  // The root blog belongs to the composer. Pagefind has already indexed
  // its public URLs. Stage the Stable fallback before hashing the channel.
  if (identity.channel === 'stable' && !identity.localTest && existsSync(join(dir, 'blog', 'index.html'))) {
    renameSync(join(dir, 'blog'), join(dir, '_publication'));
  }

  const manifest = createSiteBuildManifest(dir, identity as unknown as SiteBuildIdentity);

  if (!identity.localTest) {
    publicationFiles(dir, manifest);
  }

  writeFileSync(join(dir, SITE_BUILD_FILE), serializeSiteBuildManifest(manifest));
  console.log(
    `[site-build] ${manifest.channel} ${manifest.basePath} ${manifest.sourceSha.slice(0, 12)} ${manifest.packageVersion}: ` +
      `${manifest.fileCount} files, ${manifest.totalBytes} bytes`,
  );
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  finalizeSiteBuild(distDir);
}
