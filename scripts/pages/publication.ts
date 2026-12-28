import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { hashTreeFiles, type SiteBuildManifest } from './site-manifest.ts';

// The composer is run from the trusted branch. Only article pages and their
// local assets can become root files, never another part of a preview.
const allowed = /^(?:(?:[a-z0-9-]+\/)?index\.html|source\/[a-z0-9-]+\.txt|[a-z0-9-]+\.(?:webp|svg|glb|png))$/;
const robots = '<meta name="robots" content="noindex, nofollow">';
const canonical = 'https://exoridus.github.io/ExoJS/blog/';

export interface PublicationFile {
  path: string;
  from: string;
  size: number;
  html?: string;
}

/** Prefer the continuous archive. Stable carries an independent fallback
 * snapshot for a deployment with no Next. Older builds may have neither. */
export const publicationFiles = (dir: string, manifest: SiteBuildManifest): PublicationFile[] => {
  const prefix = manifest.channel === 'next' ? 'blog/' : '_publication/';

  if (!manifest.files.some(file => file.path === `${prefix}index.html`)) {
    return [];
  }

  const result: PublicationFile[] = [];

  for (const entry of manifest.files) {
    if (!entry.path.startsWith(prefix)) {
      continue;
    }

    const name = entry.path.slice(prefix.length);

    if (!allowed.test(name)) {
      throw new Error(`Unsupported blog path: ${entry.path}`);
    }

    const from = join(dir, entry.path);
    const path = `blog/${name}`;

    if (!name.endsWith('.html')) {
      result.push({ path, from, size: entry.size });
      continue;
    }

    const source = readFileSync(from, 'utf8');
    const url = canonical + name.slice(0, -'index.html'.length);

    if (!source.includes(`<link rel="canonical" href="${url}">`) || !source.includes(robots)) {
      throw new Error(`Missing publication metadata: ${entry.path}`);
    }

    // Keep islands, styles, lazy bundles and their base in the verified
    // channel. Only the canonical article copy is indexable.
    const html = source.replace(robots, '').replaceAll(/(href|src)="\/ExoJS\/next\/blog\//g, '$1="/ExoJS/blog/');
    result.push({ path, from, html, size: Buffer.byteLength(html) });
  }

  return result;
};

export const writePublication = (dir: string, files: PublicationFile[]): void => {
  for (const file of files) {
    const target = join(dir, file.path);
    mkdirSync(dirname(target), { recursive: true });

    if (file.html === undefined) {
      copyFileSync(file.from, target);
    } else {
      writeFileSync(target, file.html);
    }
  }
};

// A second composer adds versioned documentation to an already composed
// snapshot. Re-derive its publication from the verified channels rather
// than treating every file under blog/ as trusted.
export const verifyPublication = (root: string, stable: SiteBuildManifest, next: SiteBuildManifest | null): boolean => {
  let files = next ? publicationFiles(join(root, 'next'), next) : [];

  if (!files.length) {
    files = publicationFiles(root, stable);
  }

  const dir = join(root, 'blog');

  if (!existsSync(dir)) {
    return files.length === 0;
  }

  if (hashTreeFiles(dir).length !== files.length) {
    return false;
  }

  return files.every(file => {
    const path = join(root, file.path);

    return existsSync(path) && readFileSync(path).equals(file.html === undefined ? readFileSync(file.from) : Buffer.from(file.html));
  });
};
