import type { GalleryMedia, GalleryMediaManifest } from '../src/lib/gallery-media';

export interface GalleryCaptureIdentity {
  packageVersion: string;
  runtimeFingerprint: string;
}

export const selectGalleryMovie = (
  manifest: GalleryMediaManifest,
  identity: GalleryCaptureIdentity,
  catalog: ReadonlySet<string>,
): GalleryMedia | undefined =>
  manifest.entries
    .filter(
      entry =>
        entry.version === 'current' &&
        entry.video &&
        entry.packageVersion === identity.packageVersion &&
        entry.runtimeFingerprint === identity.runtimeFingerprint &&
        catalog.has(entry.examplePath),
    )
    .sort((left, right) => Date.parse(right.capturedAt) - Date.parse(left.capturedAt))[0];
