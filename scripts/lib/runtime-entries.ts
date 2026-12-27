import { readFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const config = resolve(root, 'packages/exojs-config/typescript/workspace-paths.json');
const { paths } = JSON.parse(readFileSync(config, 'utf8')).compilerOptions as { paths: Record<string, [string]> };

interface Entry {
  readonly types: string;
  readonly import?: string;
  readonly default?: string;
}

const manifest = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')) as {
  name: string;
  exports: Record<string, Entry | string>;
};

/** Public imports and their actual distribution files, including type-only entries. */
export const runtimeEntries = Object.entries(manifest.exports).flatMap(([key, target]) => {
  if (typeof target === 'string') {
    return [];
  }
  const name = manifest.name + key.slice(1);
  const mapped = paths[name];

  if (!mapped) {
    throw new Error(`Missing workspace source for ${name}`);
  }
  const source = relative(root, resolve(dirname(config), mapped[0])).replaceAll('\\', '/');

  return [{ name, source, ...target }];
});

/** Source-mode consumers also need the private dependency behind the VFX barrel. */
export const runtimeSources: Record<string, string> = Object.fromEntries(
  Object.entries(paths)
    .filter(([name]) => name === manifest.name || name.startsWith(`${manifest.name}/`) || name === '@codexo/exojs-module-particles')
    .map(([name, [source]]) => [name, relative(root, resolve(dirname(config), source)).replaceAll('\\', '/')])
    .sort(([a], [b]) => b!.length - a!.length),
);

/** Keep side-by-side qualification builds on the selected checkout. */
export const runtimeAliases = (directory: string, source = false): Record<string, string> =>
  Object.fromEntries(
    source
      ? Object.entries(runtimeSources).map(([name, path]) => [name, resolve(directory, path)])
      : runtimeEntries.flatMap(entry => (entry.import ? [[entry.name, resolve(directory, entry.import)]] : [])),
  );
