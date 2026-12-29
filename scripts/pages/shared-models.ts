import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { computeContentHash, type SiteBuildManifest } from './site-manifest.ts';

export const MODEL_RESOLVER = 'vendor/exojs-assets/esm/assetUrl.js';
export const LOCAL_RESOLVER =
  "export const assetUrl = (path) => new URL(path, new URL(/* @vite-ignore */ '../media/', import.meta.url)).href;\n//# sourceMappingURL=assetUrl.js.map";
// Only builds whose editor and project downloads also use the catalog resolver opt in.
export const NEXT_RESOLVER = `${LOCAL_RESOLVER}\n// Shared model delivery v1\n`;
const prefix = 'vendor/exojs-assets/media/';
const sha = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');

export const standaloneModel = (bytes: Buffer): boolean => {
  if (
    bytes.length < 20 ||
    bytes.toString('ascii', 0, 4) !== 'glTF' ||
    bytes.readUInt32LE(4) !== 2 ||
    bytes.readUInt32LE(8) !== bytes.length ||
    bytes.toString('ascii', 16, 20) !== 'JSON'
  ) {
    return false;
  }

  const end = 20 + bytes.readUInt32LE(12);

  if (end > bytes.length) {
    return false;
  }

  try {
    let external = false;
    const document = JSON.parse(bytes.toString('utf8', 20, end), (key, value) => {
      if (key === 'uri') {
        external = true;
      }

      return value;
    });

    return document?.asset?.version === '2.0' && !external;
  } catch {
    return false;
  }
};

/** Derive the physical Next tree from two verified candidates. A changed model stays local. */
export const sharedModels = (root: string, stable: SiteBuildManifest, next: SiteBuildManifest) => {
  const paths = new Set<string>();
  const resolver = next.files.find(file => file.path === MODEL_RESOLVER);

  if (resolver?.sha256 !== sha(NEXT_RESOLVER)) {
    return null;
  }

  const inventory = new Map(stable.files.map(file => [file.path, file]));

  for (const file of next.files) {
    if (!/^vendor\/exojs-assets\/media\/models\/meridian\/[\w.-]+\.glb$/.test(file.path)) {
      continue;
    }

    const match = inventory.get(file.path);

    if (match?.sha256 !== file.sha256 || match.size !== file.size) {
      continue;
    }

    const bytes = readFileSync(join(root, file.path));

    if (sha(bytes) !== file.sha256 || bytes.length !== file.size) {
      throw new Error(`Invalid shared model: ${file.path}`);
    }

    if (standaloneModel(bytes)) {
      paths.add(file.path);
    }
  }

  if (!paths.size) {
    return null;
  }

  const names = [...paths].map(path => path.slice(prefix.length));
  const module = `const shared = new Set(${JSON.stringify(names)});\nexport const assetUrl = path => new URL(path, new URL(shared.has(path) ? '/ExoJS/${prefix}' : '../media/', import.meta.url)).href;\n`;
  const files = next.files
    .filter(file => !paths.has(file.path))
    .map(file => (file.path === MODEL_RESOLVER ? { path: file.path, size: Buffer.byteLength(module), sha256: sha(module) } : file));
  const manifest = {
    ...next,
    files,
    fileCount: files.length,
    contentHash: computeContentHash(files),
    totalBytes: files.reduce((sum, file) => sum + file.size, 0),
  };

  return { paths, module, manifest };
};
