import { describe, expect, test } from 'vitest';

import { GltfAssetType } from '#gltf/GltfAssetType';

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

  test.each([
    ['KHR_lights_punctual', 'Lights are not instantiated'],
    ['EXT_mesh_gpu_instancing', 'Expand instances'],
    ['KHR_draco_mesh_compression', 'Export uncompressed'],
    ['KHR_materials_variants', 'default'],
  ])('distinguishes optional loss and required rejection for %s', async (extension, advice) => {
    const loader = createGltfLoader();
    const source = triangleSource();
    source.json.extensionsUsed = [extension];

    try {
      const model = await loader.load({ type: GltfAssetType, source });
      expect(model.diagnostics[0]?.message).toContain(advice);
      const required = { ...source, json: { ...source.json, extensionsRequired: [extension] } };
      await expect(loader.load({ type: GltfAssetType, source: required })).rejects.toThrow(`required extension ${extension}`);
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
