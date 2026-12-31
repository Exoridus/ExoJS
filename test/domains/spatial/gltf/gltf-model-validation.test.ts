import { afterEach, describe, expect, test, vi } from 'vitest';

import { GltfAssetType } from '#importers/gltf/GltfAssetType';
import type { GltfDocumentSource } from '#importers/gltf/gltfData';

import { createGltfLoader, fixtureSource, glbBytes, type JsonRecord, triangleSource } from './gltfTestData';

const primitives = (json: JsonRecord): JsonRecord[] => (json.meshes as Array<{ primitives: JsonRecord[] }>)[0]!.primitives;
const accessors = (json: JsonRecord): JsonRecord[] => json.accessors as JsonRecord[];
const views = (json: JsonRecord): JsonRecord[] => json.bufferViews as JsonRecord[];

const rejectModel = async (source: GltfDocumentSource | ArrayBuffer, message: string): Promise<void> => {
  const loader = createGltfLoader();

  try {
    await expect(loader.load({ type: GltfAssetType, source })).rejects.toThrow(message);
  } finally {
    loader.destroy();
  }
};

const appendAccessor = (source: { json: JsonRecord; buffers: ArrayBuffer[] }, bytes: ArrayBuffer, descriptor: JsonRecord): number => {
  const buffer = source.buffers.length;
  source.buffers.push(bytes);
  (source.json.buffers as JsonRecord[]).push({ byteLength: bytes.byteLength });
  const bufferView = views(source.json).length;
  views(source.json).push({ buffer, byteLength: bytes.byteLength });
  const index = accessors(source.json).length;
  accessors(source.json).push({ bufferView, ...descriptor });

  return index;
};

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('native glTF scene and geometry construction', () => {
  test.each(['glb', 'data'] as const)(
    'loads %s buffers and isolates retained compact source data from mutable caller input',
    async representation => {
      const source = triangleSource();
      const loader = createGltfLoader();
      let input: GltfDocumentSource | ArrayBuffer;

      if (representation === 'glb') {
        input = glbBytes(source.json, source.buffers[0]);
      } else {
        (source.json.buffers as JsonRecord[])[0]!.uri =
          `data:application/octet-stream;base64,${btoa(String.fromCharCode(...new Uint8Array(source.buffers[0]!)))}`;
        input = { json: source.json };
      }

      try {
        const model = await loader.load({ type: GltfAssetType, source: input });
        expect(model.meshes[0]!.primitives[0]!.geometry.indices).toEqual(new Uint16Array([0, 1, 2]));
        expect(model.meshes[0]!.primitives[0]!.geometry.vertexCount).toBe(3);
        expect(model.meshes[0]!.primitives[0]!.geometry.localBounds.max.x).toBe(1);
        expect(model.nodes[0]!.translation).toEqual([0, 0, 0]);
      } finally {
        loader.destroy();
      }
    },
  );

  test('copies direct source buffers while exposing source component precision and matching linear vertex colors', async () => {
    const source = triangleSource();
    const colorIndex = appendAccessor(source, new Uint8Array([128, 0, 255, 255, 255, 128, 0, 128, 0, 255, 128, 255]).buffer, {
      componentType: 5121,
      count: 3,
      type: 'VEC4',
      normalized: true,
    });
    (primitives(source.json)[0]!.attributes as JsonRecord).COLOR_0 = colorIndex;
    const loader = createGltfLoader();

    try {
      const model = await loader.load({ type: GltfAssetType, source });
      new Float32Array(source.buffers[0]!, 0, 9)[0] = 100;
      const primitive = model.meshes[0]!.primitives[0]!;
      expect(primitive.geometry.vertices[0]).toBe(0);
      expect(primitive.source.attributes.COLOR_0!.layout.componentType).toBe(5121);
      expect(primitive.geometry.vertices[8]).toBeCloseTo(128 / 255);
      expect(primitive.geometry.vertices[10]).toBe(1);
      expect(primitive.geometry.vertices[18 + 11]).toBeCloseTo(128 / 255);
    } finally {
      loader.destroy();
    }
  });

  test.each([5, 6])('converts primitive mode %s to indexed triangles with consistent winding', async mode => {
    const source = triangleSource();
    const position = appendAccessor(source, new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0]).buffer, {
      componentType: 5126,
      count: 4,
      type: 'VEC3',
      min: [0, 0, 0],
      max: [1, 1, 0],
    });
    const normal = appendAccessor(source, new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]).buffer, {
      componentType: 5126,
      count: 4,
      type: 'VEC3',
    });
    primitives(source.json)[0] = { attributes: { POSITION: position, NORMAL: normal }, mode };
    const loader = createGltfLoader();

    try {
      const model = await loader.load({ type: GltfAssetType, source });
      expect(Array.from(model.meshes[0]!.primitives[0]!.geometry.indices)).toEqual(mode === 5 ? [0, 1, 2, 1, 3, 2] : [0, 1, 2, 0, 2, 3]);
    } finally {
      loader.destroy();
    }
  });

  test('retains authored U32 indices instead of widening all index data or narrowing the source precision', async () => {
    const source = triangleSource();
    const index = appendAccessor(source, new Uint32Array([0, 1, 2]).buffer, { componentType: 5125, count: 3, type: 'SCALAR' });
    primitives(source.json)[0]!.indices = index;
    const loader = createGltfLoader();

    try {
      const model = await loader.load({ type: GltfAssetType, source });
      expect(model.meshes[0]!.primitives[0]!.geometry.indices).toBeInstanceOf(Uint32Array);
    } finally {
      loader.destroy();
    }
  });

  test('flat-normal generation includes each morphed triangle and retains the no-tangent sentinel', async () => {
    const source = triangleSource();
    const delta = appendAccessor(source, new Float32Array([0, 0, 0, 0, 0, 0, 0, 0, 1]).buffer, {
      componentType: 5126,
      count: 3,
      type: 'VEC3',
      min: [0, 0, 0],
      max: [0, 0, 1],
    });
    delete (primitives(source.json)[0]!.attributes as JsonRecord).NORMAL;
    primitives(source.json)[0]!.targets = [{ POSITION: delta }];
    const loader = createGltfLoader();

    try {
      const model = await loader.load({ type: GltfAssetType, source });
      const primitive = model.meshes[0]!.primitives[0]!;
      expect(primitive.geometry.vertices.slice(3, 6)).toEqual(new Float32Array([0, 0, 1]));
      const normals = primitive.morphTargets!.targets[0]!.normal!;
      expect(normals[0]).toBe(0);
      expect(normals[1]).toBeCloseTo(-Math.SQRT1_2);
      expect(normals[2]).toBeCloseTo(Math.SQRT1_2 - 1);
      expect(primitive.geometry.vertices[15]).toBe(0);
    } finally {
      loader.destroy();
    }
  });

  test('multiple scenes retain node indices, names and reflected/zero-scale transforms without changing coordinate handedness', async () => {
    const matrix = [-2, 0, 0, 0, 0, 3, 0, 0, 0, 0, 4, 0, 5, 6, 7, 1];
    const source = {
      json: {
        asset: { version: '2.0' },
        nodes: [
          { name: 'duplicate', matrix },
          { name: 'duplicate', translation: [1, 2, 3], scale: [0, -2, 3] },
        ],
        scenes: [
          { name: 'Main', nodes: [0] },
          { name: 'Side', nodes: [1] },
        ],
        scene: 1,
      },
    };
    const loader = createGltfLoader();

    try {
      const model = await loader.load({ type: GltfAssetType, source });
      const main = model.instantiate({ scene: 'Main' });
      const side = model.instantiate();
      expect(main.children).toEqual([main.nodes[0]]);
      expect(side.children).toEqual([side.nodes[1]]);
      expect(Array.from(main.nodes[0]!.getWorldMatrix().elements)).toEqual(matrix);
      expect(side.nodes[1]!.scale.x).toBe(0);
      expect(side.nodes[1]!.position.z).toBe(3);
      expect(() => main.getNode('duplicate')).toThrow('ambiguous');
      expect(main.getNode(0)).toBe(main.nodes[0]);
      expect(() => main.playAnimation(0)).toThrow('no animation');
      expect(() => model.instantiate({ scene: 'Missing' })).toThrow('unknown');
      main.destroy();
      side.destroy();
    } finally {
      loader.destroy();
    }
  });

  test('supports KHR_mesh_quantization with required declaration and padded source integer attributes', async () => {
    const source = triangleSource();
    source.json.extensionsUsed = ['KHR_mesh_quantization'];
    source.json.extensionsRequired = ['KHR_mesh_quantization'];
    const position = appendAccessor(source, new Int16Array([0, 0, 0, 0, 32767, 0, 0, 0, 0, 32767, 0, 0]).buffer, {
      componentType: 5122,
      normalized: true,
      count: 3,
      type: 'VEC3',
      min: [0, 0, 0],
      max: [32767, 32767, 0],
    });
    views(source.json).at(-1)!.byteStride = 8;
    (primitives(source.json)[0]!.attributes as JsonRecord).POSITION = position;
    const loader = createGltfLoader();

    try {
      const model = await loader.load({ type: GltfAssetType, source });
      expect(model.meshes[0]!.primitives[0]!.geometry.vertices[18]).toBe(1);
      expect(model.accessors[position]!.layout.componentType).toBe(5122);
    } finally {
      loader.destroy();
    }

    source.json.extensionsRequired = [];
    await rejectModel(source, 'must be required');
  });

  test('normalized integer rotation output uses native quaternion interpolation', async () => {
    const source = triangleSource();
    const input = appendAccessor(source, new Float32Array([0, 1]).buffer, {
      componentType: 5126,
      count: 2,
      type: 'SCALAR',
      min: [0],
      max: [1],
    });
    const output = appendAccessor(source, new Int16Array([0, 0, 0, 32767, 0, 0, 32767, 0]).buffer, {
      componentType: 5122,
      normalized: true,
      count: 2,
      type: 'VEC4',
    });
    source.json.animations = [
      { name: 'Turn', samplers: [{ input, output }], channels: [{ sampler: 0, target: { node: 0, path: 'rotation' } }] },
    ];
    const loader = createGltfLoader();

    try {
      const model = await loader.load({ type: GltfAssetType, source });
      const instance = model.instantiate();
      instance.playAnimation('Turn');
      instance.animator!.seek(0.5).evaluate();
      expect(instance.nodes[0]!.rotation.z).toBeCloseTo(Math.SQRT1_2);
      expect(instance.nodes[0]!.rotation.w).toBeCloseTo(Math.SQRT1_2);
      expect(instance.animator!.node).toBe(instance);
      instance.destroy();
    } finally {
      loader.destroy();
    }
  });

  test('validates and retains finite/infinite camera projections without replacing the application camera', async () => {
    const loader = createGltfLoader();

    try {
      const model = await loader.load({
        type: GltfAssetType,
        source: {
          json: {
            asset: { version: '2.0' },
            cameras: [{ name: 'Authored', type: 'perspective', perspective: { yfov: 0.8, znear: 0.1 } }],
            nodes: [{ camera: 0, scale: [2, 3, 4] }],
            scenes: [{ nodes: [0] }],
          },
        },
      });
      expect(model.cameras[0]).toMatchObject({ name: 'Authored', type: 'perspective', yfov: 0.8, znear: 0.1, zfar: undefined });
      expect(model.diagnostics[0]!.code).toBe('camera-metadata');
      const instance = model.instantiate();
      expect(instance.nodes[0]!.scale.x).toBe(2);
      instance.destroy();
    } finally {
      loader.destroy();
    }

    await rejectModel(
      { json: { asset: { version: '2.0' }, cameras: [{ type: 'perspective', perspective: { yfov: 1, znear: 0 } }] } },
      'positive',
    );
  });
});

describe('glTF structural and semantic rejection', () => {
  test.each(['KHR_draco_mesh_compression', 'EXT_meshopt_compression', 'KHR_meshopt_compression', 'KHR_texture_basisu'])(
    'rejects required %s before acquiring any external dependency',
    async extension => {
      const fetch = vi.fn();
      vi.stubGlobal('fetch', fetch);
      await rejectModel(
        {
          json: {
            asset: { version: '2.0' },
            extensionsUsed: [extension],
            extensionsRequired: [extension],
            buffers: [{ byteLength: 4, uri: 'must-not-fetch.bin' }],
          },
        },
        'required extension',
      );
      expect(fetch).not.toHaveBeenCalled();
    },
  );

  test.each([
    [
      'mismatched vertex counts',
      (source: ReturnType<typeof triangleSource>) => {
        accessors(source.json)[1]!.count = 2;
      },
      'counts',
    ],
    [
      'primitive restart',
      (source: ReturnType<typeof triangleSource>) => {
        new Uint16Array(source.buffers[0]!, 96, 3)[1] = 65535;
      },
      'index',
    ],
    [
      'out-of-range vertex index',
      (source: ReturnType<typeof triangleSource>) => {
        new Uint16Array(source.buffers[0]!, 96, 3)[1] = 3;
      },
      'index',
    ],
    [
      'missing position bounds',
      (source: ReturnType<typeof triangleSource>) => {
        delete accessors(source.json)[0]!.min;
      },
      'bounds',
    ],
    [
      'line primitive',
      (source: ReturnType<typeof triangleSource>) => {
        primitives(source.json)[0]!.mode = 1;
      },
      'unsupported',
    ],
    [
      'incomplete triangles',
      (source: ReturnType<typeof triangleSource>) => {
        accessors(source.json)[3]!.count = 2;
      },
      'topology',
    ],
    [
      'missing attribute set',
      (source: ReturnType<typeof triangleSource>) => {
        (primitives(source.json)[0]!.attributes as JsonRecord).TEXCOORD_2 = 2;
      },
      'consecutive',
    ],
    [
      'nonunit normals',
      (source: ReturnType<typeof triangleSource>) => {
        new Float32Array(source.buffers[0]!, 36, 9)[2] = 2;
      },
      'unit length',
    ],
    [
      'version',
      (source: ReturnType<typeof triangleSource>) => {
        source.json.asset = { version: '1.0' };
      },
      '2.0',
    ],
    [
      'unknown semantic',
      (source: ReturnType<typeof triangleSource>) => {
        (primitives(source.json)[0]!.attributes as JsonRecord).CUSTOM = 0;
      },
      'unknown attribute',
    ],
  ])('rejects %s', async (_label, mutate, message) => {
    const source = triangleSource();
    mutate(source);
    await rejectModel(source, message);
  });

  test.each([
    [{ nodes: [{ children: [1] }, { children: [0] }] }, 'cycle'],
    [{ nodes: [{ children: [2] }, { children: [2] }, {}] }, 'parent'],
    [{ nodes: [{ children: [1, 1] }, {}] }, 'duplicate'],
    [{ nodes: [{ children: [1] }, {}], scenes: [{ nodes: [1] }] }, 'root'],
    [{ nodes: [{ rotation: [0, 0, 0, 0] }] }, 'quaternion'],
    [{ nodes: [{ matrix: [1, 0, 0, 0, 0.1, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] }] }, 'shear'],
    [{ nodes: [{ matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], translation: [0, 0, 0] }] }, 'matrix'],
  ])('rejects malformed scene graph %j', async (data, message) => {
    await rejectModel({ json: { asset: { version: '2.0' }, ...data } }, message);
  });

  test('limits node hierarchy depth and validates BIN length/padding', async () => {
    const nodes = Array.from({ length: 257 }, (_, index) => (index === 256 ? {} : { children: [index + 1] }));
    await rejectModel({ json: { asset: { version: '2.0' }, nodes } }, 'depth');
    await rejectModel(
      glbBytes({ asset: { version: '2.0' }, buffers: [{ byteLength: 1 }] }, new Uint8Array([0, 1, 0, 0]).buffer),
      'padding',
    );
    await rejectModel(glbBytes({ asset: { version: '2.0' }, buffers: [{ byteLength: 1 }] }, new ArrayBuffer(8)), 'declared range');
  });

  test.each([
    [
      'joint index',
      (_json: JsonRecord, buffers: ReadonlyArray<ArrayBuffer | undefined>) => {
        new Uint16Array(buffers[1]!)[0] = 2;
      },
      'joint index',
    ],
    [
      'negative weights',
      (_json: JsonRecord, buffers: ReadonlyArray<ArrayBuffer | undefined>) => {
        new Float32Array(buffers[1]!, 160, 40)[0] = -1;
      },
      'negative',
    ],
    [
      'zero weights',
      (_json: JsonRecord, buffers: ReadonlyArray<ArrayBuffer | undefined>) => {
        new Float32Array(buffers[1]!, 160, 4).fill(0);
      },
      'positive sum',
    ],
    [
      'inverse-bind projective matrix',
      (_json: JsonRecord, buffers: ReadonlyArray<ArrayBuffer | undefined>) => {
        new Float32Array(buffers[2]!)[3] = 1;
      },
      'affine',
    ],
    [
      'duplicated skin joints',
      (json: JsonRecord) => {
        (json.skins as JsonRecord[])[0]!.joints = [1, 1];
      },
      'unique',
    ],
    [
      'cyclic joint hierarchy',
      (json: JsonRecord) => {
        (json.nodes as JsonRecord[])[2]!.children = [1];
      },
      'cycle',
    ],
    [
      'non-increasing animation time',
      (json: JsonRecord, buffers: ReadonlyArray<ArrayBuffer | undefined>) => {
        new Float32Array(buffers[3]!)[1] = 0;
        delete accessors(json)[5]!.min;
        accessors(json)[5]!.min = [0];
      },
      'strictly increasing',
    ],
    [
      'duplicate animation channels',
      (json: JsonRecord) => {
        const clip = (json.animations as JsonRecord[])[0]!;
        clip.channels = [...(clip.channels as unknown[]), ...(clip.channels as unknown[])];
      },
      'unique',
    ],
    [
      'cubic output count',
      (json: JsonRecord) => {
        const clip = (json.animations as Array<{ samplers: JsonRecord[] }>)[0]!;
        clip.samplers[0]!.interpolation = 'CUBICSPLINE';
      },
      'output shape',
    ],
    [
      'nonunit animation quaternion',
      (json: JsonRecord, buffers: ReadonlyArray<ArrayBuffer | undefined>) => {
        new Float32Array(buffers[3]!)[15] = 0.5;
        delete accessors(json)[6]!.min;
        delete accessors(json)[6]!.max;
      },
      'unit quaternion',
    ],
  ])('rejects invalid skin or animation %s', async (_label, mutate, message) => {
    const source = fixtureSource('SimpleSkin');
    mutate(source.json as JsonRecord, source.buffers!);
    await rejectModel(source, message);
  });

  test('reports optional unsupported extensions without preventing a usable core fallback', async () => {
    const loader = createGltfLoader();

    try {
      const model = await loader.load({
        type: GltfAssetType,
        source: { json: { asset: { version: '2.0' }, extensionsUsed: ['VENDOR_optional'] } },
      });
      expect(model.diagnostics[0]).toMatchObject({ code: 'optional-extension', message: expect.stringContaining('VENDOR_optional') });
      const instance = model.instantiate();
      expect(instance.children).toHaveLength(0);
      instance.destroy();
    } finally {
      loader.destroy();
    }
  });
});
