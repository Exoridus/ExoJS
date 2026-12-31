import { type AssetFactory, type AssetSourceCodec, AssetType, jsonSourceCodec, Loader } from '@codexo/exojs/assets';
import { Texture } from '@codexo/exojs/rendering';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { resolveSpatialAssetSource, type SpatialPrefabData } from '#rendering/3d/assets/spatialAssetData';
import { SpatialGeometryAssetType } from '#rendering/3d/assets/SpatialGeometryAssetType';
import { SpatialMaterialAssetType } from '#rendering/3d/assets/SpatialMaterialAssetType';
import { readPrefabData, SpatialPrefab } from '#rendering/3d/assets/SpatialPrefab';
import { SpatialPrefabAssetType } from '#rendering/3d/assets/SpatialPrefabAssetType';
import { Geometry3D } from '#rendering/3d/Geometry3D';
import { createQuad3D } from '#rendering/3d/geometryPrimitives';
import { Material3D } from '#rendering/3d/Material3D';
import { Mesh3D } from '#rendering/3d/Mesh3D';

const prefabData = (): SpatialPrefabData => {
  const geometry = createQuad3D();
  const data = SpatialGeometryAssetType.toJSON(geometry);
  geometry.destroy();

  return {
    format: 'exojs-spatial-prefab',
    version: 1,
    geometries: { quad: data },
    materials: { surface: { format: 'exojs-material3d', version: 1, color: 0x80a0c0, unlit: false, emissive: 0.1 } },
    nodes: [
      { id: 'mesh', kind: 'mesh', parent: 'group', geometry: 'quad', material: 'surface', position: [1, 2, 3], rotation: [0, 0, 0, 10] },
      { id: 'group', kind: 'node', position: [10, 0, 0], scale: [-2, 3, 4] },
      { id: 'sign', kind: 'sprite', parent: 'mesh', material: 'surface', width: 2, height: 3, billboard: 'cylindrical' },
    ],
  };
};

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('inert spatial asset formats and ownership', () => {
  test('preserves the host for parent references in a protocol-relative texture dependency', () => {
    expect(resolveSpatialAssetSource('../../art/sky.png', '//cdn.example.com/models/land.spatial.json')).toBe(
      '//cdn.example.com/art/sky.png',
    );
  });

  test('roundtrips native indexed geometry and preserves custom vertex attributes', () => {
    const data = {
      format: 'exojs-geometry3d',
      version: 1,
      stride: 52,
      vertices: Array.from({ length: 3 * 13 }, (_, index) => index / 16),
      indices: [0, 1, 2],
      attributes: [{ location: 5, components: 1, offset: 48 }],
    };
    const first = SpatialGeometryAssetType.fromJSON(data);
    const second = SpatialGeometryAssetType.fromJSON(JSON.parse(JSON.stringify(SpatialGeometryAssetType.toJSON(first))));
    expect(second.vertices).toEqual(first.vertices);
    expect(second.indices).toEqual(first.indices);
    expect(second.attributes).toEqual(first.attributes);
    expect(second.vertices).not.toBe(first.vertices);
    first.destroy();
    second.destroy();
    expect(() => SpatialGeometryAssetType.toJSON(first)).toThrow('destroyed');
  });

  test.each([
    { location: '5', components: 1, offset: 48 },
    { location: 5, components: '1', offset: 48 },
    { location: 5, components: 1, offset: '48' },
    { location: 5, components: 1.5, offset: 48 },
    { location: 5, components: 2, offset: 48 },
    { location: 5, components: 1, offset: 48, extra: true },
  ])('rejects invalid serialized vertex attributes %j on an otherwise valid layout', attribute => {
    const data = {
      format: 'exojs-geometry3d',
      version: 1,
      stride: 52,
      vertices: Array.from({ length: 39 }, () => 0),
      indices: [0, 1, 2],
      attributes: [attribute],
    };
    expect(() => SpatialGeometryAssetType.fromJSON(data)).toThrow(/attribute/i);
  });

  test.each([[-1], [1.5], [65536], [0xffff_ffff], [Number.POSITIVE_INFINITY]])(
    'rejects invalid indices before integer narrowing: %j',
    indices => {
      const data = prefabData().geometries['quad']!;
      expect(() => SpatialGeometryAssetType.fromJSON({ ...data, indices })).toThrow();
    },
  );

  test('material roundtrip borrows texture and declarative source ownership remains external', () => {
    const texture = new Texture();
    const material = new Material3D({ texture, opacity: 0.4, transparency: 'sorted', emissive: 2, specular: 0.6 });
    material.setUvTransform(0.1, 0.2, 0.5, 0.75);
    const data = SpatialMaterialAssetType.toJSON(material, '../textures/surface.png');
    expect(() => SpatialMaterialAssetType.fromJSON(data)).toThrow('dependency');
    const copy = SpatialMaterialAssetType.fromJSON(data, texture);
    expect(copy.sampleTexture).toBe(texture);
    expect(copy.uvRect).toEqual(material.uvRect);
    expect(copy.opacity).toBe(0.4);
    expect(copy.emissive).toBe(2);
    material.destroy();
    copy.destroy();
    expect(texture.destroyed).toBe(false);
    texture.destroy();
  });

  test('prefab instances have independent transforms over shared resources and direct renderable parenting', () => {
    const data = prefabData();
    const prefab = new SpatialPrefab(data);
    const a = prefab.instantiate('a');
    const b = prefab.instantiate('b');
    const aGroup = a.children[0]!;
    const aMesh = aGroup.children[0] as Mesh3D;
    const bMesh = b.children[0]!.children[0] as Mesh3D;
    expect(aMesh).toBeInstanceOf(Mesh3D);
    expect(aMesh.children[0]!.name).toBe('sign');
    expect(aMesh.geometry).toBe(bMesh.geometry);
    expect(aMesh.material).toBe(bMesh.material);
    expect(aMesh.rotation.w).toBe(1);
    aMesh.position.x = 999;
    expect(bMesh.position.x).toBe(1);
    const geometry = aMesh.geometry;
    const material = aMesh.material;
    a.destroy();
    expect(geometry.destroyed).toBe(false);
    expect(material.destroyed).toBe(false);
    b.destroy();
    const roundtrip = new SpatialPrefab(prefab.toJSON());
    expect(roundtrip.toJSON()).toEqual(prefab.toJSON());
    roundtrip.destroy();
    prefab.destroy();
    prefab.destroy();
    expect(geometry.destroyed).toBe(true);
    expect(material.destroyed).toBe(true);
    expect(prefab.geometries.size).toBe(0);
    expect(() => prefab.instantiate()).toThrow('destroyed');
  });

  test('rejects executable properties, sparse/accessor arrays, unsafe names, missing references and cycles', () => {
    const data = prefabData();
    const execute = vi.fn();
    expect(() => new SpatialPrefab({ ...data, onCreate: execute })).toThrow('declarative');
    const getterData = { ...data };
    Object.defineProperty(getterData, 'nodes', { get: execute });
    expect(() => new SpatialPrefab(getterData)).toThrow('declarative');
    const getters: unknown[] = [];
    Object.defineProperty(getters, '0', { get: execute, enumerable: true });
    expect(() => new SpatialPrefab({ ...data, nodes: getters })).toThrow('data');
    expect(() => new SpatialPrefab({ ...data, nodes: new Array(1) })).toThrow('dense');
    expect(execute).not.toHaveBeenCalled();
    expect(() => new SpatialPrefab({ ...data, nodes: [{ id: 'constructor', kind: 'node' }] })).toThrow('identifier');
    expect(() => new SpatialPrefab({ ...data, nodes: [{ id: 'a', kind: 'node', parent: 'missing' }] })).toThrow('Unknown');
    expect(
      () =>
        new SpatialPrefab({
          ...data,
          nodes: [
            { id: 'a', kind: 'node', parent: 'b' },
            { id: 'b', kind: 'node', parent: 'a' },
          ],
        }),
    ).toThrow('cycle');
    expect(() => new SpatialPrefab({ ...data, nodes: [{ id: 'a', kind: 'mesh', geometry: 'missing', material: 'surface' }] })).toThrow(
      'geometry',
    );
    expect(() => new SpatialPrefab({ ...data, nodes: [{ id: 'a', kind: 'mesh', geometry: 'toString', material: 'surface' }] })).toThrow(
      'geometry',
    );
    expect(() => new SpatialPrefab({ ...data, nodes: [{ id: 'a', kind: 'node', rotation: [0, 0, 0, 0] }] })).toThrow('nonzero');
  });

  test('only reuses validated geometry snapshots and keeps each prefab resource independent', () => {
    const source = prefabData();
    const a = new SpatialPrefab(source);
    const snapshot = readPrefabData(source);
    const b = new SpatialPrefab(snapshot);
    expect(readPrefabData(snapshot).geometries['quad']).toBe(snapshot.geometries['quad']);
    expect(b.toJSON().geometries['quad']).not.toBe(snapshot.geometries['quad']);
    expect(b.geometries.get('quad')!.vertices).not.toBe(a.geometries.get('quad')!.vertices);
    expect(Object.isFrozen(snapshot.geometries['quad']!.indices)).toBe(true);
    a.destroy();
    b.destroy();

    const quad = source.geometries['quad']!;
    const changed = Object.freeze({ ...quad, indices: [0, 1, 65536] });
    expect(() => new SpatialPrefab({ ...source, geometries: { quad: changed } })).toThrow(/index/);
  });

  test('construction failure releases geometry already created before a material is rejected', () => {
    const data = prefabData();
    const dispose = vi.spyOn(Geometry3D.prototype, 'destroy');
    expect(() => new SpatialPrefab({ ...data, materials: { surface: { ...data.materials['surface'], emissive: -1 } } })).toThrow();
    expect(dispose).toHaveBeenCalledTimes(1);
  });

  test('bounds declarative hierarchy work and supports an empty template', () => {
    const data = { format: 'exojs-spatial-prefab', version: 1, geometries: {}, materials: {}, nodes: [] };
    const empty = new SpatialPrefab(data);
    const instance = empty.instantiate();
    expect(instance.children).toHaveLength(0);
    instance.destroy();
    empty.destroy();
    const deep = Array.from({ length: 257 }, (_, index) => ({
      id: `n${index}`,
      kind: 'node',
      ...(index === 0 ? {} : { parent: `n${index - 1}` }),
    }));
    expect(() => new SpatialPrefab({ ...data, nodes: deep })).toThrow('depth');
    expect(() => new SpatialPrefab({ ...data, nodes: new Array(16_385) })).toThrow('bounded');
  });
});

describe('existing native Loader materialization and dependency scopes', () => {
  class FixtureTextureType extends AssetType<unknown, Texture, undefined, string> {
    public readonly id = 'texture';
    public override readonly _token = Texture;
    public override readonly codec: AssetSourceCodec<unknown, string> = jsonSourceCodec;

    public createFactory(): AssetFactory<unknown, Texture> {
      return { create: () => Promise.resolve(new Texture()), dispose: texture => texture.destroy() };
    }
  }

  test('loads JSON once for independent scopes and disposes native geometry at the final release', async () => {
    const data = prefabData().geometries['quad'];
    const fetch = vi.fn(() => Promise.resolve(new Response(JSON.stringify(data))));
    vi.stubGlobal('fetch', fetch);
    const loader = new Loader({ basePath: 'https://assets.test/game/' });
    const type = new SpatialGeometryAssetType();
    const first = loader.createScope();
    const second = loader.createScope();
    const descriptor = { type, source: 'models/quad.geometry3d.json' };
    const a = await first.load(descriptor);
    const b = await second.load(descriptor);
    expect(a).toBe(b);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(loader.hasAssetType(type.id)).toBe(true);
    first.destroy();
    expect(a.destroyed).toBe(false);
    second.destroy();
    expect(a.destroyed).toBe(true);
    loader.destroy();
  });

  test('prefab texture dependencies share acquisition and follow native scope disposal', async () => {
    const data = prefabData();
    const surface = { ...data.materials['surface']!, texture: '../textures/shared.png' };
    const source = { ...data, materials: { surface, second: surface } };
    const requests: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((request: string | URL | Request) => {
        const url = typeof request === 'string' ? request : request instanceof URL ? request.href : request.url;
        requests.push(url);

        return Promise.resolve(new Response(JSON.stringify(url.endsWith('.spatial.json') ? source : {})));
      }),
    );
    const loader = new Loader({ basePath: 'https://assets.test/game/' });
    loader.identify({ type: new FixtureTextureType(), source: 'textures/shared.png' });
    const scope = loader.createScope();
    const retained = loader.createScope();
    const prefab = await scope.load({ type: new SpatialPrefabAssetType(), source: 'models/scene.spatial.json' });
    const material = prefab.materials.get('surface')!;
    const texture = material.sampleTexture;
    expect(texture).toBe(prefab.materials.get('second')!.sampleTexture);
    expect(requests).toEqual(['https://assets.test/game/models/scene.spatial.json', 'https://assets.test/game/textures/shared.png']);
    expect(await retained.load({ type: Texture, source: 'textures/shared.png' })).toBe(texture);
    const instance = prefab.instantiate();
    instance.destroy();
    scope.destroy();
    expect(prefab.destroyed).toBe(true);
    expect(material.destroyed).toBe(true);
    expect(texture.destroyed).toBe(false);
    retained.destroy();
    expect(texture.destroyed).toBe(true);
    loader.destroy();
  });

  test.each([
    { indices: [0, 1, 65536] },
    { vertices: [1e100, ...Array.from({ length: 47 }, () => 0)] },
    { stride: 0 },
    { vertices: [1, 2, 3] },
    { indices: [0, 1] },
    { attributes: [{ location: 0, components: 1, offset: 48 }] },
  ])('rejects invalid geometry %j before requesting a prefab texture', async invalid => {
    const data = prefabData();
    const geometry = { ...data.geometries['quad']!, ...invalid };
    const source = {
      ...data,
      geometries: { quad: geometry },
      materials: { surface: { ...data.materials['surface']!, texture: 'unneeded.png' } },
    };
    const fetch = vi.fn(async () => new Response(JSON.stringify(source)));
    vi.stubGlobal('fetch', fetch);
    const loader = new Loader({ basePath: 'https://assets.test/' });

    loader.identify({ type: new FixtureTextureType(), source: 'unneeded.png' });

    try {
      await expect(loader.load({ type: new SpatialPrefabAssetType(), source: 'bad.spatial.json' })).rejects.toThrow(
        /geometry|vertex attribute/i,
      );
      expect(fetch).toHaveBeenCalledTimes(1);
    } finally {
      loader.destroy();
    }
  });

  test('invalid JSON data fails the normal asset queue without installing executable resources', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve(new Response(JSON.stringify({ ...prefabData(), nodes: [{ id: 'loop', kind: 'node', parent: 'loop' }] }))),
      ),
    );
    const loader = new Loader({ basePath: 'https://assets.test/' });
    const scope = loader.createScope();
    await expect(scope.load({ type: new SpatialPrefabAssetType(), source: 'bad.spatial.json' })).rejects.toThrow();
    scope.destroy();
    loader.destroy();
  });
});
