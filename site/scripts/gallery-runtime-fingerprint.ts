import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const RUNTIME_PACKAGES = [
  'exojs-aseprite',
  'exojs-audio-fx',
  'exojs-assets',
  'exojs-ldtk',
  'exojs-lighting',
  'exojs-particles',
  'exojs-pathfinding',
  'exojs-physics',
  'exojs-skeleton',
  'exojs-spatial',
  'exojs-tiled',
  'exojs-tilemap',
  'exojs-tilemap-physics',
  'exojs-vfx',
] as const;

const filesUnder = (directory: string, generatedExamples = false): string[] => {
  if (!existsSync(directory)) {
    return [];
  }

  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const path = join(directory, entry.name);

    if (entry.name.startsWith('.') || entry.isSymbolicLink()) {
      return [];
    }

    if (entry.isDirectory()) {
      return filesUnder(path, generatedExamples);
    }

    return generatedExamples && (path.endsWith('.js') || path.endsWith('.d.ts')) ? [] : [path];
  });
};

/** Captures follow runtime content; a UI or media-only commit does not invalidate them. */
export const getGalleryRuntimeFingerprint = (repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..')): string => {
  const hash = createHash('sha256');
  const runtimePackages = RUNTIME_PACKAGES.map(name =>
    name === 'exojs-assets' && !existsSync(join(repoRoot, 'packages/exojs-assets/package.json')) ? 'exojs-demo-assets' : name,
  );
  const roots = [join(repoRoot, 'src'), ...runtimePackages.map(name => join(repoRoot, 'packages', name, 'src'))];
  const toKey = (file: string): string => relative(repoRoot, file).replaceAll('\\', '/');
  // Order by repository path, not native path: a Windows separator sorts after digits and capitals, which would hash a different order than CI.
  const files = [...roots.flatMap(root => filesUnder(root)), ...filesUnder(join(repoRoot, 'examples'), true)]
    .map(file => [toKey(file), file] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  hash.update('exojs-gallery-runtime-v1\0');

  for (const [key, file] of files) {
    hash.update(key);
    hash.update('\0');
    hash.update(readFileSync(file));
    hash.update('\0');
  }

  for (const packageRoot of [repoRoot, ...runtimePackages.map(name => join(repoRoot, 'packages', name))]) {
    const file = join(packageRoot, 'package.json');

    if (!existsSync(file)) {
      continue;
    }

    const metadata = JSON.parse(readFileSync(file, 'utf8')) as { name?: string; version?: string; exports?: unknown; imports?: unknown };
    hash.update(relative(repoRoot, file).replaceAll('\\', '/'));
    hash.update('\0');
    hash.update(JSON.stringify({ name: metadata.name, version: metadata.version, exports: metadata.exports, imports: metadata.imports }));
    hash.update('\0');
  }

  return hash.digest('hex');
};
