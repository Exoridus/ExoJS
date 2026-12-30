import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { posix, resolve, sep } from 'node:path';

import type { Plugin } from 'vite';

import { contentAttribution, type ContentManifest, selectContent } from './content.js';

const packageRoot = resolve(import.meta.dirname, '..');
const name = '@codexo/exojs-assets';
const mediaCall = /assetUrl\("([\w./-]+)"\)/g;
const retainedPath = /["']__exojs_asset__:([\w./-]+)["']/g;

export interface AssetLibraryOptions {
  /** Directory containing media at the catalog's logical paths, relative to the Vite root. */
  readonly mediaRoot?: string;
}

/** Serves the catalog in Vite development and emits only the used content and its dependency closure in production. */
export const assetLibrary = ({ mediaRoot }: AssetLibraryOptions = {}): Plugin => {
  const manifestBytes = readFileSync(resolve(packageRoot, 'manifest.json'));
  const manifest = JSON.parse(manifestBytes.toString('utf8')) as ContentManifest;
  const output = `exo-assets/${createHash('sha256').update(manifestBytes).digest('hex').slice(0, 20)}`;
  const paths = new Set<string>();
  let mediaDirectory = resolve(packageRoot, 'media');
  let base = '/';
  let build = false;

  return {
    name: 'exojs-asset-library',
    enforce: 'pre',
    config: () => ({
      optimizeDeps: { exclude: [name, `${name}/fixtures`, ...new Set(manifest.entries.map(entry => `${name}/${entry.category}`))] },
    }),
    configResolved(config) {
      build = config.command === 'build';
      base = config.base;

      if (mediaRoot !== undefined) {
        mediaDirectory = resolve(config.root, mediaRoot);
      }
    },
    buildStart() {
      paths.clear();
    },
    transform(code, id) {
      if (!id.startsWith(`${packageRoot.split(sep).join('/')}/`) || !id.includes('/generated/') || !code.includes('assetUrl(')) {
        return;
      }

      const source = code.replaceAll('/* @__PURE__ */ assetUrl(', 'assetUrl(');

      if (build) {
        // Vite normally emits URL imports before tree-shaking, when every catalog entry is still live.
        return source.replaceAll(mediaCall, (_call, path: string) => JSON.stringify(`__exojs_asset__:${path}`));
      }

      const directory = mediaDirectory.split(sep).join('/');

      return source.replaceAll(
        mediaCall,
        (_call, path: string) => `new URL(${JSON.stringify(`${base}@fs/${directory}/${path}`)}, import.meta.url).href`,
      );
    },
    renderChunk: {
      order: 'pre',
      handler(code, chunk) {
        let changed = false;
        const rewritten = code.replaceAll(retainedPath, (_match, path: string) => {
          paths.add(path);
          changed = true;

          return `new URL(${JSON.stringify(posix.relative(posix.dirname(chunk.fileName), `${output}/${path}`))}, import.meta.url).href`;
        });

        return changed ? { code: rewritten, map: null } : null;
      },
    },
    generateBundle() {
      const files = selectContent(manifest, paths);

      if (files.length === 0) {
        return;
      }

      for (const file of files) {
        const source = readFileSync(resolve(mediaDirectory, file.path));

        if (source.byteLength !== file.bytes || createHash('sha256').update(source).digest('hex') !== file.sha256) {
          this.error(`Content does not match the catalog: ${file.path}`);
        }

        this.emitFile({ type: 'asset', fileName: `${output}/${file.path}`, source });
      }

      this.emitFile({ type: 'asset', fileName: `${output}/ATTRIBUTION.txt`, source: contentAttribution(manifest, files) });
    },
  };
};
