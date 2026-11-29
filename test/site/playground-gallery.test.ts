import { describe, expect, it } from 'vitest';

import { type GalleryMedia, getGalleryMedia, parseGalleryMediaManifest } from '../../site/src/lib/gallery-media';
import { buildGalleryExampleHref, filterGalleryExamples } from '../../site/src/lib/playground-gallery';
import type { Example } from '../../site/src/lib/types';

const examples: Example[] = [
  {
    slug: 'ripple',
    path: 'filters/ripple.js',
    title: 'Pointer ripple',
    description: 'Move the pointer to distort a grid.',
    section: 'effects-rendering',
    backend: 'core',
    tags: ['shader', 'pointer'],
    capabilities: ['pointer'],
    featured: true,
    level: 'intermediate',
  },
  {
    slug: 'particles',
    path: 'particles/particles.js',
    title: 'Particle field',
    description: 'A field of moving particles.',
    section: 'particles',
    backend: 'webgpu',
    tags: ['shader', 'particles'],
    capabilities: ['webgpu'],
    featured: false,
    level: 'advanced',
  },
  {
    slug: 'hello',
    path: 'getting-started/hello.js',
    title: 'Hello world',
    description: 'Create your first scene.',
    section: 'start-here',
    backend: 'core',
    tags: ['scene'],
    featured: true,
    level: 'intro',
  },
];

const media: GalleryMedia = {
  examplePath: 'filters/ripple.js',
  version: 'current',
  packageVersion: '0.20.0',
  sourceSha: 'capture-source-sha',
  runtimeFingerprint: 'a'.repeat(64),
  poster: 'playground-media/current/filters-ripple.png',
  video: 'playground-media/current/filters-ripple.webm',
  width: 960,
  height: 600,
  capturedAt: '2026-11-28T12:00:00.000Z',
  elapsedMs: 1200,
  durationMs: 3000,
  renderer: 'webgl2',
};

describe('gallery discovery', () => {
  it('combines category, feature and every search term from the selected catalog', () => {
    const result = filterGalleryExamples(examples, {
      query: '  POINTER   effects ',
      category: 'effects-rendering',
      feature: 'shader',
      collection: 'all',
    });
    expect(result.map(example => example.path)).toEqual(['filters/ripple.js']);
    expect(filterGalleryExamples(examples, { query: 'pointer absent' })).toEqual([]);
  });

  it('matches capabilities and keeps the selected catalog featured flags authoritative', () => {
    expect(filterGalleryExamples(examples, { feature: 'webgpu' }).map(example => example.path)).toEqual(['particles/particles.js']);
    expect(filterGalleryExamples(examples, { collection: 'featured' }).map(example => example.path)).toEqual([
      'filters/ripple.js',
      'getting-started/hello.js',
    ]);
    expect(filterGalleryExamples(examples, { collection: 'featured', feature: 'webgpu' })).toEqual([]);
  });

  it('uses recent order without reviving missing paths or duplicating an example', () => {
    expect(
      filterGalleryExamples(examples, { collection: 'recent' }, [
        'missing.js',
        'getting-started/hello.js',
        'filters/ripple.js',
        'filters/ripple.js',
      ]).map(example => example.path),
    ).toEqual(['getting-started/hello.js', 'filters/ripple.js']);
  });

  it('keeps launch links scoped to the deployment and selected release', () => {
    expect(buildGalleryExampleHref('filters/ripple.js', '0.19.2', 'de', '/ExoJS/next/')).toBe(
      '/ExoJS/next/de/playground/#/0.19.2/filters/ripple',
    );
    expect(buildGalleryExampleHref('debug-layer/asset-browser.js', 'current', 'en', '/ExoJS/')).toBe('/ExoJS/en/tools/asset-browser/');
    expect(buildGalleryExampleHref('debug-layer/asset-browser.js', '0.19.2', 'en', '/ExoJS/')).toBe(
      '/ExoJS/en/playground/#/0.19.2/debug-layer/asset-browser',
    );
  });
});

describe('gallery capture provenance', () => {
  it('accepts current captures only for the same runtime, catalog and package content', () => {
    const manifest = { schemaVersion: 1 as const, entries: [media] };
    const identity = { packageVersion: '0.20.0', runtimeFingerprint: 'a'.repeat(64) };
    expect(getGalleryMedia(manifest, 'filters/ripple.js', 'current', identity)).toBe(media);
    expect(getGalleryMedia(manifest, 'filters/ripple.js', 'current', { ...identity, runtimeFingerprint: 'b'.repeat(64) })).toBeNull();
    expect(getGalleryMedia(manifest, 'filters/ripple.js', 'current', { ...identity, packageVersion: '0.21.0' })).toBeNull();
    expect(getGalleryMedia(manifest, 'filters/ripple.js', 'current', { ...identity, runtimeFingerprint: '' })).toBeNull();
    expect(getGalleryMedia(manifest, 'particles/particles.js', 'current', identity)).toBeNull();
  });

  it('never substitutes current footage for a historical release', () => {
    const historical = { ...media, version: '0.19.2', packageVersion: '0.19.2' };
    const manifest = { schemaVersion: 1 as const, entries: [media, historical] };
    const identity = { packageVersion: '0.20.0', runtimeFingerprint: 'a'.repeat(64) };
    expect(getGalleryMedia(manifest, 'filters/ripple.js', '0.19.2', identity)).toBe(historical);
    expect(getGalleryMedia(manifest, 'filters/ripple.js', '0.18.0', identity)).toBeNull();
  });

  it('accepts a valid empty capture directory and rejects untrusted media locations', () => {
    expect(parseGalleryMediaManifest({ schemaVersion: 1, entries: [] })).toEqual({ schemaVersion: 1, entries: [] });
    expect(parseGalleryMediaManifest({ schemaVersion: 1, entries: [media] })?.entries).toEqual([media]);

    for (const poster of [
      'https://example.com/fake.png',
      'playground-media/../secret.png',
      'playground-media/%2e%2e/secret.png',
      '/elsewhere.png',
    ]) {
      expect(parseGalleryMediaManifest({ schemaVersion: 1, entries: [{ ...media, poster }] })).toBeNull();
    }

    expect(parseGalleryMediaManifest({ schemaVersion: 2, entries: [media] })).toBeNull();
    expect(parseGalleryMediaManifest({ schemaVersion: 1, entries: [{ ...media, width: -1 }] })).toBeNull();
  });
});
