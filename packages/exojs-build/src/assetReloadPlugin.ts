import { extname, isAbsolute, relative, resolve, sep } from 'node:path';

import type { Plugin } from 'vite';

export interface AssetReloadPluginOptions {
  /** Wait for a burst of file writes to settle before notifying clients. Defaults to 50 ms. */
  readonly debounceMs?: number;
}

interface AssetReloadServer {
  readonly config: {
    readonly root: string;
    readonly publicDir: string;
    readonly base: string;
    readonly assetsInclude: (file: string) => boolean;
  };
  readonly watcher: {
    add(paths: string[]): unknown;
    on(event: 'add' | 'change' | 'unlink', listener: (file: string) => void): unknown;
    off(event: 'add' | 'change' | 'unlink', listener: (file: string) => void): unknown;
  };
  readonly ws: {
    send(payload: { readonly type: 'custom'; readonly event: 'exojs:asset-change'; readonly data: { readonly urls: string[] } }): void;
  };
}

/** A Vite-compatible plugin contract that does not require Vite types in Rollup-only consumers. */
export interface AssetReloadPlugin {
  readonly name: string;
  readonly apply: 'serve';
  configureServer(server: AssetReloadServer): void;
  closeBundle(): void;
}

const dataExtensions = new Set([
  '.json',
  '.txt',
  '.csv',
  '.atlas',
  '.fnt',
  '.exoa',
  '.basis',
  '.ktx',
  '.ktx2',
  '.ase',
  '.aseprite',
  '.ldtk',
  '.ldtkl',
  '.tmj',
  '.tsj',
  '.tj',
  '.tmx',
  '.tx',
  '.world',
]);

const relativeFile = (directory: string, file: string): string | undefined => {
  const path = relative(directory, file);

  if (path === '' || path === '..' || path.startsWith(`..${sep}`) || isAbsolute(path)) {
    return undefined;
  }

  return path;
};

/**
 * Opt-in asset change notifications for Vite development servers. Add alongside
 * `exojs()`, then connect the browser loader through the `asset-reload` entry.
 * Public files, Vite assets and common asset data formats are watched. Additional
 * root asset formats can be selected with Vite's `assetsInclude` option.
 */
export const assetReloadPlugin = ({ debounceMs = 50 }: AssetReloadPluginOptions = {}): AssetReloadPlugin => {
  if (!Number.isFinite(debounceMs) || debounceMs < 0) {
    throw new RangeError('assetReloadPlugin debounceMs must be a finite, non-negative number.');
  }

  const cleanups = new Set<() => void>();

  return {
    name: 'exojs-asset-reload',
    apply: 'serve',
    configureServer(server): void {
      const { root, publicDir, base } = server.config;
      const basePath = new URL(base, 'http://localhost/').pathname;
      const urls = new Set<string>();
      let timeout: ReturnType<typeof setTimeout> | undefined;
      let disposed = false;

      const onChange = (file: string): void => {
        if (disposed) {
          return;
        }

        const absolute = resolve(file);
        const publicPath = publicDir ? relativeFile(publicDir, absolute) : undefined;
        const rootPath = relativeFile(root, absolute);
        const path = publicPath ?? rootPath;

        if (
          path === undefined ||
          (publicPath === undefined && !server.config.assetsInclude(absolute) && !dataExtensions.has(extname(absolute).toLowerCase()))
        ) {
          return;
        }

        const encoded = path.split(sep).map(encodeURIComponent).join('/');

        urls.add(`${basePath.endsWith('/') ? basePath : `${basePath}/`}${encoded}`);
        clearTimeout(timeout);
        timeout = setTimeout(() => {
          timeout = undefined;
          server.ws.send({ type: 'custom', event: 'exojs:asset-change', data: { urls: [...urls].sort() } });
          urls.clear();
        }, debounceMs);
      };

      server.watcher.add(publicDir ? [root, publicDir] : [root]);

      for (const event of ['add', 'change', 'unlink'] as const) {
        server.watcher.on(event, onChange);
      }

      const cleanup = (): void => {
        disposed = true;
        clearTimeout(timeout);
        urls.clear();

        for (const event of ['add', 'change', 'unlink'] as const) {
          server.watcher.off(event, onChange);
        }

        cleanups.delete(cleanup);
      };

      cleanups.add(cleanup);
    },
    closeBundle(): void {
      for (const cleanup of cleanups) {
        cleanup();
      }
    },
  } satisfies Plugin;
};
