import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

export type ShippedKind = 'js' | 'types';

export interface ShippedLayout {
  readonly repoRoot: string;
  /** Absolute `dist/esm` directory of the Core package. */
  readonly distEsm: string;
}

interface PackageManifest {
  readonly exports?: Record<string, unknown>;
}

const CORE_NAME = '@codexo/exojs';

const readManifest = (dir: string): PackageManifest => JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as PackageManifest;

export const createShippedLayout = (repoRoot: string): ShippedLayout => ({
  repoRoot,
  distEsm: resolve(repoRoot, 'dist', 'esm'),
});

const pickTarget = (entry: unknown, conditions: readonly string[]): string | undefined => {
  if (typeof entry === 'string') {
    return entry;
  }

  if (entry === null || typeof entry !== 'object') {
    return undefined;
  }

  for (const [condition, value] of Object.entries(entry as Record<string, unknown>)) {
    if (conditions.includes(condition)) {
      const target = pickTarget(value, conditions);

      if (target !== undefined) {
        return target;
      }
    }
  }

  return undefined;
};

/**
 * Resolves `@codexo/exojs` or `@codexo/exojs/<subpath>` through the Core
 * manifest's `exports`, returning the absolute target for the requested kind,
 * or `undefined` when the specifier is not a Core specifier. Throws for a Core
 * specifier the manifest does not export for that kind.
 */
export const resolveCoreExport = (layout: ShippedLayout, specifier: string, kind: ShippedKind): string | undefined => {
  if (specifier !== CORE_NAME && !specifier.startsWith(`${CORE_NAME}/`)) {
    return undefined;
  }

  const key = specifier === CORE_NAME ? '.' : `./${specifier.slice(CORE_NAME.length + 1)}`;
  const entry = readManifest(layout.repoRoot).exports?.[key];
  const target = pickTarget(entry, kind === 'types' ? ['types'] : ['import', 'default']);

  if (target === undefined) {
    throw new Error(`"${specifier}" has no ${kind === 'types' ? 'types' : 'runtime'} target in the Core package exports.`);
  }

  return resolve(layout.repoRoot, target);
};
