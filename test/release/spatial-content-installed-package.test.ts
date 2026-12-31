// @vitest-environment node
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { buildSync } from 'esbuild';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { runNodeCheck, typecheckConsumer } from '../../scripts/release/external-consumers';
import { type InstalledConsumer, installHybridConsumer, runsAgainstBuild } from '../support/hybrid-runtime-package';

const declarations = `
import { Loader, type AssetFactoryContext, type Ktx2Descriptor, parseKtx2Descriptor } from '@codexo/exojs/assets'; import { type AnimationController } from '@codexo/exojs/animation';
import { Node3D, createQuad3D } from '@codexo/exojs/rendering/3d';
import { GltfAccessor, GltfAssetType, readGltfBufferViews, type GltfModel, type GltfInstance, type GltfMeshoptDecoder } from '@codexo/exojs/gltf';
import { gltfImport, gltfFormat } from '@codexo/exojs/gltf/formats';
import { PbrMaterial3D, PbrEnvironment } from '@codexo/exojs/rendering/3d';
import { DeformedMesh3D, MorphTargets3D, MorphWeights3D, SkinWeights3D } from '@codexo/exojs/rendering/3d';
import { SkeletonDefinition3D, SkeletonPose3D } from '@codexo/exojs/skeleton/3d';
import { SpatialAnimationClip } from '@codexo/exojs/animation';
const loader = new Loader();
const model: GltfModel = await loader.load({ type: GltfAssetType, source: 'character.glb' });
const character: GltfInstance = model.instantiate({ loop: true });
declare const decoder: GltfMeshoptDecoder;
declare const context: AssetFactoryContext;
const configured: GltfAssetType = new GltfAssetType(decoder);
const descriptor: Ktx2Descriptor = parseKtx2Descriptor(new ArrayBuffer(0), 'test.ktx2');
const release: () => void = context.retain(model);
const accessor = new GltfAccessor({ componentType: 5126, count: 1, type: 'VEC3' }, readGltfBufferViews([], []));
const component: number = accessor.get(0, 0);
const controller: AnimationController | undefined = character.animator;
new Node3D().addChild(character);
character.playAnimation('Idle');
character.playAnimation('Walk', { fade: 0.2 });
character.setMorphWeight('Face', 'Smile', 0.5);
character.attach('RightHand', new Node3D());
const pbr = new PbrMaterial3D({ metallicFactor: 0.2, roughnessFactor: 0.8 });
const local: PbrMaterial3D = pbr.clone({ roughnessFactor: 0.25, environment: null });
// @ts-expect-error Material overrides retain the PBR alpha-mode contract.
pbr.clone({ alphaMode: 'ADDITIVE' });
const geometry = createQuad3D();
const targets = new MorphTargets3D(geometry.vertexCount, [{ position: new Float32Array(geometry.vertexCount * 3) }]);
const mesh = new DeformedMesh3D(geometry, pbr, { morph: { targets, weights: new MorphWeights3D(1) } });
declare const typed: GltfModel<{nodes:'Face'|'RightHand';meshes:'Body';materials:'Cloth';animations:'Idle'|'Walk';scenes:'Main';morphTargets:'Smile'}>;
typed.instantiate({scene:'Main'}).playAnimation('Walk');
typed.instantiate().setMorphWeight('Face', 'Smile', 0.5);
// @ts-expect-error Unknown imported animation name must not widen to string.
typed.instantiate().playAnimation('Missing');
// @ts-expect-error Unknown imported node name must not widen to string.
typed.instantiate().getNode('Missing');
void [controller, mesh, local, component, configured, descriptor, release, gltfImport, gltfFormat, PbrEnvironment, SkeletonDefinition3D, SkeletonPose3D, SkinWeights3D, SpatialAnimationClip];
`;

describe.runIf(
  runsAgainstBuild([
    'dist/esm/importers/gltf/index.js',
    'dist/esm/rendering/3d/index.js',
    'dist/esm/animation/index.js',
    'dist/esm/importers/gltf/formats.js',
  ]),
)('installed native spatial content', () => {
  let consumer: InstalledConsumer;
  beforeAll(() => {
    consumer = installHybridConsumer();
  }, 180_000);
  afterAll(() => consumer?.dispose());

  test.each(['bundler', 'nodenext'] as const)(
    'preserves imported schema names and all optional APIs with %s resolution',
    resolution => {
      const check = typecheckConsumer(consumer.dir, 'spatial content declarations', `content-${resolution}`, declarations, resolution);
      expect(check.detail ?? 'ok').toBe('ok');
      expect(check.ok).toBe(true);
    },
    120_000,
  );

  test('loads an independently authored Khronos asset through installed ESM and preserves shared ownership', () => {
    const fixture = new URL('../../examples/assets/models/', import.meta.url);
    const json = JSON.parse(readFileSync(new URL('Triangle.gltf', fixture), 'utf8')) as { buffers: Array<{ uri: string }> };
    const bytes = readFileSync(new URL(json.buffers[0]!.uri, fixture));
    const runtime = `
import assert from 'node:assert/strict';
import { Loader } from '@codexo/exojs/assets';
import { Node3D } from '@codexo/exojs/rendering/3d';
import { GltfAssetType, GltfModel } from '@codexo/exojs/gltf';
import { PbrMaterial3D } from '@codexo/exojs/rendering/3d';
import { DeformedMesh3D } from '@codexo/exojs/rendering/3d';
import { gltfImport } from '@codexo/exojs/gltf/formats';
assert.equal(gltfImport.id, 'spatial-gltf');
assert.equal(typeof DeformedMesh3D, 'function');
const loader = new Loader();
const scope = loader.createScope();
const model = await scope.load({type:GltfAssetType,source:{json:${JSON.stringify(json)},buffers:[Uint8Array.from(${JSON.stringify([...bytes])}).buffer]}});
assert(model instanceof GltfModel);
const a = model.instantiate(), b = model.instantiate();
scope.destroy();
assert(a instanceof Node3D);
assert(a.meshes[0].material instanceof PbrMaterial3D);
assert.equal(a.meshes[0].geometry, b.meshes[0].geometry);
assert.notEqual(a.nodes[0], b.nodes[0]);
const geometry = b.meshes[0].geometry;
const sharedMaterial = b.meshes[0].material;
const localMaterial = sharedMaterial.clone({roughnessFactor:0.25});
a.meshes[0].material = localMaterial;
assert.equal(b.meshes[0].material,sharedMaterial);
assert.equal(sharedMaterial.roughnessFactor,1);
assert.equal(localMaterial.roughnessFactor,0.25);
assert.notEqual(localMaterial.textureBindings.textures[8],sharedMaterial.textureBindings.textures[8]);
assert.equal(localMaterial.textureBindings.textures[0],sharedMaterial.textureBindings.textures[0]);
a.destroy(); assert.equal(geometry.destroyed,false);
assert.equal(localMaterial.destroyed,false);
localMaterial.destroy(); assert.equal(sharedMaterial.destroyed,false);
assert.equal(sharedMaterial.shader.destroyed,false);
b.destroy(); assert.equal(geometry.destroyed,true);
assert.equal(loader.inspect().length,0);
loader.destroy();
console.log('installed-spatial-content: passed');`;
    const check = runNodeCheck(
      consumer.dir,
      'spatial content runtime',
      'spatial-content.mjs',
      runtime,
      'installed-spatial-content: passed',
    );
    expect(check.detail ?? 'ok').toBe('ok');
    expect(check.ok).toBe(true);
  });

  test.each([
    [
      'core',
      "import { Application } from '@codexo/exojs'; import { Sprite } from '@codexo/exojs/rendering';globalThis.api={Application,Sprite};",
      /\/(?:rendering\/3d|importers\/gltf)\//,
    ],
    [
      'spatial',
      "import { SpatialView, Mesh3D, Material3D } from '@codexo/exojs/rendering/3d';globalThis.api={SpatialView,Mesh3D,Material3D};",
      /\/(?:gltf|pbr|deformation)\//,
    ],
    ['pbr', "import { PbrMaterial3D } from '@codexo/exojs/rendering/3d';globalThis.api={PbrMaterial3D};", /\/(?:gltf|deformation)\//],
  ])('keeps unused content capabilities out of the installed %s consumer', (name, source, forbidden) => {
    const entry = join(consumer.dir, `optional-${name}.mjs`);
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
