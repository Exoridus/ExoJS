import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type { SiteBuildManifest } from '../../scripts/pages/site-manifest.ts';
import { type GalleryMedia, parseGalleryMediaManifest } from '../src/lib/gallery-media.ts';
import type { GalleryCaptureRecipe } from './gallery-capture-recipes.ts';

export const digest = (data: string | Buffer): string => createHash('sha256').update(data).digest('hex');
const hash = (value: unknown): string => digest(JSON.stringify(value));

interface Receipt {
  key: string;
  dependencies: string[];
  original: GalleryMedia;
  poster: string;
  video?: string;
}

interface Candidate {
  site: SiteBuildManifest;
  runtimeFingerprint: string;
  files: ReadonlyMap<string, string>;
  revision: string;
  metadataConsumers: Set<string>;
}

const core = 'vendor/exojs/esm/core/BuildInfo.js';

/** Only the generated revision stamp varies between equivalent production builds. Keep the actual revision for provenance checks. */
export const captureCandidate = (root: string, site: SiteBuildManifest, runtimeFingerprint: string, revision: string): Candidate => {
  const files = new Map(site.files.map(file => [file.path, file.sha256]));
  assert.match(revision, /^[a-f0-9]{7,40}$/);

  const metadataConsumers = new Set<string>();

  for (const path of files.keys()) {
    if (/^vendor\/exojs[^/]*\/esm\/(?:\w+\/)?\w*BuildInfo\.js$/.test(path)) {
      const source = readFileSync(join(root, path), 'utf8');
      const stamp = `revision: "${revision}"`;

      if (path === core) {
        assert.ok(source.includes(stamp), 'Unexpected built Core revision');
      }

      files.set(path, digest(source.replace(stamp, 'revision: "<build>"')));
    } else if (/^(?:examples|vendor\/(?:exojs[^/]*\/esm|meshoptimizer))\/.*\.m?js$/.test(path) || path === 'preview.html') {
      // Ignore only plain barrel forwarding. A consumer of build metadata, including a namespace
      // or computed import, must retain the real revision in its input key.
      const source = readFileSync(join(root, path), 'utf8')
        .replace(/^import \{ \w*[bB]uildInfo \} from "[^"]+BuildInfo\.js";$/gm, '')
        .replace(/^export \{ [\w ,]+ \};$/gm, '');

      if (/buildInfo|import\s*(?:\*|\()/i.test(source)) {
        metadataConsumers.add(path);
      }
    }
  }

  return { site, files, runtimeFingerprint, revision, metadataConsumers };
};

/** Use the exact files the browser requested, including dynamic imports, workers and media, from the verified tree. */
export const captureKey = (candidate: Candidate, recipe: GalleryCaptureRecipe, software: string, dependencies: string[]): string => {
  const { site, files } = candidate;

  for (const required of ['preview.html', core, `examples/${recipe.path}`]) {
    assert.ok(dependencies.includes(required), `Missing capture dependency: ${required}`);
  }

  const inputs = [...new Set([...dependencies, `examples/${recipe.path.replace(/\.js$/, '.ts')}`])].sort().map(path => {
    const sha = files.get(path);
    assert.ok(sha, `Unverified capture input: ${path}`);

    return [path, sha];
  });

  const revision = dependencies.some(path => candidate.metadataConsumers.has(path)) ? candidate.revision : null;

  return hash([1, site.channel, site.basePath, site.assetProfile, site.packageVersion, recipe, software, revision, inputs]);
};

const file = (path: string): Buffer => {
  assert.ok(lstatSync(path).isFile(), `Expected a regular file: ${path}`);
  const data = readFileSync(path);
  assert.ok(data.length > 0);

  return data;
};

const mediaFile = (root: string, path: string): string => join(root, path.slice('playground-media/'.length));

const validate = (receipt: Receipt, recipe: GalleryCaptureRecipe, version: string): void => {
  const { original } = receipt;
  assert.ok(parseGalleryMediaManifest({ schemaVersion: 1, entries: [original] }));
  assert.match(original.sourceSha, /^[a-f0-9]{40}$/);
  assert.equal(original.version, 'current');
  assert.equal(original.examplePath, recipe.path);
  assert.equal(original.packageVersion, version);
  assert.equal(original.renderer, recipe.renderer ?? 'webgl2');
  assert.equal(original.durationMs, recipe.durationMs || undefined);
  assert.equal(Boolean(original.video), recipe.durationMs > 0);
  assert.equal(Boolean(receipt.video), recipe.durationMs > 0);
};

const slug = (recipe: GalleryCaptureRecipe): string => recipe.path.replace(/\.js$/, '').replaceAll('/', '--');

export const recordCapture = (root: string, original: GalleryMedia, key: string, dependencies: string[]): Receipt => ({
  original,
  key,
  dependencies,
  poster: digest(file(mediaFile(root, original.poster))),
  ...(original.video ? { video: digest(file(mediaFile(root, original.video))) } : {}),
});

/** Publish the pointer last. An interrupted write cannot turn a partial result into a hit. */
export const saveCapture = (cache: string, root: string, recipe: GalleryCaptureRecipe, receipt: Receipt): void => {
  const dir = join(cache, receipt.key);
  mkdirSync(dir, { recursive: true });
  const { original } = receipt;
  writeFileSync(join(dir, 'poster.png'), file(mediaFile(root, original.poster)));

  if (original.video) {
    writeFileSync(join(dir, 'clip.webm'), file(mediaFile(root, original.video)));
  }

  const index = join(cache, `${slug(recipe)}.json`);
  writeFileSync(`${index}.tmp`, JSON.stringify({ receipt, checksum: hash(receipt) }));
  renameSync(`${index}.tmp`, index);
};

export const restoreCapture = (cache: string, root: string, candidate: Candidate, recipe: GalleryCaptureRecipe, software: string) => {
  const { receipt, checksum } = JSON.parse(file(join(cache, `${slug(recipe)}.json`)).toString()) as { receipt: Receipt; checksum: string };
  assert.equal(hash(receipt), checksum);
  validate(receipt, recipe, candidate.site.packageVersion);
  assert.equal(receipt.key, captureKey(candidate, recipe, software, receipt.dependencies));
  const dir = join(cache, receipt.key);
  assert.ok(lstatSync(dir).isDirectory());
  const poster = file(join(dir, 'poster.png'));
  const video = receipt.video ? file(join(dir, 'clip.webm')) : undefined;
  assert.equal(digest(poster), receipt.poster);
  assert.equal(video && digest(video), receipt.video);
  const content = createHash('sha256').update(poster);

  if (video) {
    content.update(video);
  }

  const name = `current/${candidate.runtimeFingerprint.slice(0, 12)}/${slug(recipe)}-${content.digest('hex').slice(0, 10)}`;
  mkdirSync(join(root, 'current', candidate.runtimeFingerprint.slice(0, 12)), { recursive: true });
  writeFileSync(join(root, `${name}.png`), poster);

  if (video) {
    writeFileSync(join(root, `${name}.webm`), video);
  }

  const entry: GalleryMedia = {
    ...receipt.original,
    sourceSha: candidate.site.sourceSha,
    runtimeFingerprint: candidate.runtimeFingerprint,
    poster: `playground-media/${name}.png`,
    ...(video ? { video: `playground-media/${name}.webm` } : {}),
  };

  return { entry, receipt };
};

/** Re-read the staged product. Never publish an incomplete selection, even after a successful process exit. */
export const verifyGallery = (
  root: string,
  candidate: Candidate,
  recipes: readonly GalleryCaptureRecipe[],
  receipts: ReadonlyMap<string, Receipt>,
) => {
  const manifest = parseGalleryMediaManifest(JSON.parse(file(join(root, 'manifest.json')).toString()));
  assert.ok(manifest && manifest.entries.length === recipes.length && receipts.size === recipes.length, 'Incomplete gallery manifest');
  const inventory = recipes.map(recipe => {
    const entry = manifest.entries.find(item => item.examplePath === recipe.path);
    const receipt = receipts.get(recipe.path);
    assert.ok(entry && receipt, `Missing gallery receipt for ${recipe.path}`);
    validate(receipt, recipe, candidate.site.packageVersion);
    assert.deepEqual(entry, {
      ...receipt.original,
      poster: entry.poster,
      ...(entry.video ? { video: entry.video } : {}),
      sourceSha: candidate.site.sourceSha,
      runtimeFingerprint: candidate.runtimeFingerprint,
    });
    assert.equal(digest(file(mediaFile(root, entry.poster))), receipt.poster);
    assert.equal(entry.video && digest(file(mediaFile(root, entry.video))), receipt.video);

    return { path: recipe.path, key: receipt.key, producer: receipt.original.sourceSha, poster: receipt.poster, video: receipt.video };
  });

  return { sourceSha: candidate.site.sourceSha, channel: candidate.site.channel, inventory };
};
