import { logger } from '#core/Logger';

import type { CanonicalAsset } from './canonicalKey';

/** Reports observer failures without rejecting successful asset work. @internal */
export const reportAssetObserverFailure = (error: unknown): void => {
  logger.error('Asset observer failed.', {
    source: 'assets',
    error: error instanceof Error ? error : new Error(String(error)),
  });
};

/**
 * Structural comparison of two option bags, for the dev-only ignored-options
 * diagnostic. Depth-limited: an option value nested deeper than an asset type's
 * own configuration ever goes is compared by identity rather than risking an
 * unbounded walk of whatever a caller put there.
 */
export const sameOptions = (a: unknown, b: unknown, depth = 0): boolean => {
  if (Object.is(a, b)) {
    return true;
  }

  if (depth >= 4 || typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) {
    return false;
  }

  const keys = Object.keys(a);

  return (
    keys.length === Object.keys(b).length &&
    keys.every(key => sameOptions((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key], depth + 1))
  );
};

/** Reports a seamless missing source once per canonical key. @internal */
export const warnMissingAssetSource = (asset: CanonicalAsset, error: Error): void => {
  logger.warn(
    `Asset "${asset.source}" failed to load: ${error.message} ` +
      `Seamless get()/Assets.from() fetch the literal path and heal a placeholder in place, so a typo or an ` +
      `un-preloaded alias 404s without throwing. Check the path and the loader basePath, and preload it via Assets.from() / load().`,
    { source: 'Loader', once: `loader:missing-source:${asset.key}` },
  );
};

/** Diagnose conflicting shared acquisition options once per canonical key, independently of the acquiring call shape. */
export const warnIgnoredAssetOptions = (asset: CanonicalAsset, existing: unknown, requested: unknown): void => {
  if (!__DEV__ || requested === undefined || requested === null || sameOptions(existing, requested)) {
    return;
  }

  logger.warn(
    `Asset "${asset.source}" already has a canonical acquisition, so conflicting options were ignored for the shared payload. ` +
      `The first acquisition's options win. Pass shared acquisition options on that first call; ` +
      `a catalog or descriptor leaf may retain its own local settings but does not create an independent acquisition.`,
    { source: 'Loader', once: `loader:ignored-options:${asset.key}` },
  );
};
