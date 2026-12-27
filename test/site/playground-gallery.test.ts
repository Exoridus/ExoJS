import { describe, expect, it } from 'vitest';

import { type GalleryMedia, getGalleryMedia, parseGalleryMediaManifest } from '../../site/src/lib/gallery-media';
import {
  buildGalleryExampleHref,
  filterGalleryExamples,
  type GalleryFilters,
  getGalleryLabels,
} from '../../site/src/lib/playground-gallery';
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

const paths = (filters: GalleryFilters): string[] => filterGalleryExamples(examples, filters).map(example => example.path);

describe('gallery discovery', () => {
  it('combines a topic with every search term', () => {
    expect(paths({ topic: 'effects', query: '  POINTER   distort ' })).toEqual(['filters/ripple.js']);
    expect(paths({ topic: 'effects' })).toEqual(['filters/ripple.js', 'particles/particles.js']);
    expect(paths({ topic: 'basics', query: 'shader' })).toEqual([]);
    expect(paths({ query: 'pointer absent' })).toEqual([]);
    expect(paths({})).toEqual(examples.map(example => example.path));
  });

  it('finds what a developer types: plurals, requirements and two-letter words', () => {
    expect(paths({ query: 'shaders' })).toEqual(['filters/ripple.js', 'particles/particles.js']);
    const mesh = { ...examples[0]!, title: 'Mesh inside a box' };
    expect(filterGalleryExamples([mesh], { query: 'meshes boxes' })).toEqual([mesh]);
    expect(paths({ query: 'webgpu' })).toEqual(['particles/particles.js']);
    // Not the "id" inside of "grid" and "field".
    expect(paths({ query: 'id' })).toEqual([]);
    expect(paths({ query: 'gr' })).toEqual(['filters/ripple.js']);
  });

  it('lists titles before other matches and keeps the given order otherwise', () => {
    expect(paths({ query: 'particle' })).toEqual(['particles/particles.js']);
    expect(paths({ query: 'moving' })).toEqual(['particles/particles.js']);
    const mentions = { ...examples[0]!, path: 'filters/mention.js', description: 'Not the hello world.' };
    expect(filterGalleryExamples([mentions, ...examples], { query: 'hello' }).map(example => example.path)).toEqual([
      'getting-started/hello.js',
      'filters/mention.js',
    ]);
  });

  it('labels a card in the words of the topics and names what the visitor needs', () => {
    expect(getGalleryLabels(examples[0]!)).toEqual(['Effects']);
    expect(getGalleryLabels(examples[1]!)).toEqual(['Effects', 'Needs WebGPU']);
    expect(getGalleryLabels({ ...examples[0]!, tags: ['shader', 'physics', '3d'] })).toEqual(['Effects', '3D']);
  });

  it('keeps launch links scoped to the deployment and selected release', () => {
    expect(buildGalleryExampleHref('filters/ripple.js', '0.19.2', '/ExoJS/next/')).toBe('/ExoJS/next/playground/#/0.19.2/filters/ripple');
    expect(buildGalleryExampleHref('debug-layer/asset-browser.js', 'current', '/ExoJS/')).toBe('/ExoJS/tools/asset-browser/');
    expect(buildGalleryExampleHref('debug-layer/asset-browser.js', '0.19.2', '/ExoJS/')).toBe(
      '/ExoJS/playground/#/0.19.2/debug-layer/asset-browser',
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
