import { createHash } from 'node:crypto';

import { afterEach, describe, expect, test, vi } from 'vitest';

import { GltfAssetType } from '#importers/gltf/GltfAssetType';
import { DeformedMesh3D } from '#rendering/3d/deformation/DeformedMesh3D';
import { Node3D } from '#rendering/3d/Node3D';

import { createGltfLoader, fixtureBytes, fixtureSource } from './gltfTestData';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('unmodified Khronos glTF-Sample-Assets', () => {
  test('explicit instance looping uses the native state policy without modifying shared clips', async () => {
    const loader = createGltfLoader();

    try {
      const model = await loader.load({ type: GltfAssetType, source: fixtureSource('SimpleSkin') });
      const looped = model.instantiate({ loop: true });
      const reference = model.instantiate();
      looped.playAnimation(0);
      reference.playAnimation(0);
      looped.animator!.seek(model.animations[0]!.duration + 0.5).evaluate();
      reference.animator!.seek(0.5).evaluate();

      for (const component of ['x', 'y', 'z', 'w'] as const) {
        expect(looped.nodes[2]!.rotation[component]).toBeCloseTo(reference.nodes[2]!.rotation[component], 8);
      }

      expect(model.animations[0]!.loop).toBe(false);
      looped.destroy();
      reference.destroy();
    } finally {
      loader.destroy();
    }
  });

  test('fixture payloads match independently published git blobs', () => {
    const manifest = JSON.parse(new TextDecoder().decode(fixtureBytes('manifest.json'))) as {
      assets: Array<{ name: string; files: Array<{ path: string; gitBlob: string }> }>;
    };

    for (const asset of manifest.assets) {
      for (const file of asset.files) {
        const bytes = new Uint8Array(fixtureBytes(`${asset.name}/${file.path}`));
        const hash = createHash('sha1').update(`blob ${bytes.byteLength}\0`).update(bytes).digest('hex');
        expect(hash, `${asset.name}/${file.path}`).toBe(file.gitBlob);
      }
    }
  });

  test.each([
    ['Triangle', 3, 0, 0],
    ['SimpleSkin', 24, 1, 1],
    ['SimpleMorph', 3, 0, 1],
    ['SimpleSparseAccessor', 36, 0, 0],
    ['BoxInterleaved', 36, 0, 0],
    ['AnimatedMorphCube', 36, 0, 1],
  ])('loads %s through the native Loader and creates independent native instances', async (name, indices, skins, animations) => {
    const loader = createGltfLoader();

    try {
      const model = await loader.load({ type: GltfAssetType, source: fixtureSource(name as string) });
      expect(model.meshes[0]!.primitives[0]!.geometry.indexCount).toBe(indices);
      expect(model.skins).toHaveLength(skins as number);
      expect(model.animations).toHaveLength(animations as number);
      const first = model.instantiate();
      const second = model.instantiate();
      expect(first).toBeInstanceOf(Node3D);
      expect(first.nodes[0]).not.toBe(second.nodes[0]);
      expect(first.meshes[0]!.geometry).toBe(second.meshes[0]!.geometry);
      expect(first.meshes[0]!.material).toBe(second.meshes[0]!.material);
      expect(first.animator === undefined).toBe(animations === 0);
      first.nodes[0]!.position.x = 9;
      expect(second.nodes[0]!.position.x).not.toBe(9);
      first.destroy();
      expect(first.destroyed).toBe(true);
      expect(second.destroyed).toBe(false);
      expect(model.meshes[0]!.primitives[0]!.geometry.destroyed).toBe(false);
      second.destroy();
    } finally {
      loader.destroy();
    }
  });

  test('retains interleaved source layouts and unsigned indices while repacking native attributes', async () => {
    const loader = createGltfLoader();

    try {
      const model = await loader.load({ type: GltfAssetType, source: fixtureSource('BoxInterleaved') });
      const primitive = model.meshes[0]!.primitives[0]!;
      expect(primitive.source.attributes.POSITION!.layout.byteStride).toBe(24);
      expect(primitive.source.attributes.NORMAL!.layout.byteStride).toBe(24);
      expect(primitive.source.attributes.POSITION!.layout.bufferView).toBe(primitive.source.attributes.NORMAL!.layout.bufferView);
      expect(primitive.geometry.vertexCount).toBe(24);
      expect(primitive.geometry.stride).toBe(72);
      expect(primitive.geometry.indices).toBeInstanceOf(Uint16Array);
      expect(primitive.source.indices!.layout.componentType).toBe(5123);
      expect(primitive.geometry.attributes).toEqual([
        { location: 5, components: 4, offset: 48 },
        { location: 6, components: 2, offset: 64 },
      ]);
      expect(primitive.geometry.vertices[15]).toBe(0);
      expect(Object.keys(primitive.source.attributes.POSITION!)).toEqual(['count', 'components', 'type', 'layout', 'min', 'max']);
      expect(Object.isFrozen(primitive.source.attributes.POSITION)).toBe(true);
      expect('getRaw' in primitive.source.attributes.POSITION!).toBe(false);
      expect(model.accessors).not.toContainEqual(expect.objectContaining({ _view: expect.anything() }));
    } finally {
      loader.destroy();
    }
  });

  test('Khronos skin animation changes one pose and preserves shared skin resources and joint attachments', async () => {
    const loader = createGltfLoader();

    try {
      const model = await loader.load({ type: GltfAssetType, source: fixtureSource('SimpleSkin') });
      const first = model.instantiate();
      const second = model.instantiate();
      expect(first.meshes[0]).toBeInstanceOf(DeformedMesh3D);
      expect(first.skeletons[0]).not.toBe(second.skeletons[0]);
      expect(first.skeletons[0]!.definition).toBe(second.skeletons[0]!.definition);
      const attachment = new Node3D('attachment').setPosition(0, 1, 0);
      first.skeletons[0]!.attach(1, attachment);
      first.playAnimation(0);
      first.animator!.seek(1).evaluate();
      first.skeletons[0]!.update();
      expect(first.nodes[2]!.rotation.z).toBeGreaterThan(0.1);
      expect(second.nodes[2]!.rotation.z).toBe(0);
      expect(attachment.parent).toBe(first.nodes[2]);
      expect(attachment.getWorldMatrix().elements[12]).not.toBe(0);
      first.destroy();
      expect(attachment.destroyed).toBe(true);
      expect(model.skins[0]!.destroyed).toBe(false);
      second.destroy();
    } finally {
      loader.destroy();
    }
  });

  test('morph clips drive independent weights through the existing animation controller', async () => {
    const loader = createGltfLoader();

    try {
      const model = await loader.load({ type: GltfAssetType, source: fixtureSource('SimpleMorph') });
      const first = model.instantiate();
      const second = model.instantiate();
      expect(Array.from(first.morphWeights.get(0)!.values)).toEqual([0.5, 0.5]);
      first.playAnimation(0);
      first.animator!.seek(1).evaluate();
      expect(Array.from(first.morphWeights.get(0)!.values)).toEqual([0, 1]);
      expect(Array.from(second.morphWeights.get(0)!.values)).toEqual([0.5, 0.5]);
      first.destroy();
      second.destroy();
    } finally {
      loader.destroy();
    }
  });

  test('resolves external buffers relative to the document exactly once and releases resources after the final scope', async () => {
    const requests: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (request: string | URL | Request) => {
        const url = typeof request === 'string' ? request : request instanceof URL ? request.href : request.url;
        requests.push(url);
        const filename = new URL(url).pathname.split('/').at(-1)!;

        return new Response(fixtureBytes(`Triangle/${filename}`));
      }),
    );
    const loader = createGltfLoader();
    const first = loader.createScope();
    const second = loader.createScope();

    try {
      const descriptor = { type: GltfAssetType, source: 'models/Triangle.gltf' };
      const a = await first.load(descriptor);
      const b = await second.load(descriptor);
      expect(a).toBe(b);
      expect(requests).toEqual(['https://assets.test/game/models/Triangle.gltf', 'https://assets.test/game/models/Triangle.bin']);
      const instance = a.instantiate();
      instance.destroy();
      first.destroy();
      expect(a.destroyed).toBe(false);
      expect(a.defaultMaterial.destroyed).toBe(false);
      second.destroy();
      expect(a.destroyed).toBe(true);
      expect(a.meshes[0]!.primitives[0]!.geometry.destroyed).toBe(true);
      expect(a.defaultMaterial.destroyed).toBe(true);
      expect(loader.inspect()).toHaveLength(0);
    } finally {
      loader.destroy();
    }
  });
});
