import { readFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

const sourcePaths = (directory: string): Record<string, string> => {
  const config = resolve(directory, 'packages/exojs-config/typescript/workspace-paths.json');
  const { paths } = JSON.parse(readFileSync(config, 'utf8')).compilerOptions as { paths: Record<string, [string]> };

  return Object.fromEntries(
    Object.entries(paths)
      .filter(([name]) => name === '@codexo/exojs' || name.startsWith('@codexo/exojs/') || name === '@codexo/exojs-module-particles')
      .map(([name, [source]]) => [name, resolve(dirname(config), source)])
      .sort(([a], [b]) => b!.length - a!.length),
  );
};

interface Entry {
  readonly types: string;
  readonly import?: string;
  readonly default?: string;
}

const readManifest = (directory: string) =>
  JSON.parse(readFileSync(resolve(directory, 'package.json'), 'utf8')) as {
    name: string;
    exports: Record<string, Entry | string>;
  };

const manifest = readManifest(root);
export const runtimeSources: Record<string, string> = Object.fromEntries(
  Object.entries(sourcePaths(root)).map(([name, path]) => [name, relative(root, path).replaceAll('\\', '/')]),
);

/** Public imports and their actual distribution files, including type-only entries. */
export const runtimeEntries = Object.entries(manifest.exports).flatMap(([key, target]) => {
  if (typeof target === 'string') {
    return [];
  }

  const name = manifest.name + key.slice(1);
  const source = runtimeSources[name];

  if (!source) {
    throw new Error(`Missing workspace source for ${name}`);
  }

  return [{ name, source, ...target }];
});

/** Always read the selected checkout or frozen distribution, never the driving revision. */
export const runtimeAliases = (directory: string, source = false): Record<string, string> => {
  if (source) {
    return sourcePaths(directory);
  }

  const pkg = readManifest(directory);

  return Object.fromEntries(
    Object.entries(pkg.exports).flatMap(([key, target]) =>
      typeof target !== 'string' && target.import ? [[pkg.name + key.slice(1), resolve(directory, target.import)]] : [],
    ),
  );
};
