// @vitest-environment node
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { buildSync } from 'esbuild';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { runNodeCheck, typecheckConsumer } from '../../scripts/release/external-consumers';
import { type InstalledConsumer, installHybridConsumer, runsAgainstBuild } from '../support/hybrid-runtime-package';

const declarations = `
import { Loader } from '@codexo/exojs/assets';
import { Node3D } from '@codexo/exojs/rendering/3d';
import { FbxAssetType, type FbxModel, type FbxInstance, FbxError, FBX_LIMITS } from '@codexo/exojs/fbx';
import {
  fbxFormat,
  fbxImport,
  parseFbxDocument,
  parseFbxStructure,
  convertFbxDocument,
  createFbxAssetProcessor,
} from '@codexo/exojs/fbx/formats';

const loader = new Loader();
const model: FbxModel = await loader.load({ type: FbxAssetType, source: 'character.fbx' });
const instance: FbxInstance = model.instantiate({ loop: true });
new Node3D().addChild(instance);
instance.playAnimation('Idle');
instance.attach('Hand', new Node3D());

declare const typed: FbxModel<{ nodes: 'Hips' | 'Hand'; meshes: 'Body'; materials: 'Armor'; animations: 'Idle' | 'Walk' }>;
typed.instantiate().playAnimation('Walk');
typed.instantiate().getNode('Hips');
typed.getMaterial('Armor');
// @ts-expect-error Unknown animation name must not widen to string.
typed.instantiate().playAnimation('Missing');
// @ts-expect-error Unknown node name must not widen to string.
typed.instantiate().getNode('Missing');

void [
  FbxError,
  FBX_LIMITS,
  fbxFormat,
  fbxImport,
  parseFbxDocument,
  parseFbxStructure,
  convertFbxDocument,
  createFbxAssetProcessor,
];
`;

describe.runIf(
  runsAgainstBuild([
    'dist/esm/importers/fbx/index.js',
    'dist/esm/importers/fbx/formats.js',
    'dist/esm/rendering/3d/index.js',
    'dist/esm/animation/index.js',
  ]),
)('installed native FBX importer and cooking foundation', () => {
  let consumer: InstalledConsumer;

  beforeAll(() => {
    consumer = installHybridConsumer();
  }, 180_000);

  afterAll(() => consumer?.dispose());

  test.each(['bundler', 'nodenext'] as const)(
    'preserves FBX schema narrowing and cooking APIs under %s resolution',
    resolution => {
      const check = typecheckConsumer(consumer.dir, 'fbx declarations', `fbx-${resolution}`, declarations, resolution);
      expect(check.detail ?? 'ok').toBe('ok');
      expect(check.ok).toBe(true);
    },
    120_000,
  );

  test('loads raw and cooked Blender 7.4 FBX through installed ESM with shared ownership', () => {
    const fixture = readFileSync(resolve(process.cwd(), 'test/domains/spatial/fbx/fixtures/blender_279_sausage_7400_binary.fbx'));
    const fixturePath = join(consumer.dir, 'sausage.fbx');
    writeFileSync(fixturePath, fixture);

    const runtime = `
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Loader } from '@codexo/exojs/assets';
import { Node3D } from '@codexo/exojs/rendering/3d';
import { FbxAssetType, FbxModel } from '@codexo/exojs/fbx';
import { createFbxAssetProcessor, fbxImport } from '@codexo/exojs/fbx/formats';

assert.equal(fbxImport.id, 'spatial-fbx');
const processor = createFbxAssetProcessor();
assert.equal(processor.id, 'fbx');

const raw = readFileSync(${JSON.stringify(fixturePath)});
const cooked = await processor.process({
  key: 'models/sausage.fbx',
  options: {},
  read: async () => new Uint8Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength)),
});
assert.equal(cooked.format, 'spatial-model');
assert.equal(cooked.analysis.cooked.triangles, 576);

const loader = new Loader();
const scope = loader.createScope();
const model = await scope.load({ type: FbxAssetType, source: cooked.bytes.slice().buffer });
assert(model instanceof FbxModel);
assert.equal(model.animations.length, 3);
const a = model.instantiate();
const b = model.instantiate();
scope.destroy();
assert(a instanceof Node3D);
assert.equal(a.meshes[0].geometry, b.meshes[0].geometry);
a.playAnimation('Skeleton|Wiggle');
a.animator.seek(0.25);
a.animator.evaluate();
a.skeletons[0].update();
const geom = b.meshes[0].geometry;
a.destroy();
assert.equal(geom.destroyed, false);
b.destroy();
assert.equal(geom.destroyed, true);
assert.equal(loader.inspect().length, 0);
loader.destroy();
console.log('installed-fbx-content: passed');`;

    const check = runNodeCheck(consumer.dir, 'fbx runtime', 'fbx-runtime.mjs', runtime, 'installed-fbx-content: passed');
    expect(check.detail ?? 'ok').toBe('ok');
    expect(check.ok).toBe(true);
  });

  test.each([
    [
      'core',
      "import { Application } from '@codexo/exojs'; import { Sprite } from '@codexo/exojs/rendering'; globalThis.api = { Application, Sprite };",
      /\/importers\/fbx\//,
    ],
    [
      'spatial',
      "import { SpatialView, Mesh3D, Material3D } from '@codexo/exojs/rendering/3d'; globalThis.api = { SpatialView, Mesh3D, Material3D };",
      /\/importers\/fbx\//,
    ],
    ['gltf', "import { GltfAssetType } from '@codexo/exojs/gltf'; globalThis.api = { GltfAssetType };", /\/importers\/fbx\//],
  ])('keeps FBX importer out of installed %s consumer bundle', (name, source, forbidden) => {
    const entry = join(consumer.dir, `optional-fbx-${name}.mjs`);
    writeFileSync(entry, source);
    const built = buildSync({
      absWorkingDir: consumer.dir,
      entryPoints: [entry],
      outfile: join(consumer.dir, 'optional.js'),
      bundle: true,
      minify: true,
      format: 'esm',
      platform: 'browser',
      write: false,
      metafile: true,
    });
    const emitted = Object.values(built.metafile.outputs)
      .flatMap(output => Object.entries(output.inputs))
      .filter(([, value]) => value.bytesInOutput > 0)
      .map(([path]) => path.replaceAll('\\', '/'));
    expect(emitted.filter(path => forbidden.test(path))).toEqual([]);
  });
});
