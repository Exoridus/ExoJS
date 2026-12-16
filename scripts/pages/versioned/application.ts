import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

import type { ResourceRef, VersionEntry } from '../../../site/src/lib/version-content.ts';
import { checkTreeSafety } from '../archive-safety.ts';
import { readSiteBuildManifest, SITE_BUILD_FILE, verifySiteTree } from '../site-manifest.ts';
import { type ContentStore } from './store.ts';

/** Archive a verified application as complete file references. Never execute it from the blob paths:
 * relative imports, workers, MIME types and import maps require the original directory layout.
 */
export const archiveApplication = (store: ContentStore, dir: string, id: string, sourceSha: string): VersionEntry => {
  const built = readSiteBuildManifest(dir);
  const problems = [...checkTreeSafety(dir), ...verifySiteTree(dir, built)];

  if (built.sourceSha !== sourceSha || problems.length) {
    throw new Error(`Application archive verification failed: ${problems.join('; ')}`);
  }

  const resources: ResourceRef[] = [...built.files.map(file => file.path), SITE_BUILD_FILE].map(path =>
    store.resource(`application/${path}`, 'application', readFileSync(join(dir, path))),
  );

  // A local/test application archive must not advertise a published/executable route.
  return store.manifest({ id, sourceSha, packageVersion: built.packageVersion, applicationBase: null }, resources, 'application');
};

/** Materialize only into a new/empty directory, preserving every original path and byte. */
export const materializeApplication = (store: ContentStore, entry: VersionEntry, directory: string): void => {
  const manifest = store.loadManifest(entry);
  const target = resolve(directory);

  if (existsSync(target) && readdirSync(target).length !== 0) {
    throw new Error('Application destination must be empty');
  }

  const refs = manifest.resources.filter(ref => ref.kind === 'application');

  if (!refs.some(ref => ref.path === `application/${SITE_BUILD_FILE}`)) {
    throw new Error('This snapshot has no application artifact');
  }

  for (const ref of refs) {
    if (!ref.path.startsWith('application/')) {
      throw new Error('Invalid application resource namespace');
    }

    store.read(ref.sha256, ref.size);
  }

  mkdirSync(target, { recursive: true });

  for (const ref of refs) {
    const path = join(target, ref.path.slice('application/'.length));
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, store.read(ref.sha256, ref.size), { flag: 'wx' });
  }

  const built = readSiteBuildManifest(target);
  const problems = verifySiteTree(target, built);

  if (built.sourceSha !== entry.sourceSha || built.packageVersion !== entry.packageVersion || problems.length) {
    throw new Error(`Materialized application verification failed: ${problems.join('; ')}`);
  }
};
