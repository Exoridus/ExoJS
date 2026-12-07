import { useCallback, useEffect, useState } from 'react';

import { type GalleryMedia, type GalleryMediaManifest, getGalleryMedia, parseGalleryMediaManifest } from '../lib/gallery-media';
import { GALLERY_RUNTIME_FINGERPRINT } from '../lib/playground-gallery';
import { siteBuild } from '../lib/site-build-info';

interface ManifestRequest {
  promise: Promise<GalleryMediaManifest | null>;
  controller: AbortController;
  subscribers: number;
  settled: boolean;
}

const manifests = new Map<string, ManifestRequest>();

const loadManifest = (baseUrl: string): ManifestRequest => {
  const controller = new AbortController();
  const request: ManifestRequest = {
    controller,
    subscribers: 0,
    settled: false,
    promise: fetch(`${baseUrl}playground-media/manifest.json`, { signal: controller.signal })
      .then(async response => (response.ok ? parseGalleryMediaManifest(await response.json()) : null))
      .catch(() => null)
      .finally(() => {
        request.settled = true;
      }),
  };
  manifests.set(baseUrl, request);

  return request;
};

/** Reuse the capture manifest while retaining exact release/runtime provenance checks. */
export const useCaptureMedia = (baseUrl: string): ((path: string, version: string) => GalleryMedia | null) => {
  const [manifest, setManifest] = useState<GalleryMediaManifest | null>(null);

  useEffect(() => {
    let cancelled = false;
    const request = manifests.get(baseUrl) ?? loadManifest(baseUrl);
    request.subscribers += 1;

    void request.promise.then(value => {
      if (!cancelled) {
        setManifest(value);
      }
    });

    return () => {
      cancelled = true;
      request.subscribers -= 1;

      if (request.subscribers === 0 && !request.settled) {
        request.controller.abort();
        manifests.delete(baseUrl);
      }
    };
  }, [baseUrl]);

  return useCallback(
    (path, version) =>
      getGalleryMedia(manifest, path, version, {
        packageVersion: siteBuild.packageVersion,
        runtimeFingerprint: GALLERY_RUNTIME_FINGERPRINT,
      }),
    [manifest],
  );
};
