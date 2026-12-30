import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gunzipSync, gzipSync } from 'node:zlib';

import { readTarEntries } from '../../scripts/pages/archive-safety.ts';
import { createExecRunner } from '../../scripts/release/command-runner.ts';
import { resolveSiteBuild } from './write-site-build.ts';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const packageDirectories = [
  '.',
  'packages/exojs-tiled',
  'packages/exojs-ldtk',
  'packages/exojs-aseprite',
  'packages/exojs-assets',
  'packages/exojs-build',
];

// pnpm resolves workspace ranges concurrently. Only dependency maps are unordered;
// changing the order of conditional exports would change module resolution.
export const deterministicProjectPackage = (archive: Buffer): Buffer => {
  const tar = gunzipSync(archive);
  const entries = readTarEntries(tar).filter(entry => entry.name === 'package/package.json');

  if (entries.length !== 1 || entries[0]?.type !== 'file') {
    throw new Error('Expected one package manifest in the project archive');
  }

  const { dataOffset, size } = entries[0];
  const manifest = JSON.parse(tar.toString('utf8', dataOffset, dataOffset + size));

  for (const field of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
    const map = manifest[field];

    if (map) {
      manifest[field] = Object.fromEntries(
        Object.keys(map)
          .sort()
          .map(key => [key, map[key]]),
      );
    }
  }

  // Reordering preserves the tar member length, padding and header checksum.
  const bytes = Buffer.from(JSON.stringify(manifest, null, 2));

  if (bytes.length !== size) {
    throw new Error('Unexpected pnpm manifest serialization');
  }

  bytes.copy(tar, dataOffset);

  return gzipSync(tar);
};

/** Runnable Next exports must use the built packages served by this site, including unpublished APIs. */
export const syncProjectPackages = (corePackageRoot = repoRoot): void => {
  const vendor = join(repoRoot, 'site/public/vendor');
  const output = join(vendor, 'project-packages');
  const staging = join(vendor, 'project-packages-staging');
  const packages: Record<string, { path: string; version: string; bytes: number; sha256: string; engineRange?: string }> = {};
  const runner = createExecRunner({ echo: true, logDirectory: join(repoRoot, '.workspace/logs') });
  rmSync(staging, { recursive: true, force: true });
  mkdirSync(staging, { recursive: true });

  try {
    for (const directory of packageDirectories) {
      const cwd = directory === '.' ? corePackageRoot : join(repoRoot, directory);
      const metadata = JSON.parse(readFileSync(join(cwd, 'package.json'), 'utf8')) as {
        name: string;
        version: string;
        peerDependencies?: Record<string, string>;
      };
      const filename = `${metadata.name.replace('@codexo/', 'codexo-')}.tgz`;
      const archive = join(staging, filename);
      const result = runner.run({
        command: 'pnpm',
        args: ['pack', '--out', archive],
        cwd,
      });

      if (result.code !== 0) {
        throw new Error(`Could not prepare the standalone export for ${metadata.name}: ${result.stderr || result.stdout}`);
      }

      const bytes = deterministicProjectPackage(readFileSync(archive));
      writeFileSync(archive, bytes);
      packages[metadata.name] = {
        path: `vendor/project-packages/${filename}`,
        version: metadata.version,
        bytes: bytes.byteLength,
        sha256: createHash('sha256').update(bytes).digest('hex'),
        ...(metadata.peerDependencies?.['@codexo/exojs'] ? { engineRange: metadata.peerDependencies['@codexo/exojs'] } : {}),
      };
    }

    // Publish the manifest only after every package has been packed successfully.
    rmSync(output, { recursive: true, force: true });
    renameSync(staging, output);
    writeFileSync(
      join(vendor, 'project-packages.json'),
      `${JSON.stringify({ sourceSha: resolveSiteBuild(process.env).sourceSha, packages }, null, 2)}\n`,
    );
    console.log(`[vendor:sync] Prepared ${Object.keys(packages).length} exact-build project export packages.`);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
};

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  syncProjectPackages();
}
