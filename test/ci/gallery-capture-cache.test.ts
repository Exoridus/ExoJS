// @vitest-environment node
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { createSiteBuildManifest } from '../../scripts/pages/site-manifest.ts';
import {
  captureCandidate,
  captureKey,
  recordCapture,
  restoreCapture,
  saveCapture,
  verifyGallery,
} from '../../site/scripts/gallery-capture-cache.ts';
import { GALLERY_CAPTURE_RECIPES, qualificationRecipes } from '../../site/scripts/gallery-capture-recipes.ts';
import { verifyPublishedGallery } from '../../site/scripts/verify-gallery.ts';
import type { GalleryMedia } from '../../site/src/lib/gallery-media.ts';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

const fixture = () => {
  const root = mkdtempSync(join(tmpdir(), 'exo-gallery-'));
  roots.push(root);
  const recipe = { path: 'chapter/demo.js', settleMs: 600, durationMs: 3000 };
  const dependencies = [
    'preview.html',
    'vendor/exojs/esm/core/BuildInfo.js',
    'examples/chapter/demo.js',
    'examples/shared/runtime.js',
    'vendor/image.png',
  ];
  const files = [...dependencies, 'examples/chapter/demo.ts', 'examples/other.js'];

  for (const name of files) {
    mkdirSync(join(root, name, '..'), { recursive: true });
    writeFileSync(join(root, name), name.endsWith('BuildInfo.js') ? 'revision: "aaaaaaa"' : name);
  }

  const site = createSiteBuildManifest(root, {
    sourceSha: 'a'.repeat(40),
    channel: 'next',
    basePath: '/ExoJS/next/',
    assetProfile: 'standard',
    packageVersion: '0.22.0',
    createdAt: new Date().toISOString(),
    localTest: false,
  });
  const inputs = captureCandidate(root, site, 'b'.repeat(64), 'aaaaaaa');
  const candidate = { ...inputs, files: new Map(inputs.files) };
  const software = 'adapter';
  const key = captureKey(candidate, recipe, software, dependencies);
  const entry: GalleryMedia = {
    examplePath: recipe.path,
    version: 'current',
    sourceSha: site.sourceSha,
    packageVersion: site.packageVersion,
    runtimeFingerprint: candidate.runtimeFingerprint,
    poster: 'playground-media/demo.png',
    video: 'playground-media/demo.webm',
    width: 640,
    height: 360,
    capturedAt: site.createdAt,
    elapsedMs: 500,
    durationMs: 3000,
    renderer: 'webgl2',
  };
  writeFileSync(join(root, 'demo.png'), 'poster');
  writeFileSync(join(root, 'demo.webm'), 'video');
  const receipt = recordCapture(root, entry, key, dependencies);
  const cache = join(root, 'cache');
  const restore = () => restoreCapture(cache, root, candidate, recipe, software);
  const save = () => saveCapture(cache, root, recipe, receipt);
  const index = join(cache, 'chapter--demo.json');
  const writeManifest = (entries: GalleryMedia[]) =>
    writeFileSync(join(root, 'manifest.json'), JSON.stringify({ schemaVersion: 1, entries }));

  return { root, index, cache, candidate, recipe, software, dependencies, key, entry, restore, save, receipt, writeManifest };
};

describe('verified gallery reuse', () => {
  it('selects real motion, WebGPU and edited examples, independently of release inventory', () => {
    expect(qualificationRecipes([])).toHaveLength(2);
    expect(qualificationRecipes(['scene-graph/masks.js']).map(recipe => recipe.path)).toEqual(
      expect.arrayContaining(['scene-graph/masks.js', 'sprites-textures/sprite-basics.js', 'custom-renderers/custom-triangle-renderer.js']),
    );
  });
  it('rebinds equivalent media to the exact candidate and retains the producer', () => {
    const { candidate, save, restore, entry } = fixture();
    save();
    candidate.site.sourceSha = 'c'.repeat(40);
    candidate.runtimeFingerprint = 'd'.repeat(64);
    candidate.files.set('examples/other.js', 'unrelated');
    const hit = restore();
    expect(hit.entry).toMatchObject({ sourceSha: candidate.site.sourceSha, runtimeFingerprint: candidate.runtimeFingerprint });
    expect(hit.receipt.original).toEqual(entry);
  });
  it('invalidates dependencies, assets, renderer settings, adapter and channel', () => {
    const { candidate, recipe, software, dependencies, key, restore, save } = fixture();
    save();

    for (const path of [...dependencies, 'examples/chapter/demo.ts']) {
      const current = candidate.files.get(path)!;
      candidate.files.set(path, 'changed');
      expect(restore).toThrow();
      candidate.files.set(path, current);
    }

    expect(captureKey(candidate, recipe, 'other', dependencies)).not.toBe(key);
    expect(captureKey(candidate, { ...recipe, settleMs: 200 }, software, dependencies)).not.toBe(key);
    expect(() => captureKey(candidate, recipe, software, dependencies.slice(1))).toThrow();
    candidate.site.channel = 'stable';
    expect(restore).toThrow();
  });
  it('rejects missing receipts, corrupt provenance and modified media independently', () => {
    const { restore, save, cache, index, key } = fixture();
    expect(restore).toThrow();
    save();
    writeFileSync(index, readFileSync(index, 'utf8').replace('a'.repeat(40), 'f'.repeat(40)));
    expect(restore).toThrow();
    save();
    writeFileSync(join(cache, key, 'poster.png'), 'corrupt');
    expect(restore).toThrow();
    save();
    writeFileSync(join(cache, key, 'clip.webm'), '');
    expect(restore).toThrow();
    save();
    expect(restore).not.toThrow();
  });
  it('rejects partial, stale or damaged final products and missing receipts', () => {
    const { candidate, root, entry, recipe, receipt, writeManifest } = fixture();
    const receipts = new Map([[recipe.path, receipt]]);
    const verify = () => verifyGallery(root, candidate, [recipe], receipts);
    writeManifest([entry]);
    expect(verify().inventory).toHaveLength(1);
    expect(() => verifyGallery(root, candidate, GALLERY_CAPTURE_RECIPES, receipts)).toThrow();
    expect(() => verifyGallery(root, candidate, [recipe], new Map())).toThrow();
    writeManifest([]);
    expect(verify).toThrow();
    writeManifest([{ ...entry, sourceSha: 'c'.repeat(40) }]);
    expect(verify).toThrow();
    writeManifest([entry]);
    writeFileSync(join(root, 'demo.webm'), 'truncated');
    expect(verify).toThrow();
  });
});

describe('release gallery inventory', () => {
  it('requires every recipe, exact candidate, motion file and matching receipt across transfer', () => {
    const { entry, candidate } = fixture();
    const entries = GALLERY_CAPTURE_RECIPES.map(recipe => ({
      ...entry,
      examplePath: recipe.path,
      renderer: recipe.renderer ?? 'webgl2',
      poster: `playground-media/${recipe.path}.png`,
      video: recipe.durationMs ? `playground-media/${recipe.path}.webm` : undefined,
      durationMs: recipe.durationMs || undefined,
    }));
    const manifest = { schemaVersion: 1, entries };
    const hash = 'e'.repeat(64);
    const inventory = entries.map(item => ({
      producer: item.sourceSha,
      path: item.examplePath,
      key: hash,
      poster: hash,
      video: item.video ? hash : undefined,
    }));
    const receipt = { sourceSha: entry.sourceSha, channel: 'next', inventory };
    const files = entries.flatMap(item =>
      [item.poster, ...(item.video ? [item.video] : [])].map(path => ({ path, size: 1, sha256: hash })),
    );
    const site = { ...candidate.site, files };
    const verify = (value: unknown) => verifyPublishedGallery(site, candidate.runtimeFingerprint, manifest, value, 'gallery');
    expect(() => verify(receipt)).not.toThrow();
    expect(() => verify(undefined)).toThrow();
    expect(() => verify({ ...receipt, channel: 'stable' })).toThrow();
    expect(() => verify({ ...receipt, inventory: inventory.slice(1) })).toThrow();
    const movie = files.find(file => file.path.endsWith('.webm'))!;
    movie.sha256 = 'f'.repeat(64);
    expect(() => verify(receipt)).toThrow();
    movie.sha256 = hash;
    entries.pop();
    expect(() => verify(receipt)).toThrow();
  });
});
