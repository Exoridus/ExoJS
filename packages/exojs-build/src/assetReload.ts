/** The existing plain asset descriptor shape; options remain on the caller's object. */
export interface AssetReloadDescriptor {
  readonly type: unknown;
  readonly source?: unknown;
}

/** Nested named groups of asset descriptors registered for file-change notifications. */
export interface AssetReloadGroup<D extends AssetReloadDescriptor> {
  readonly [name: string]: D | AssetReloadGroup<D>;
}

/** The small part of a Loader used by this optional development integration. */
export interface AssetReloadLoader<D extends AssetReloadDescriptor> {
  identify(descriptor: D): { readonly resourceKey: string; readonly locator: string };
  reload(descriptor: D): Promise<unknown>;
}

/** Compatible with Vite's `import.meta.hot`; importing this module loads no Vite or Node code. */
export interface AssetReloadHot {
  on(event: 'exojs:asset-change', listener: (data: unknown) => void): void;
  off(event: 'exojs:asset-change', listener: (data: unknown) => void): void;
  dispose(cleanup: () => void): void;
}

interface ReloadEntry<D> {
  readonly descriptor: D;
  readonly locator: string;
  dirty: boolean;
  scheduled: boolean;
  running: boolean;
}

/**
 * Reload registered local assets when the opt-in Vite plugin reports a change.
 * Pass the same descriptors used to load the assets, after configuring the
 * loader's base path. Query strings do not distinguish files for this purpose.
 *
 * Wrap the call in `if (import.meta.hot)` so Vite removes it from production.
 * The returned function unsubscribes; Vite disposal calls it automatically.
 * An in-flight reload is allowed to finish, but no queued reload starts after
 * disposal. Failures are reported and retried on the next file change.
 */
export const connectAssetReload = <const D extends AssetReloadDescriptor>(
  loader: AssetReloadLoader<D>,
  descriptors: D | AssetReloadGroup<D>,
  hot: AssetReloadHot | undefined,
): (() => void) => {
  const environment = globalThis as { location?: { href: string }; document?: Readonly<Record<'baseURI', string>> };
  const href = environment.location?.href;

  if (hot === undefined || href === undefined) {
    return (): void => undefined;
  }

  const origin = new URL(href).origin;
  const base = environment.document?.baseURI ?? href;
  const byPath = new Map<string, Array<ReloadEntry<D>>>();
  const keys = new Set<string>();
  const visited = new WeakSet();
  let disposed = false;

  const localPath = (source: string): string | undefined => {
    try {
      const url = new URL(source, base);

      if (url.origin !== origin || (url.protocol !== 'http:' && url.protocol !== 'https:')) {
        return undefined;
      }

      return url.pathname
        .split('/')
        .map(segment => encodeURIComponent(decodeURIComponent(segment)))
        .join('/');
    } catch {
      return undefined;
    }
  };

  const register = (value: unknown): void => {
    if (typeof value !== 'object' || value === null || visited.has(value)) {
      return;
    }

    const prototype: unknown = Object.getPrototypeOf(value);

    if (prototype !== Object.prototype && prototype !== null) {
      return;
    }

    visited.add(value);

    if (!Object.hasOwn(value, 'type')) {
      for (const child of Object.values(value)) {
        register(child);
      }

      return;
    }

    const descriptor = value as D;

    if (typeof descriptor.source !== 'string') {
      return;
    }

    try {
      const { locator, resourceKey } = loader.identify(descriptor);
      const path = locator.startsWith('url:') ? localPath(locator.slice(4)) : undefined;

      if (path === undefined || keys.has(resourceKey)) {
        return;
      }

      keys.add(resourceKey);

      const entries = byPath.get(path) ?? [];

      entries.push({ descriptor, locator, dirty: false, scheduled: false, running: false });
      byPath.set(path, entries);
    } catch (error) {
      // eslint-disable-next-line no-console -- Report a development configuration error without rejecting the HMR handler.
      console.error(`[exojs:asset-change] Cannot register "${descriptor.source}". Check the descriptor and installed asset type.`, error);
    }
  };

  const reload = async (entry: ReloadEntry<D>): Promise<void> => {
    entry.running = true;

    while (entry.dirty) {
      if (disposed) {
        break;
      }

      entry.dirty = false;

      try {
        await loader.reload(entry.descriptor);
      } catch (error) {
        // eslint-disable-next-line no-console -- Keep the original error visible while leaving the next file change able to retry.
        console.error(`[exojs:asset-change] Cannot reload "${entry.locator}". Fix the asset and save again to retry.`, error);
      }
    }

    entry.running = false;
  };

  const onChange = (data: unknown): void => {
    if (disposed || typeof data !== 'object' || data === null || !('urls' in data) || !Array.isArray(data.urls)) {
      return;
    }

    for (const source of data.urls as unknown[]) {
      if (typeof source !== 'string' || !source.startsWith('/') || source.startsWith('//')) {
        continue;
      }

      const path = localPath(source);

      for (const entry of path === undefined ? [] : (byPath.get(path) ?? [])) {
        entry.dirty = true;

        if (entry.running || entry.scheduled) {
          continue;
        }

        entry.scheduled = true;
        queueMicrotask(() => {
          entry.scheduled = false;

          if (!disposed) {
            void reload(entry);
          }
        });
      }
    }
  };

  const unsubscribe = (): void => {
    disposed = true;
    hot.off('exojs:asset-change', onChange);
    byPath.clear();
  };

  register(descriptors);
  hot.on('exojs:asset-change', onChange);
  hot.dispose(unsubscribe);

  return unsubscribe;
};
