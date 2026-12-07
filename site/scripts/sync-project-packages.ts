import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { createExecRunner } from '../../scripts/release/command-runner.ts';
import { resolveSiteBuild } from './write-site-build.ts';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const packageDirectories = [
  '.',
  'packages/exojs-tiled',
  'packages/exojs-ldtk',
  'packages/exojs-aseprite',
  'packages/exojs-demo-assets',
  'packages/exojs-build',
];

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

      const bytes = readFileSync(archive);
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
