// @vitest-environment node
import { relative, resolve } from 'node:path';

import ts from 'typescript';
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

test('the site TypeScript graph does not reach browser acquisition drivers through type imports', () => {
  const root = resolve(import.meta.dirname, '../..');
  const site = resolve(root, 'site');
  const config = ts.readConfigFile(resolve(site, 'tsconfig.json'), ts.sys.readFile);

  expect(config.error).toBeUndefined();

  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, site);
  expect(parsed.errors).toEqual([]);
  const program = ts.createProgram([resolve(site, 'src/lib/bench-unified.ts')], { ...parsed.options, noEmit: true });
  const files = program.getSourceFiles().map(file => relative(root, file.fileName).replaceAll('\\', '/'));

  // Bundlers erase import type before traversing it. TypeScript still checks
  // the imported module, so driver re-exports would require browser globals
  // that deliberately do not belong to the website's compilation context.
  expect(files).toContain('packages/exojs-bench/src/shared/loadEvidence.ts');
  // The shared physics page contract contains only data types and is valid in
  // both contexts; executable drivers, adapters and harness pages are not.
  expect(
    files.filter(
      path =>
        /^packages\/exojs-bench\/src\/(?:physics|rendering)\/(?:driver\.ts|adapters\/|page\/)/.test(path) &&
        path !== 'packages/exojs-bench/src/physics/page/contract.ts',
    ),
  ).toEqual([]);
});
