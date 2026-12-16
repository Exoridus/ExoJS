import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { computeContentHash, type SiteBuildManifest } from '../site-manifest.ts';
import { digest } from './store.ts';

const isRuntimeFile = (path: string): boolean =>
  path === 'preview.html' ||
  path === 'favicon.ico' ||
  (/^(examples|assets|vendor)\//.test(path) &&
    !/^vendor\/(monaco|project-packages|exojs-build)(\/|\.json$)/.test(path) &&
    !/\.(?:ts|tsx|map)$/.test(path));

/** Project the exact runner and its version-bound relative URL tree from a verified site artifact. */
export const publishArchiveRuntime = (output: string, root: string, manifest: SiteBuildManifest) => {
  const files = manifest.files.filter(file => isRuntimeFile(file.path));

  if (!['preview.html', 'vendor/exojs/esm/index.js'].every(path => files.some(file => file.path === path))) {
    return null;
  }

  const identity = computeContentHash(files);

  for (const file of files) {
    const path = join(output, '_versions', 'runtimes', identity, file.path);
    const bytes = readFileSync(join(root, file.path));

    if (digest(bytes) !== file.sha256 || bytes.length !== file.size) {
      throw new Error(`Runtime artifact changed after verification: ${file.path}`);
    }

    if (existsSync(path)) {
      if (!bytes.equals(readFileSync(path))) {
        throw new Error(`Runtime identity collision: ${file.path}`);
      }
    } else {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, bytes, { flag: 'wx' });
    }
  }

  return {
    identity,
    sourceSha: manifest.sourceSha,
    packageVersion: manifest.packageVersion,
    artifactContentHash: manifest.contentHash,
    files,
  };
};
