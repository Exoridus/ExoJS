import { existsSync, statSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

import { hashTreeFiles } from '../site-manifest.ts';

export interface TreeMeasurement {
  files: number;
  bytes: number;
  identicalBytes: number;
  sections: Record<string, { files: number; bytes: number }>;
}

/** Uncompressed bytes only. Archive transfer size and browser transfer size are different metrics. */
export const measureTree = (root: string): TreeMeasurement => {
  const files = hashTreeFiles(root);
  const seen = new Set<string>();
  const sections: TreeMeasurement['sections'] = {};
  let bytes = 0;
  let identicalBytes = 0;

  for (const file of files) {
    bytes += file.size;

    if (seen.has(file.sha256)) {
      identicalBytes += file.size;
    }

    seen.add(file.sha256);
    const segments = file.path.split('/');
    const section = ['de', 'en'].includes(segments[0])
      ? segments.slice(0, 2).join('/')
      : segments[0] === 'vendor'
        ? segments.slice(0, 2).join('/')
        : segments[0]!;
    const measurement = (sections[section] ??= { files: 0, bytes: 0 });
    measurement.files++;
    measurement.bytes += file.size;
  }

  return { files: files.length, bytes, identicalBytes, sections };
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);

  if (!args.length) {
    throw new Error('Usage: node scripts/pages/versioned/measure.ts SITE_OR_RELEASE_TREE [ARCHIVE.zip]');
  }

  console.log(
    JSON.stringify(
      args.map(path => {
        if (!existsSync(path)) {
          throw new Error(`Measurement input missing: ${path}`);
        }

        return statSync(path).isDirectory()
          ? { path, uncompressed: measureTree(path) }
          : { path, compressedArchiveBytes: statSync(path).size };
      }),
      null,
      2,
    ),
  );
}
