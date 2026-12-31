import { Box3 } from '@codexo/exojs/math';
import { Matrix4 } from '@codexo/exojs/math';
import { describe, expect, test } from 'vitest';

import { GltfAssetType } from '#importers/gltf/GltfAssetType';
import { DeformedMesh3D } from '#rendering/3d/deformation/DeformedMesh3D';

import { createGltfLoader, fixtureSource, type JsonRecord, triangleSource } from './gltfTestData';

const instancing = 'EXT_mesh_gpu_instancing';
const variants = 'KHR_materials_variants';

const scene = (short = false) => {
  const source = triangleSource();
  const { json, buffers } = source;
  const data = new ArrayBuffer(short ? 64 : 56);
  new Float32Array(data, 0, 12).set([2, 0, 0, 3, 0, 0, -2, 1, 1, 1, 1, 1]);

  if (short) {
    new Int16Array(data, 48).set([0, 0, 0, 32767, 0, 0, 23170, 23170]);
  } else {
    new Int8Array(data, 48).set([0, 0, 0, 127, 0, 0, 90, 90]);
  }

  buffers.push(data);
  (json.buffers as JsonRecord[]).push({ byteLength: data.byteLength });
  const views = json.bufferViews as JsonRecord[];
  const accessors = json.accessors as JsonRecord[];

  for (const byteOffset of [0, 24, 48]) {
    const bufferView = views.push({ buffer: 1, byteOffset, byteLength: byteOffset === 48 ? data.byteLength - 48 : 24 }) - 1;
    accessors.push(
      byteOffset === 48
        ? { bufferView, count: 2, type: 'VEC4', componentType: short ? 5122 : 5120, normalized: true }
        : { bufferView, count: 2, type: 'VEC3', componentType: 5126 },
    );
  }

  const attributes: JsonRecord = { TRANSLATION: 4, SCALE: 5, ROTATION: 6 };
  const node: JsonRecord = { name: 'Spokes', mesh: 0, translation: [1, 0, 0], extensions: { [instancing]: { attributes } } };
  json.nodes = [node, { children: [0], scale: [2, 1, 1] }, { mesh: 0 }];
  json.scenes = [{ nodes: [1, 2] }];
  json.extensionsUsed = json.extensionsRequired = [instancing, variants, 'KHR_materials_clearcoat'];
  const names = [{ name: 'Cherry' }, { name: 'Plain' }, { name: 'Plain' }];
  json.extensions = { [variants]: { variants: names } };
  const mappings = [{ material: 0, variants: [0, 2] }];
  const primitive = (json.meshes as Array<{ primitives: JsonRecord[] }>)[0]!.primitives[0]!;
  primitive.extensions = { [variants]: { mappings } };
  json.materials = [{ extensions: { KHR_materials_clearcoat: { clearcoatFactor: 0.6 } }, doubleSided: true }];

  return { source, attributes, node, accessors, mappings, names, primitive };
};

describe('glTF scene extensions', () => {
  test.each([false, true])('applies signed normalized quaternions and mirrored node-local TRS (short=%s)', async short => {
    const loader = createGltfLoader();

    try {
      const { source } = scene(short);
      const model = await loader.load({ type: GltfAssetType, source });
      const a = model.instantiate();
      const b = model.instantiate();
      const batch = a.getInstancedMesh('Spokes');
      expect(batch.count).toBe(2);
      expect(a.meshes).toHaveLength(1);
      expect(a.getMesh(2).geometry).toBe(batch.geometry);
      expect(batch.geometry).toBe(b.getInstancedMesh(0).geometry);
      expect(batch.getDeterminant(0)).toBeLessThan(0);
      expect(batch.getDeterminant(1)).toBeGreaterThan(0);
      const matrix = new Matrix4();
      expect(batch.getInstanceWorldMatrix(0, matrix).elements[12]).toBe(6);
      expect(matrix.elements[0]).toBe(-4);
      expect(batch.getInstanceWorldMatrix(1, matrix).elements[12]).toBe(8);
      expect(matrix.elements[1]).toBeCloseTo(1);
      expect(matrix.elements[4]).toBeCloseTo(-2);
      a.position.x = 2;
      const box = batch.getWorldBounds(new Box3());
      expect(box.min.x).toBeLessThanOrEqual(4);
      expect(box.max.x).toBeGreaterThanOrEqual(10);
      expect(model.variants).toEqual(['Cherry', 'Plain', 'Plain']);
      expect(model.meshes[0]!.primitives[0]!.source.variantMaterials).toEqual({ 0: 0, 2: 0 });
      a.selectVariant('Cherry');
      expect(a.getInstancedMesh(0)).toBe(batch);
      expect(batch.material).toBe(model.materials[0]);
      expect(batch.cullMode).toBe('none');
      expect(a.getMesh(2).material).toBe(batch.material);
      expect(model.materialDefinitions[0]!.clearcoatFactor).toBe(0.6);
      expect(b.getInstancedMesh(0).material).toBe(model.defaultMaterial);
      expect(() => a.selectVariant('Plain')).toThrow('ambiguous');
      expect(() => a.selectVariant(3)).toThrow('unknown');
      expect(a.selectedVariant).toBe(0);
      a.selectVariant(1);
      expect(batch.material).toBe(model.defaultMaterial);
      b.selectVariant(2);
      a.selectVariant(0).resetVariant();
      expect(a.selectedVariant).toBeNull();
      expect(batch.material).toBe(model.defaultMaterial);
      batch.parent!.removeChild(batch);
      a.destroy();
      expect(batch.destroyed).toBe(true);
      expect(() => a.resetVariant()).toThrow('destroyed');
      expect(b.getInstancedMesh(0).material.destroyed).toBe(false);
      b.destroy();
    } finally {
      loader.destroy();
    }
  });

  test('defaults omitted TRS and reports unconsumed per-instance attributes', async () => {
    const loader = createGltfLoader();

    try {
      const { source, node } = scene();
      node.extensions = { [instancing]: { attributes: { _ID: 3 } } };
      const model = await loader.load({ type: GltfAssetType, source });
      const instance = model.instantiate();
      const batch = instance.getInstancedMesh(0);
      expect(batch.count).toBe(3);
      expect(batch.getInstanceWorldMatrix(2, new Matrix4()).elements[12]).toBe(2);
      expect(batch.getDeterminant(0)).toBe(2);
      expect(model.diagnostics[0]?.code).toBe('unused-attribute');
      instance.destroy();
    } finally {
      loader.destroy();
    }
  });

  test('morph fallback shares weights and geometry, with one renderable per transform', async () => {
    const loader = createGltfLoader();

    try {
      const source = fixtureSource('SimpleMorph');
      const json = source.json as JsonRecord;
      json.extensionsUsed = [instancing];
      json.nodes = [{ mesh: 0, extensions: { [instancing]: { attributes: { TRANSLATION: 1 } } } }];
      const model = await loader.load({ type: GltfAssetType, source });
      const instance = model.instantiate();
      expect(model.diagnostics[0]?.code).toBe('instance-fallback');
      expect(instance.instancedMeshes).toHaveLength(0);
      expect(instance.meshes).toHaveLength(3);
      instance.setMorphWeight(0, 0, 0.2);

      for (const mesh of instance.meshes) {
        expect(mesh.geometry).toBe(instance.getMesh(0).geometry);
        expect(mesh).toBeInstanceOf(DeformedMesh3D);
        expect((mesh as DeformedMesh3D).deformation.morph?.weights).toBe(instance.morphWeights.get(0));
      }

      instance.destroy();
    } finally {
      loader.destroy();
    }
  });

  test.each<[string, (input: ReturnType<typeof scene>) => void, RegExp]>([
    [
      'missing mesh',
      ({ node }) => {
        delete node.mesh;
      },
      /requires a mesh/,
    ],
    [
      'missing TRS',
      ({ node }) => {
        node.extensions = { [instancing]: { attributes: {} } };
      },
      /instance attributes/,
    ],
    [
      'bad semantic',
      ({ attributes }) => {
        attributes.COLOR = 4;
      },
      /underscore/,
    ],
    [
      'incorrect count',
      ({ attributes }) => {
        attributes._ID = 3;
      },
      /counts/,
    ],
    [
      'bad translation',
      ({ attributes }) => {
        attributes.TRANSLATION = 6;
      },
      /VEC3/,
    ],
    [
      'unsigned rotation',
      ({ accessors }) => {
        accessors[6]!.componentType = 5121;
      },
      /VEC4/,
    ],
    [
      'raw rotation',
      ({ accessors }) => {
        accessors[6]!.normalized = false;
      },
      /normalized/,
    ],
    [
      'zero rotation',
      ({ source }) => {
        new Uint8Array(source.buffers[1]!, 48).fill(0);
      },
      /unit quaternion/,
    ],
    [
      'bad reference',
      ({ attributes }) => {
        attributes.SCALE = 10;
      },
      /integer/,
    ],
    [
      'duplicate mapping',
      ({ mappings }) => {
        mappings.push({ material: 0, variants: [2] });
      },
      /more than once/,
    ],
    [
      'empty variants',
      ({ mappings }) => {
        mappings[0]!.variants = [];
      },
      /at least one/,
    ],
    [
      'bad index',
      ({ mappings }) => {
        mappings[0]!.variants = [3];
      },
      /integer/,
    ],
    [
      'bad material',
      ({ mappings }) => {
        mappings[0]!.material = 1;
      },
      /integer/,
    ],
    [
      'missing name',
      ({ names }) => {
        names.push({} as { name: string });
      },
      /string/,
    ],
    [
      'instancing on a mesh',
      ({ source }) => {
        (source.json.meshes as JsonRecord[])[0]!.extensions = { [instancing]: { attributes: { TRANSLATION: 4 } } };
      },
      /meshes\[0\].extensions.EXT_mesh_gpu_instancing.*attachment/,
    ],
    [
      'misplaced payload',
      ({ node }) => {
        node.extensions = { [variants]: {} };
      },
      /attachment/,
    ],
    [
      'variant-only UV',
      ({ source }) => {
        source.json.images = [{ uri: 'unused.png' }];
        source.json.textures = [{ source: 0 }];
        source.json.materials = [{ normalTexture: { index: 0, texCoord: 1 } }];
      },
      /TEXCOORD_1/,
    ],
  ])('rejects %s', async (_, change, pattern) => {
    const loader = createGltfLoader();

    try {
      const input = scene();
      change(input);
      await expect(loader.load({ type: GltfAssetType, source: input.source })).rejects.toThrow(pattern);
    } finally {
      loader.destroy();
    }
  });
});
