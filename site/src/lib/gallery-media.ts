export interface GalleryMedia {
  examplePath: string;
  version: string;
  packageVersion: string;
  sourceSha: string;
  runtimeFingerprint: string;
  poster: string;
  video?: string;
  width: number;
  height: number;
  capturedAt: string;
  elapsedMs: number;
  durationMs?: number;
  renderer: 'webgl2' | 'webgpu';
}

export interface GalleryMediaManifest {
  schemaVersion: 1;
  entries: GalleryMedia[];
}

const isMediaPath = (value: unknown, extensions: string): value is string =>
  typeof value === 'string' &&
  value.length < 300 &&
  new RegExp(`^playground-media/(?:[A-Za-z0-9_-]+/)*[A-Za-z0-9_.-]+\\.(${extensions})$`).test(value) &&
  !value.split('/').includes('..');

const isMedia = (value: unknown): value is GalleryMedia => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }

  const entry = value as Partial<GalleryMedia>;

  return (
    typeof entry.examplePath === 'string' &&
    /^(?:[A-Za-z0-9_-]+\/)+[A-Za-z0-9_-]+\.js$/.test(entry.examplePath) &&
    typeof entry.version === 'string' &&
    /^(?:current|\d+\.\d+\.\d+(?:-[\w.-]+)?)$/.test(entry.version) &&
    typeof entry.packageVersion === 'string' &&
    /^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(entry.packageVersion) &&
    typeof entry.sourceSha === 'string' &&
    entry.sourceSha.length > 0 &&
    entry.sourceSha.length < 100 &&
    typeof entry.runtimeFingerprint === 'string' &&
    /^[a-f\d]{64}$/.test(entry.runtimeFingerprint) &&
    isMediaPath(entry.poster, 'png|webp|jpg') &&
    (entry.video === undefined || isMediaPath(entry.video, 'webm|mp4')) &&
    typeof entry.width === 'number' &&
    Number.isInteger(entry.width) &&
    entry.width > 0 &&
    entry.width <= 8192 &&
    typeof entry.height === 'number' &&
    Number.isInteger(entry.height) &&
    entry.height > 0 &&
    entry.height <= 8192 &&
    typeof entry.capturedAt === 'string' &&
    Number.isFinite(Date.parse(entry.capturedAt)) &&
    typeof entry.elapsedMs === 'number' &&
    Number.isFinite(entry.elapsedMs) &&
    entry.elapsedMs >= 0 &&
    (entry.durationMs === undefined || (Number.isFinite(entry.durationMs) && entry.durationMs > 0 && entry.durationMs <= 15_000)) &&
    (entry.renderer === 'webgl2' || entry.renderer === 'webgpu')
  );
};

/** A failed or stale manifest leaves cards usable without substituting artwork. */
export const parseGalleryMediaManifest = (value: unknown): GalleryMediaManifest | null => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }

  const manifest = value as Partial<GalleryMediaManifest>;

  return manifest.schemaVersion === 1 &&
    Array.isArray(manifest.entries) &&
    manifest.entries.length <= 2000 &&
    manifest.entries.every(isMedia)
    ? { schemaVersion: 1, entries: manifest.entries }
    : null;
};

export const getGalleryMedia = (
  manifest: GalleryMediaManifest | null,
  path: string,
  version: string,
  current: { packageVersion: string; runtimeFingerprint: string },
): GalleryMedia | null =>
  manifest?.entries.find(
    entry =>
      entry.examplePath === path &&
      entry.version === version &&
      (version === 'current'
        ? Boolean(current.runtimeFingerprint) &&
          entry.runtimeFingerprint === current.runtimeFingerprint &&
          entry.packageVersion === current.packageVersion
        : entry.packageVersion === version),
  ) ?? null;
