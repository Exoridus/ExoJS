// @vitest-environment node
import { relative, resolve } from 'node:path';

import { build } from 'vite';
import { expect, test } from 'vitest';

test('the site benchmark reader bundles without acquiring engine or adapter modules', async () => {
  const root = resolve(import.meta.dirname, '../..');
  const modules = new Set<string>();
  const forbidden = (path: string): boolean =>
    path.startsWith('src/') ||
    /^packages\/exojs-(?!bench\/)[^/]+\/src\//.test(path) ||
    /^packages\/exojs-bench\/src\/(?:physics|rendering)\/(?:adapters|page)\//.test(path) ||
    /(?:^|\/)node_modules\/(?:playwright|playwright-core)\//.test(path);

  // Use the site's production bundler without the unit runner's source aliases.
  // Dynamic imports are traversed too: keeping a factory lazy does not isolate a
  // report from its adapter's module graph during Astro's server build.
  await build({
    configFile: false,
    root: resolve(root, 'site'),
    logLevel: 'silent',
    ssr: { noExternal: true },
    plugins: [
      {
        name: 'benchmark-report-import-boundary',
        enforce: 'pre',
        load(id) {
          const path = relative(root, id).replaceAll('\\', '/');

          if (forbidden(path)) {
            throw new Error(`The benchmark report imports acquisition code: ${path}`);
          }

          modules.add(path);

          return null;
        },
      },
    ],
    build: {
      ssr: resolve(root, 'site/src/lib/bench-unified.ts'),
      write: false,
      minify: false,
      target: 'es2022',
      rollupOptions: { treeshake: false },
    },
  });

  expect(modules).toContain('packages/exojs-bench/src/unified/evidence.ts');
  expect(modules).toContain('packages/exojs-bench/src/unified/plan.ts');
  expect(modules).toContain('packages/exojs-bench/src/physics/arms.ts');
  expect([...modules].filter(forbidden)).toEqual([]);
});
