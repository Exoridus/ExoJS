import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, relative, resolve, sep } from 'node:path';

import type { BuildOptions, Plugin } from 'rolldown';

interface Budget {
  readonly path: string | string[];
  readonly name?: string;
}

const manifest = createRequire(import.meta.url)('./package.json') as { 'size-limit': Budget[] };
const esm = resolve(import.meta.dirname, 'dist/esm');

// Read the actual leaves of the flattened public entries. This keeps private
// helpers in the measured workloads, even when they live beside Core exports.
const boundary = new Map<string, string>();

for (const [file, name] of [
  ['index.js', ''],
  ['animation/index.js', '/animation'],
  ['assets/index.js', '/assets'],
  ['rendering/public.js', '/rendering'],
  ['rendering/sdk.js', '/rendering/sdk'],
  ['math/index.js', '/math'],
  ['lighting/2d/index.js', '/lighting/2d'],
]) {
  const entry = resolve(esm, file);

  for (const match of readFileSync(entry, 'utf8').matchAll(/^import .* from "([^"]+)"/gm)) {
    const leaf = relative(esm, resolve(dirname(entry), match[1]))
      .split(sep)
      .join('/');
    boundary.set(leaf, name);
  }
}

// Before consolidation, the domain bundles imported Core via its public
// entries. Keep measuring their incremental cost when those imports point
// directly to implementation files. Resolve from the importer, not merely
// by suffix (../index.js can now belong to any number of domains).
const coreBoundary = (path: Budget['path']): Plugin => {
  const includeMath =
    path === 'scripts/ci/spatial-size.ts' || path === 'dist/esm/rendering/3d/index.js' || path === 'dist/esm/vfx/3d/index.js';

  return {
    name: 'domain-size-core-boundary',
    resolveId(source, importer) {
      if (!importer || !source.startsWith('.')) {
        return null;
      }

      const file = relative(esm, resolve(dirname(importer), source))
        .split(sep)
        .join('/');
      const entry = boundary.get(file);

      if (entry === undefined || file.startsWith('animation/3d/')) {
        return null;
      }

      if (entry === '/lighting/2d' && path !== 'scripts/ci/vfx-lighting-size.ts') {
        return null;
      }

      if (entry === '/math' && includeMath && !/^math\/(Random|Rectangle|Vector)\.js$/.test(file)) {
        return null;
      }

      return { id: `@codexo/exojs${entry}`, external: true, moduleSideEffects: false };
    },
  };
};

export default manifest['size-limit'].map(budget => {
  // The complete Core and debug artifacts, and the standalone 3D math
  // workload, retain their own original measurement settings.
  if (!budget.name || budget.path === 'dist/esm/math/index.js') {
    return budget;
  }

  return {
    ...budget,
    modifyRolldownConfig: (config: BuildOptions) => ({ ...config, plugins: [coreBoundary(budget.path)] }),
  };
});
