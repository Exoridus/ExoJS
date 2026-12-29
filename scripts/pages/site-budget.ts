/**
 * The project's budget for the published Pages tree, measured in unpacked
 * bytes on disk. GitHub supports published sites up to 1 GB; these thresholds
 * leave headroom below that and are a project decision, not a GitHub limit.
 * A compressed artifact size says nothing about either.
 */
import type { SiteBuildManifest } from './site-manifest.ts';

export const SITE_SIZE_WARN_BYTES = 750_000_000;

export const SITE_SIZE_REFUSE_BYTES = 900_000_000;

export interface SiteSizeThresholds {
  warn: number;
  refuse: number;
}

export interface SiteSizeVerdict {
  level: 'ok' | 'warn' | 'refuse';
  bytes: number;
  message: string;
}

export interface SiteSizeForecast {
  bytes: number;
  stableBytes: number;
  nextBytes: number;
  metadataBytes: number;
  crossChannelDuplicateBytes: number;
  sharedModelBytes?: number;
  largestSections: Array<{ section: string; bytes: number }>;
}

/** Uses verified manifests to forecast the composed tree before copying its bytes. */
export const forecastSiteSize = (stable: SiteBuildManifest, next: SiteBuildManifest | null, metadataBytes: number): SiteSizeForecast => {
  const sections = new Map<string, number>();
  const stableContent = new Set(stable.files.map(file => `${file.sha256}:${file.size}`));
  let crossChannelDuplicateBytes = 0;

  for (const [channel, manifest] of [
    ['stable', stable],
    ['next', next],
  ] as const) {
    for (const file of manifest?.files ?? []) {
      const section = `${channel}/${file.path.includes('/') ? file.path.split('/')[0] : '(root)'}`;
      sections.set(section, (sections.get(section) ?? 0) + file.size);

      if (channel === 'next' && stableContent.has(`${file.sha256}:${file.size}`)) {
        crossChannelDuplicateBytes += file.size;
      }
    }
  }

  return {
    bytes: stable.totalBytes + (next?.totalBytes ?? 0) + metadataBytes,
    stableBytes: stable.totalBytes,
    nextBytes: next?.totalBytes ?? 0,
    metadataBytes,
    crossChannelDuplicateBytes,
    largestSections: [...sections]
      .map(([section, bytes]) => ({ section, bytes }))
      .sort((a, b) => b.bytes - a.bytes)
      .slice(0, 8),
  };
};

export const evaluateSiteSize = (
  bytes: number,
  thresholds: SiteSizeThresholds = { warn: SITE_SIZE_WARN_BYTES, refuse: SITE_SIZE_REFUSE_BYTES },
): SiteSizeVerdict => {
  const amount = `${bytes.toLocaleString('en-US')} unpacked bytes`;

  if (bytes >= thresholds.refuse) {
    return { level: 'refuse', bytes, message: `${amount} reaches the ${thresholds.refuse.toLocaleString('en-US')}-byte refusal budget` };
  }

  if (bytes >= thresholds.warn) {
    return { level: 'warn', bytes, message: `${amount} reaches the ${thresholds.warn.toLocaleString('en-US')}-byte warning budget` };
  }

  return { level: 'ok', bytes, message: `${amount}, below the ${thresholds.warn.toLocaleString('en-US')}-byte warning budget` };
};
