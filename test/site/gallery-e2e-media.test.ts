// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { selectGalleryMovie } from '../../site/scripts/gallery-e2e-media';
import type { GalleryMedia } from '../../site/src/lib/gallery-media';

const identity = { packageVersion: '0.20.0', runtimeFingerprint: 'a'.repeat(64) };
const current: GalleryMedia = {
  examplePath: 'lighting/shadow-casters.js',
  version: 'current',
  packageVersion: identity.packageVersion,
  sourceSha: 'capture-source',
  runtimeFingerprint: identity.runtimeFingerprint,
  poster: 'playground-media/current/shadow-casters.png',
  video: 'playground-media/current/shadow-casters.webm',
  width: 960,
  height: 600,
  capturedAt: '2026-12-01T12:00:00.000Z',
  elapsedMs: 1200,
  durationMs: 3000,
  renderer: 'webgl2',
};
const catalog = new Set([current.examplePath, 'filters/ripple.js']);

describe('Gallery browser-check media selection', () => {
  it('uses a compatible current capture even when an incompatible capture is newer', () => {
    const stale = {
      ...current,
      examplePath: 'filters/ripple.js',
      runtimeFingerprint: 'b'.repeat(64),
      capturedAt: '2026-12-02T12:00:00.000Z',
    };
    const entries = [current, stale];
    expect(selectGalleryMovie({ schemaVersion: 1, entries }, identity, catalog)).toBe(current);
    expect(entries).toEqual([current, stale]);
  });

  it.each([
    { runtimeFingerprint: 'b'.repeat(64) },
    { packageVersion: '0.21.0' },
    { version: '0.20.0' },
    { examplePath: 'missing/example.js' },
  ])('does not accept an incompatible playback oracle: %o', difference => {
    expect(selectGalleryMovie({ schemaVersion: 1, entries: [{ ...current, ...difference }] }, identity, catalog)).toBeUndefined();
  });

  it('requires a movie rather than accepting a still-only capture', () => {
    const still = { ...current };
    delete still.video;
    expect(selectGalleryMovie({ schemaVersion: 1, entries: [still] }, identity, catalog)).toBeUndefined();
  });

  it('chooses the newest compatible movie and does not require the capture commit to equal a UI-only commit', () => {
    const newer = { ...current, examplePath: 'filters/ripple.js', sourceSha: 'another-capture', capturedAt: '2026-12-02T12:00:00.000Z' };
    expect(selectGalleryMovie({ schemaVersion: 1, entries: [current, newer] }, identity, catalog)).toBe(newer);
  });

  it('reports the absence of a current movie instead of substituting other media', () => {
    expect(selectGalleryMovie({ schemaVersion: 1, entries: [] }, identity, catalog)).toBeUndefined();
  });
});
