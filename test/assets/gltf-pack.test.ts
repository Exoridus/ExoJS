// @vitest-environment node
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { GltfAssetType, NativeMeshoptDecoder } from '@codexo/exojs/gltf';
import { Matrix4 } from '@codexo/exojs/math';
import { MeshoptDecoder } from 'meshoptimizer';

import { AssetPack } from '#assets/exopack/AssetPack';
import { Loader } from '#assets/Loader';

import { encodeAssetPack } from '../../packages/exojs-build/src/assetPack';
import { AssetPipeline } from '../../packages/exojs-build/src/AssetPipeline';

test.each([
  ['scene/object.gltf', ''],
  ['scene/object.gltf', '/assets/'],
  ['/assets/scene/object.gltf', '/assets/'],
])('escaped buffer URIs in %s with base "%s" resolve to mounted logical keys without loose requests', async (source, basePath) => {
  const fixture = (name: string) => readFileSync(new URL(`../../examples/assets/models/${name}`, import.meta.url));
  const document = fixture('Triangle.gltf').toString().replace('Triangle.bin', '../data/W%C3%BCrfel%201.bin');
  const bytes = await encodeAssetPack([
    { key: 'scene/object.gltf', type: 'spatial-gltf', bytes: new TextEncoder().encode(document) },
    { key: 'data/Würfel 1.bin', type: 'binary', bytes: fixture('Triangle.bin') },
  ]);
  const pack = new AssetPack(bytes);
  const loader = new Loader({ basePath });
  const request = vi.fn();
  vi.stubGlobal('fetch', request);

  try {
    await loader.mount(pack);
    const model = await loader.load({ type: GltfAssetType, source });
    expect(model.getMesh(0).primitives[0]!.geometry.vertexCount).toBe(3);
    expect(request).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
    loader.destroy();
    await pack.close();
  }
});

test.each([
  ['WASM', MeshoptDecoder],
  ['native', new NativeMeshoptDecoder()],
] as const)('mounted meshopt GLB retains instances, variants and lights (%s)', async (_label, decoder) => {
  const count = 32;
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const translations = new Float32Array(count * 3);

  for (let i = 0; i < count; i++) {
    translations[i * 3] = i * 2;
  }

  const bytes = Buffer.concat([Buffer.from(positions.buffer), Buffer.from(translations.buffer)]);
  const extensions = [
    'EXT_mesh_gpu_instancing',
    'KHR_lights_punctual',
    'KHR_materials_variants',
    'KHR_materials_transmission',
    'KHR_materials_volume',
    'KHR_materials_ior',
  ];
  const scene = {
    asset: { version: '2.0' },
    extensionsUsed: extensions,
    extensionsRequired: extensions,
    extensions: {
      KHR_lights_punctual: { lights: [{ type: 'point', intensity: 7, range: 8 }] },
      KHR_materials_variants: { variants: [{ name: 'Copper' }] },
    },
    buffers: [{ name: 'Display', uri: 'display.bin', byteLength: bytes.length }],
    bufferViews: [
      { buffer: 0, byteLength: positions.byteLength, target: 34962 },
      { buffer: 0, byteOffset: positions.byteLength, byteLength: translations.byteLength },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] },
      { bufferView: 1, componentType: 5126, count, type: 'VEC3' },
    ],
    materials: [
      { name: 'Base' },
      {
        name: 'Copper',
        extensions: {
          KHR_materials_transmission: { transmissionFactor: 0.8 },
          KHR_materials_volume: { thicknessFactor: 0.75, attenuationDistance: 0.5, attenuationColor: [0.3, 0.5, 0.7] },
          KHR_materials_ior: { ior: 1.55 },
        },
        pbrMetallicRoughness: { metallicFactor: 0, baseColorFactor: [1, 0.4, 0.2, 1] },
      },
    ],
    meshes: [
      {
        primitives: [
          {
            attributes: { POSITION: 0 },
            material: 0,
            extensions: { KHR_materials_variants: { mappings: [{ material: 1, variants: [0] }] } },
          },
        ],
      },
    ],
    nodes: [
      { mesh: 0, extensions: { EXT_mesh_gpu_instancing: { attributes: { TRANSLATION: 1 } } } },
      { extensions: { KHR_lights_punctual: { light: 0 } } },
    ],
    scenes: [{ nodes: [0, 1] }],
    scene: 0,
  };

  const projectRoot = mkdtempSync(join(tmpdir(), 'gltf-pack-'));
  const pipeline = new AssetPipeline(
    { assets: { types: false, rules: [{ include: '*.gltf', processor: 'gltf', options: { meshopt: true } }] } },
    { projectRoot },
  );
  const loader = new Loader();
  let pack: AssetPack | undefined;

  try {
    mkdirSync(join(projectRoot, 'assets'));
    writeFileSync(join(projectRoot, 'assets/display.bin'), bytes);
    writeFileSync(join(projectRoot, 'assets/display.gltf'), JSON.stringify(scene));
    const { packs } = await pipeline.pack();
    pack = new AssetPack(readFileSync(packs[0]!.path));
    await loader.mount(pack);
    const source = 'display.gltf';
    expect(pack.entry(source)).toMatchObject({ format: 'glb', type: 'spatial-gltf' });
    const glb = Buffer.from(await pack.read(source));
    const json: unknown = JSON.parse(glb.toString('utf8', 20, 20 + glb.readUInt32LE(12)));
    expect(json).toMatchObject({
      buffers: [{ name: 'Display' }, { extensions: { EXT_meshopt_compression: { fallback: true } } }],
      bufferViews: [{}, { extensions: { EXT_meshopt_compression: { count } } }],
    });
    const model = await loader.load({ type: new GltfAssetType(decoder), source });
    expect(model.variants).toEqual(['Copper']);
    expect(model.lights).toMatchObject([{ type: 'point', intensity: 7, range: 8 }]);
    const instance = model.instantiate();
    expect(instance.lights[0]!.node).toBe(instance.nodes[1]);
    expect(instance.instancedMeshes).toHaveLength(1);
    const batch = instance.instancedMeshes[0]!;
    expect(batch.count).toBe(count);
    expect(batch.getInstanceWorldMatrix(count - 1, new Matrix4()).elements[12]).toBe(62);
    expect(batch.material).toBe(model.getMaterial('Base'));
    expect(batch.material.needsSceneColor).toBe(false);
    instance.selectVariant('Copper');
    expect(batch.material.needsSceneColor).toBe(true);
    expect(batch.material).toMatchObject({
      transmissionFactor: 0.8,
      thicknessFactor: 0.75,
      attenuationDistance: 0.5,
      attenuationColor: [0.3, 0.5, 0.7],
      ior: 1.55,
    });
    expect(batch.material).toBe(model.getMaterial('Copper'));
    instance.resetVariant();
    expect(batch.material.needsSceneColor).toBe(false);
    expect(batch.material).toBe(model.getMaterial('Base'));
    instance.destroy();
  } finally {
    loader.destroy();
    await pack?.close();
    await pipeline.close();
    rmSync(projectRoot, { recursive: true, force: true });
  }
});
