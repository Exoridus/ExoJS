// @vitest-environment node
/** Native spatial declarations and optionality must survive the packed package boundary. */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { buildSync } from 'esbuild';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { SPATIAL_INSTALLED_RUNTIME, SPATIAL_INSTALLED_TYPES } from '../../scripts/qualification/spatial/consumer-fixtures';
import { runNodeCheck, typecheckConsumer } from '../../scripts/release/external-consumers';
import { type InstalledConsumer, installHybridConsumer, runsAgainstBuild } from '../support/hybrid-runtime-package';

describe.runIf(runsAgainstBuild(['dist/esm/index.js', 'dist/esm/rendering/3d/index.js', 'dist/esm/rendering/3d/index.d.ts']))(
  'installed native spatial package',
  () => {
    let consumer: InstalledConsumer;

    beforeAll(() => {
      consumer = installHybridConsumer();
    }, 180_000);
    afterAll(() => consumer?.dispose());

    test.each(['bundler', 'nodenext'] as const)(
      'preserves dimensional component inference and spatial public APIs with %s resolution',
      resolution => {
        const check = typecheckConsumer(consumer.dir, 'spatial declarations', `spatial-${resolution}`, SPATIAL_INSTALLED_TYPES, resolution);
        expect(check.detail ?? 'ok').toBe('ok');
        expect(check.ok).toBe(true);
      },
      120_000,
    );

    test('executes hierarchy, geometry, dimensional guards and ownership in installed ESM', () => {
      const check = runNodeCheck(
        consumer.dir,
        'spatial runtime',
        'spatial-runtime.mjs',
        SPATIAL_INSTALLED_RUNTIME,
        'installed-spatial-runtime: passed',
      );
      expect(check.detail ?? 'ok').toBe('ok');
      expect(check.ok).toBe(true);
    });

    const emittedModules = (name: string, source: string): string[] => {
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
        .map(([path]) => path.replaceAll('\\', '/'));
    };

    test.each([
      ['sprite', "import { Sprite, Texture } from '@codexo/exojs/rendering';globalThis.engine={Sprite,Texture};"],
      [
        'application',
        "import { Application, Scene } from '@codexo/exojs'; import { Sprite, Graphics, View } from '@codexo/exojs/rendering';globalThis.engine={Application,Scene,Sprite,Graphics,View};",
      ],
      ['all-core', "import * as engine from '@codexo/exojs';globalThis.engine=engine;"],
    ])('emits no spatial code or shaders in the ordinary %s consumer', (name, source) => {
      const modules = emittedModules(`pure2d-${name}`, source);
      expect(modules.length).toBeGreaterThan(0);
      expect(modules.filter(path => path.includes('/dist/esm/rendering/3d/'))).toEqual([]);
    });

    test('keeps spatial rendering, assets and adapters out of a math-only consumer', () => {
      const modules = emittedModules(
        'spatial-math',
        "import { Vector3, Quaternion, Matrix4, Ray3, Plane3, Box3, Sphere3, Frustum } from '@codexo/exojs/math';globalThis.math={Vector3,Quaternion,Matrix4,Ray3,Plane3,Box3,Sphere3,Frustum};",
      );
      const spatial = modules.filter(path => path.includes('/dist/esm/'));
      expect(spatial.length).toBeGreaterThan(0);
      expect(spatial.every(path => path.includes('/math/'))).toBe(true);
      expect(modules.filter(path => /\/dist\/esm\/(?:physics|vfx)\//.test(path))).toEqual([]);
    });

    test('keeps detail selection opt-in and independent of the renderer', () => {
      const modules = emittedModules('spatial-lod', "import { GeometryLod } from '@codexo/exojs/rendering/3d';globalThis.lod=GeometryLod;");
      expect(modules.some(path => path.endsWith('/rendering/3d/GeometryLod.js'))).toBe(true);
      expect(modules.filter(path => path.includes('/rendering/3d/rendering/'))).toEqual([]);
    });

    test('includes GPU visibility only when its optional provider is imported', () => {
      const base =
        "import { Node3D, SpatialView, InstancedMesh3D } from '@codexo/exojs/rendering/3d';globalThis.spatial={Node3D,SpatialView,InstancedMesh3D};";
      const optional = /WebGpuSpatialVisibility|gpuSpatialVisibility|spatialVisibility\.wgsl/;
      expect(emittedModules('spatial-native', base).filter(path => optional.test(path))).toEqual([]);
      const extended = emittedModules(
        'spatial-gpu',
        `${base}import { gpuSpatialVisibility } from '@codexo/exojs/rendering/3d';globalThis.gpu=gpuSpatialVisibility;`,
      );
      expect(extended.some(path => path.includes('WebGpuSpatialVisibility'))).toBe(true);
    });

    test('keeps adaptive binning in rendering and out of environment-only consumers', () => {
      const base =
        "import { Node3D, SpatialView } from '@codexo/exojs/rendering/3d'; import { SpatialEnvironment } from '@codexo/exojs/lighting/3d';globalThis.spatial={Node3D,SpatialView,SpatialEnvironment};";
      const clustered = /ClusteredSpatialLightAssignment|clustered-lights/;
      const environment = "import { SpatialEnvironment } from '@codexo/exojs/lighting/3d';globalThis.env=new SpatialEnvironment();";
      expect(emittedModules('spatial-environment', environment).filter(path => clustered.test(path))).toEqual([]);
      const bins = (modules: string[]): string[] => modules.filter(path => path.includes('ClusteredSpatialLightAssignment'));
      const native = bins(emittedModules('spatial-lights', base));
      expect(native).toHaveLength(1);
      const extended = emittedModules(
        'spatial-clustered',
        `${base}import { enableClusteredLights } from '@codexo/exojs/rendering/3d';globalThis.lights=enableClusteredLights;`,
      );
      expect(bins(extended)).toEqual(native);
    });
  },
);
