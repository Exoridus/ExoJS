import type { AssetMount } from './AssetMount';
import { type AssetLocator, type CanonicalAsset, canonicalizeSource } from './canonicalKey';

/** Controls explicit replacement when two mounted packs declare the same logical asset. */
export interface MountAssetPackOptions {
  readonly collision?: 'error' | 'replace';
}

interface MountedPackSource {
  readonly pack: AssetMount;
  readonly key: string;
  previous?: MountedPackSource | undefined;
}

interface PendingPackMount {
  readonly promise: Promise<void>;
  readonly controller: AbortController;
  cancelled: boolean;
}

/** Loader-owned source registrations; allocated only when a pack is mounted. @internal */
export interface AssetPackMountState {
  readonly sources: Map<AssetLocator, MountedPackSource>;
  readonly packs: Map<AssetMount, { readonly locators: readonly AssetLocator[]; readonly basePath: string }>;
  readonly pending: Map<AssetMount, PendingPackMount>;
  tail: Promise<void>;
  destroyed: boolean;
}

/** @internal */
export const createAssetPackMountState = (): AssetPackMountState => ({
  sources: new Map(),
  packs: new Map(),
  pending: new Map(),
  tail: Promise.resolve(),
  destroyed: false,
});

const assertPendingMount = (state: AssetPackMountState, record: PendingPackMount): void => {
  if (state.destroyed || record.cancelled) {
    throw new DOMException('The asset pack mount was cancelled.', 'AbortError');
  }
};

/** Registration is atomic and serialized in invocation order. Validate metadata before publishing any locator. @internal */
export const mountAssetPack = (
  state: AssetPackMountState,
  pack: AssetMount,
  basePath: string,
  options: MountAssetPackOptions,
): Promise<void> => {
  if (basePath.includes('#')) {
    return Promise.reject(new TypeError('Asset pack mounting requires a base path without a URL fragment.'));
  }

  if (options.collision !== undefined && !['error', 'replace'].includes(options.collision)) {
    return Promise.reject(new TypeError('Pack collision policy must be "error" or "replace".'));
  }

  if (state.packs.has(pack)) {
    return Promise.resolve();
  }

  const pending = state.pending.get(pack);

  if (pending !== undefined) {
    return pending.promise;
  }

  const replace = options.collision === 'replace';
  const record: PendingPackMount = {
    controller: new AbortController(),
    cancelled: false,
    promise: state.tail
      .then(async () => {
        assertPendingMount(state, record);

        if (typeof pack.read !== 'function') {
          throw new TypeError('An asset mount must supply read().');
        }

        // Cancellation must release the registration queue even when a borrowed
        // provider cannot interrupt its own I/O. Observe late rejections too.
        if (pack.open !== undefined) {
          const { signal } = record.controller;
          const open = pack.open.bind(pack);
          await new Promise<void>((resolve, reject) => {
            const abort = (): void => reject(signal.reason as DOMException);
            const cleanup = (): void => signal.removeEventListener('abort', abort);
            signal.addEventListener('abort', abort, { once: true });

            try {
              void open({ signal }).then(resolve, reject).finally(cleanup);
            } catch (error) {
              cleanup();

              throw error;
            }
          });
        }

        assertPendingMount(state, record);

        const keys = [...pack.keys()];
        const locators = keys.map(key => canonicalizeSource(basePath, key).normalize('NFC'));

        const unique = new Set<AssetLocator>();

        for (const key of keys) {
          const entry = pack.entry(key);

          if (
            !entry ||
            typeof entry.type !== 'string' ||
            typeof entry.format !== 'string' ||
            !Array.isArray(entry.dependencies) ||
            !entry.dependencies.every(value => typeof value === 'string')
          ) {
            throw new TypeError(`Invalid asset mount entry "${key}".`);
          }
        }

        assertPendingMount(state, record);

        for (const locator of locators) {
          if (unique.has(locator)) {
            throw new Error(`Duplicate asset locator "${locator.slice(4)}" within one mount.`);
          }

          unique.add(locator);

          if (!replace && state.sources.has(locator)) {
            throw new Error(`Asset pack collision at "${locator.slice(4)}". Use collision: 'replace' explicitly to override it.`);
          }
        }

        for (let index = 0; index < keys.length; index++) {
          const key = keys[index];
          const locator = locators[index];

          if (key !== undefined && locator !== undefined) {
            const previous = state.sources.get(locator);
            state.sources.set(locator, { pack, key, ...(previous !== undefined && { previous }) });
          }
        }

        state.packs.set(pack, { locators, basePath });
      })
      .finally(() => {
        if (state.pending.get(pack) === record) {
          state.pending.delete(pack);
        }
      }),
  };

  state.pending.set(pack, record);
  state.tail = record.promise.then(
    () => undefined,
    () => undefined,
  );

  return record.promise;
};

/** Removes one registration from every override chain, including shadowed packs. @internal */
export const unmountAssetPack = (state: AssetPackMountState | undefined, pack: AssetMount): boolean => {
  if (state === undefined) {
    return false;
  }

  const pending = state.pending.get(pack);

  if (pending !== undefined) {
    pending.cancelled = true;
    pending.controller.abort(new DOMException('The asset pack mount was cancelled.', 'AbortError'));
    state.pending.delete(pack);
  }

  const locators = state.packs.get(pack)?.locators;

  if (locators === undefined) {
    return pending !== undefined;
  }

  for (const locator of locators) {
    let source = state.sources.get(locator);

    if (source?.pack === pack) {
      if (source.previous === undefined) {
        state.sources.delete(locator);
      } else {
        state.sources.set(locator, source.previous);
      }

      source.previous = undefined;
      continue;
    }

    while (source?.previous !== undefined) {
      const previous = source.previous;

      if (previous.pack === pack) {
        source.previous = previous.previous;
        previous.previous = undefined;
        break;
      }

      source = previous;
    }
  }

  state.packs.delete(pack);

  return true;
};

/** Explicit URLs bypass logical mounts; ordinary relative and base-qualified paths converge. @internal */
export const resolveMountedAsset = (
  state: Pick<AssetPackMountState, 'sources'> | undefined,
  locator: AssetLocator,
  source: string,
): MountedPackSource | undefined => {
  if (state === undefined || /^[a-z][a-z\d+.-]*:|^\/\//i.test(source)) {
    return undefined;
  }

  return state.sources.get(locator.normalize('NFC'));
};

/** Cooking metadata is a shallow default; explicit caller options win. @internal */
export const packAssetOptions = (defaults: unknown, explicit: unknown): unknown => {
  if (defaults === undefined) {
    return explicit;
  }

  if (explicit === undefined) {
    return defaults;
  }

  if (
    defaults !== null &&
    typeof defaults === 'object' &&
    !Array.isArray(defaults) &&
    explicit !== null &&
    typeof explicit === 'object' &&
    !Array.isArray(explicit)
  ) {
    return { ...defaults, ...explicit };
  }

  return explicit;
};

/** Retain the requested resource identity while selecting an explicitly installed replacement. @internal */
export const reloadAssetPackRepresentation = (state: AssetPackMountState | undefined, asset: CanonicalAsset): CanonicalAsset => {
  const mounted = resolveMountedAsset(state, asset.locator, asset.source);

  if (mounted === undefined) {
    // An unmounted captured provider remains explicit; failure must not become a loose HTTP request.
    return asset;
  }

  const representation = mounted.pack.entry(mounted.key);

  if (representation === undefined) {
    throw new Error(`The mounted pack no longer provides "${mounted.key}".`);
  }

  return { ...asset, pack: mounted.pack, packKey: mounted.key, format: representation.format };
};

/** Cancels pending registrations without closing packs borrowed by other loaders. @internal */
export const destroyAssetPackMounts = (state: AssetPackMountState | undefined): void => {
  if (state === undefined) {
    return;
  }

  state.destroyed = true;

  for (const pending of state.pending.values()) {
    pending.cancelled = true;
    pending.controller.abort(new DOMException('The asset pack mount was cancelled.', 'AbortError'));
  }

  state.pending.clear();
  state.sources.clear();
  state.packs.clear();
};
