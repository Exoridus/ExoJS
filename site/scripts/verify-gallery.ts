import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { readSiteBuildManifest, type SiteBuildManifest } from '../../scripts/pages/site-manifest.ts';
import { type GalleryMedia, parseGalleryMediaManifest } from '../src/lib/gallery-media.ts';
import { changedExamples, GALLERY_CAPTURE_RECIPES, qualificationRecipes } from './gallery-capture-recipes.ts';
import { getGalleryRuntimeFingerprint } from './gallery-runtime-fingerprint.ts';

interface VerifiedEntry {
  path: string;
  producer: string;
  key: string;
  poster: string;
  video?: string;
}

/** Follow channel-artifact verification. Check the transported receipt against the verified file inventory and the local recipe set. */
export const verifyPublishedGallery = (
  site: SiteBuildManifest,
  runtimeFingerprint: string,
  value: unknown,
  evidence: unknown,
  mode: string,
) => {
  const manifest = parseGalleryMediaManifest(value);
  assert.ok(mode === 'gallery' || mode === 'smoke');
  const required = mode === 'gallery' ? GALLERY_CAPTURE_RECIPES : qualificationRecipes(changedExamples());
  const receipt = evidence as { sourceSha: string; channel: string; inventory: VerifiedEntry[] };
  assert.equal(receipt.sourceSha, site.sourceSha);
  assert.equal(receipt.channel, site.channel);
  assert.ok(manifest && manifest.entries.length === required.length && receipt.inventory.length === required.length, 'Incomplete gallery');
  const files = new Map(site.files.filter(item => item.size > 0).map(item => [item.path, item.sha256]));

  for (const recipe of required) {
    const item = receipt.inventory.find(row => row.path === recipe.path);
    const entry: GalleryMedia | undefined = manifest.entries.find(row => row.examplePath === recipe.path);
    assert.ok(item && entry, `Missing ${recipe.path}`);
    assert.match(item.producer, /^[a-f0-9]{40}$/);
    assert.match(item.key, /^[a-f0-9]{64}$/);
    assert.equal(entry.version, 'current');
    assert.equal(entry.runtimeFingerprint, runtimeFingerprint);
    assert.equal(entry.packageVersion, site.packageVersion);
    assert.equal(entry.sourceSha, site.sourceSha);
    assert.equal(entry.renderer, recipe.renderer ?? 'webgl2');
    assert.equal(entry.durationMs, recipe.durationMs || undefined);
    assert.equal(Boolean(entry.video), recipe.durationMs > 0);
    assert.match(item.poster, /^[a-f0-9]{64}$/);
    assert.equal(files.get(entry.poster), item.poster);

    if (entry.video) {
      assert.match(item.video ?? '', /^[a-f0-9]{64}$/);
      assert.equal(files.get(entry.video), item.video);
    } else {
      assert.equal(item.video, undefined);
    }
  }
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = 'site/dist';
  const read = (name: string): unknown => JSON.parse(readFileSync(join(root, 'playground-media', name), 'utf8'));
  verifyPublishedGallery(
    readSiteBuildManifest(root),
    getGalleryRuntimeFingerprint(),
    read('manifest.json'),
    read('verification.json'),
    process.argv[2]!,
  );
}
