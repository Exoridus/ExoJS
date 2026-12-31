// @vitest-environment node
/** Optional lighting declarations, ownership and shader exclusion across the installed package boundary. */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { buildSync } from 'esbuild';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { LIGHTING_INSTALLED_RUNTIME, LIGHTING_INSTALLED_TYPES } from '../../scripts/qualification/lighting/consumer-fixtures';
import { runNodeCheck, typecheckConsumer } from '../../scripts/release/external-consumers';
import { type InstalledConsumer, installHybridConsumer, runsAgainstBuild } from '../support/hybrid-runtime-package';

describe.runIf(runsAgainstBuild(['dist/esm/rendering/3d/index.js', 'dist/esm/rendering/3d/index.d.ts']))(
  'installed optional spatial lighting',
  () => {
    let consumer: InstalledConsumer;

    beforeAll(() => {
      consumer = installHybridConsumer();
    }, 180_000);
    afterAll(() => consumer?.dispose());

    test.each(['bundler', 'nodenext'] as const)(
      'preserves the optional lighting API and borrowed view contract with %s resolution',
      resolution => {
        const check = typecheckConsumer(
          consumer.dir,
          'lighting declarations',
          `lighting-${resolution}`,
          LIGHTING_INSTALLED_TYPES,
          resolution,
        );
        expect(check.detail ?? 'ok').toBe('ok');
        expect(check.ok).toBe(true);
      },
      120_000,
    );

    test('executes lazy construction and borrowed ownership in installed ESM', () => {
      const check = runNodeCheck(
        consumer.dir,
        'spatial lighting runtime',
        'spatial-lighting-runtime.mjs',
        LIGHTING_INSTALLED_RUNTIME,
        'installed-spatial-lighting-runtime: passed',
      );
      expect(check.detail ?? 'ok').toBe('ok');
      expect(check.ok).toBe(true);
    });

    const lightingModules = (name: string, source: string): string[] => {
      const entry = join(consumer.dir, `${name}.mjs`);
      writeFileSync(entry, source);
      const result = buildSync({
        absWorkingDir: consumer.dir,
        entryPoints: [entry],
        outfile: join(consumer.dir, `${name}.bundle.js`),
        bundle: true,
        minify: true,
        format: 'esm',
        platform: 'browser',
        write: false,
        metafile: true,
      });

      return Object.values(result.metafile.outputs)
        .flatMap(output => Object.entries(output.inputs))
        .filter(([, value]) => value.bytesInOutput > 0)
        .map(([path]) => path.replaceAll('\\', '/'))
        .filter(path => path.includes('/dist/esm/rendering/3d/lighting/'));
    };

    test.each([
      ['core', "import * as engine from '@codexo/exojs';globalThis.engine=engine;"],
      ['spatial', "import { Node3D, SpatialView } from '@codexo/exojs/rendering/3d';globalThis.spatial={Node3D,SpatialView};"],
    ])('emits no optional capture or gathering shaders for the ordinary %s consumer', (name, source) => {
      expect(lightingModules(`without-lighting-${name}`, source)).toEqual([]);
    });

    test('selecting the capability includes its actual capture and gathering shaders', () => {
      const modules = lightingModules(
        'selected-spatial-lighting',
        "import { ScreenSpaceLighting } from '@codexo/exojs/rendering/3d';globalThis.light=new ScreenSpaceLighting();",
      );
      expect(modules.some(path => path.endsWith('/ScreenSpaceLighting.js'))).toBe(true);
      expect(modules.some(path => path.includes('/shaders/rayMarch.'))).toBe(true);
      expect(modules.some(path => path.includes('/shaders/captureSurface.'))).toBe(true);
    });
  },
);
