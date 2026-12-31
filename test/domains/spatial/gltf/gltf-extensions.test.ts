import { describe, expect, test } from 'vitest';

import { GltfAssetType } from '#importers/gltf/GltfAssetType';

import { createGltfLoader, fixtureSource, glbBytes, type JsonRecord, triangleSource } from './gltfTestData';

const pointer = 'KHR_animation_pointer';
const property = '/materials/0/pbrMetallicRoughness/roughnessFactor';

const animated = () => {
  const source = fixtureSource('SimpleMorph');
  const json = source.json as JsonRecord;
  const target: JsonRecord = { path: 'pointer', extensions: { [pointer]: { pointer: property } } };
  const animation = {
    samplers: [
      { input: 4, output: 5 },
      { input: 4, output: 6 },
    ],
    channels: [
      { sampler: 1, target },
      { sampler: 0, target: { node: 0, path: 'weights' } },
    ],
  };
  json.extensionsUsed = [pointer];
  json.materials = [{ pbrMetallicRoughness: { roughnessFactor: 0.5 } }];
  json.animations = [animation];
  const values = new Float32Array([0, 0.25, 0.5, 0.75, 1]);
  (json.buffers as JsonRecord[]).push({ byteLength: values.byteLength });
  (json.bufferViews as JsonRecord[]).push({ buffer: 2, byteLength: values.byteLength });
  (json.accessors as JsonRecord[]).push({ bufferView: 4, componentType: 5126, count: 5, type: 'SCALAR' });

  return { source: { json, buffers: [...source.buffers!, values.buffer] }, target, animation };
};

const fallbackScene = () => {
  const { json, buffers } = triangleSource();
  // Sequential, unquantized POSITION and indices from triangleSource, encoded with draco3d 1.5.9.
  const compressed = Buffer.from('RFJBQ08CAgEAAAABAwEAAQIBAQAJAwAAAAAAAAAAAAAAAAAAAAAAgD8AAAAAAAAAAAAAAAAAAIA/AAAAAA==', 'base64');
  const bytes = new Uint8Array(108 + compressed.length);
  bytes.set(new Uint8Array(buffers[0]!));
  bytes.set(compressed, 108);
  json.buffers = [{ byteLength: bytes.length }];
  (json.bufferViews as JsonRecord[]).push({ buffer: 0, byteOffset: 108, byteLength: compressed.length });
  json.extensionsUsed = ['KHR_lights_punctual', 'EXT_mesh_gpu_instancing', 'KHR_draco_mesh_compression', 'KHR_materials_variants'];
  json.extensions = {
    KHR_lights_punctual: { lights: [{ type: 'point' }] },
    KHR_materials_variants: { variants: [{ name: 'Red' }] },
  };
  json.nodes = [
    { mesh: 0, extensions: { EXT_mesh_gpu_instancing: { attributes: { TRANSLATION: 0 } } } },
    { name: 'Light', extensions: { KHR_lights_punctual: { light: 0 } } },
  ];
  json.scenes = [{ nodes: [0, 1] }];
  json.materials = [{ name: 'Default' }, { pbrMetallicRoughness: { baseColorFactor: [1, 0, 0, 1] } }];
  const primitive = (json.meshes as Array<{ primitives: JsonRecord[] }>)[0]!.primitives[0]!;
  primitive.material = 0;
  primitive.extensions = {
    KHR_draco_mesh_compression: { bufferView: 4, attributes: { POSITION: 0 } },
    KHR_materials_variants: { mappings: [{ material: 1, variants: [0] }] },
  };

  return { json, bytes };
};

describe('glTF extension loss diagnostics', () => {
  test('keeps core morph playback alongside a skipped pointer and identifies its property', async () => {
    const loader = createGltfLoader();

    try {
      const { source } = animated();
      const model = await loader.load({ type: GltfAssetType, source });
      expect(model.diagnostics).toContainEqual({
        code: 'ignored-channel',
        path: 'animations[0].channels[0].target.extensions.KHR_animation_pointer.pointer',
        message: expect.stringContaining(property),
      });
      const instance = model.instantiate();
      instance.playAnimation(0);
      instance.animator!.seek(1).evaluate();
      expect(Array.from(instance.morphWeights.get(0)!.values)).toEqual([0, 1]);
      instance.destroy();
    } finally {
      loader.destroy();
    }
  });

  test('retains the index and timing of a pointer-only clip without claiming a native track', async () => {
    const loader = createGltfLoader();

    try {
      const { source, animation } = animated();
      animation.channels.pop();
      const model = await loader.load({ type: GltfAssetType, source });
      expect(model.animations[0]).toMatchObject({ paths: [], duration: 4 });
      expect(model.diagnostics.some(item => item.code === 'ignored-channel')).toBe(true);
    } finally {
      loader.destroy();
    }
  });

  test.each(['required', 'undeclared', 'node', 'missing', 'escape', 'sampler'])('rejects %s pointer misuse', async kind => {
    const loader = createGltfLoader();

    try {
      const { source, target, animation } = animated();

      if (kind === 'required') {
        source.json.extensionsRequired = [pointer];
      }

      if (kind === 'undeclared') {
        delete source.json.extensionsUsed;
      }

      if (kind === 'node') {
        target.node = 0;
      }

      if (kind === 'missing') {
        delete target.extensions;
      }

      if (kind === 'escape') {
        target.extensions = { [pointer]: { pointer: '/bad~3' } };
      }

      if (kind === 'sampler') {
        animation.channels[0]!.sampler = 99;
      }

      await expect(loader.load({ type: GltfAssetType, source })).rejects.toThrow(
        kind === 'required' ? 'required extension' : 'channels[0]',
      );
    } finally {
      loader.destroy();
    }
  });

  test.each([['KHR_draco_mesh_compression', 'Export uncompressed']])(
    'distinguishes optional loss and required rejection for %s',
    async (extension, advice) => {
      const loader = createGltfLoader();
      const { json, bytes } = fallbackScene();

      try {
        const model = await loader.load({ type: GltfAssetType, source: glbBytes(json, bytes.buffer) });
        expect(model.diagnostics.find(item => item.message.includes(extension))?.message).toContain(advice);
        const instance = model.instantiate();
        expect(instance.meshes).toHaveLength(0);
        expect(instance.instancedMeshes).toHaveLength(1);
        expect(instance.getInstancedMesh(0).count).toBe(3);
        expect(instance.lights).toHaveLength(1);
        expect(instance.getInstancedMesh(0).material).toBe(model.materials[0]);
        expect(Array.from(instance.getInstancedMesh(0).geometry.indices!)).toEqual([0, 1, 2]);
        instance.destroy();
        const required = glbBytes({ ...json, extensionsRequired: [extension] }, bytes.buffer);
        await expect(loader.load({ type: GltfAssetType, source: required })).rejects.toThrow(`required extension ${extension}`);
      } finally {
        loader.destroy();
      }
    },
  );

  test.each([
    ['KHR_draco_mesh_compression', 'meshes[0].primitives[0].extensions'],
    ['KHR_materials_variants', 'extensions'],
  ])('does not silently ignore undeclared %s payloads', async (extension, path) => {
    const { json, bytes } = fallbackScene();
    json.extensionsUsed = (json.extensionsUsed as string[]).filter(value => value !== extension);
    const loader = createGltfLoader();

    try {
      await expect(loader.load({ type: GltfAssetType, source: glbBytes(json, bytes.buffer) })).rejects.toThrow(`${path}.${extension}`);
    } finally {
      loader.destroy();
    }
  });

  test('names the affected material in a GLB and rejects undeclared material data', async () => {
    const loader = createGltfLoader();
    const { json, buffers } = triangleSource();
    const extension = 'KHR_materials_sheen';
    json.extensionsUsed = [extension];
    json.materials = [{ name: 'Cloth', extensions: { [extension]: { sheenColorFactor: [1, 0, 0] } } }];

    try {
      const model = await loader.load({ type: GltfAssetType, source: glbBytes(json, buffers[0]) });
      expect(model.diagnostics[0]).toMatchObject({
        code: 'optional-extension',
        path: 'materials[0].extensions.KHR_materials_sheen',
        message: expect.stringContaining('Cloth'),
      });
      delete json.extensionsUsed;
      await expect(loader.load({ type: GltfAssetType, source: glbBytes(json, buffers[0]) })).rejects.toThrow('extensionsUsed');
    } finally {
      loader.destroy();
    }
  });
});
