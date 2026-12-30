import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { checkTreeSafety } from '../pages/archive-safety.ts';
import { hashTreeFiles } from '../pages/site-manifest.ts';
import { scanForbiddenContent } from './full-zip.ts';
import { type ReleaseManifest, verifyManifestArtifacts } from './manifest.ts';

const COMPONENTS = [
  'npm',
  'vendor',
  'examples',
  'README.md',
  'CHANGELOG.md',
  'LICENSE',
  'release-manifest.json',
  'checksums.sha256',
] as const;

/** Experimental offline SDK projection. This is intentionally not wired into the
 * release workflow, naming, publish plan or installed-consumer gate.
 */
export const projectCompactDistribution = (fullTree: string, outputTree: string): { fullBytes: number; sdkBytes: number } => {
  const full = resolve(fullTree);
  const out = resolve(outputTree);

  if (!relative(full, out).startsWith('..') || (existsSync(out) && readdirSync(out).length)) {
    throw new Error('SDK output must be separate and empty');
  }

  const problems = checkTreeSafety(full);

  if (problems.length) {
    throw new Error(`Unsafe release tree: ${problems.join('; ')}`);
  }

  const manifest = JSON.parse(readFileSync(join(full, 'release-manifest.json'), 'utf8')) as ReleaseManifest;
  const drift = verifyManifestArtifacts(manifest, path => join(full, 'npm', path));

  if (drift.length || scanForbiddenContent(full).length) {
    throw new Error('Source release tree failed artifact verification');
  }

  for (const component of COMPONENTS) {
    if (!existsSync(join(full, component))) {
      throw new Error(`Source release lacks ${component}`);
    }
  }

  mkdirSync(out, { recursive: true });

  for (const component of COMPONENTS) {
    cpSync(join(full, component), join(out, component), { recursive: true, errorOnExist: true });
  }

  const files = hashTreeFiles(out);
  writeFileSync(
    join(out, 'sdk-projection.json'),
    `${JSON.stringify(
      {
        schemaVersion: 1,
        experimental: true,
        version: manifest.version,
        sourceSha: manifest.revision,
        websiteIncluded: false,
        files,
      },
      null,
      2,
    )}\n`,
  );

  return {
    fullBytes: hashTreeFiles(full).reduce((sum, file) => sum + file.size, 0),
    sdkBytes: hashTreeFiles(out).reduce((sum, file) => sum + file.size, 0),
  };
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [full, out] = process.argv.slice(2);

  if (!full || !out) {
    throw new Error('Usage: node --import tsx scripts/release/compact-distribution.ts FULL_TREE EMPTY_OUTPUT');
  }

  console.log(projectCompactDistribution(full, out));
}
