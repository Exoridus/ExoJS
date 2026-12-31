import { Loader } from '@codexo/exojs/assets';
import { GltfAssetType } from '@codexo/exojs/gltf';
import { Matrix4 } from '@codexo/exojs/math';
import { cookConvexGeometry3D, cookGeometry3D, PhysicsBody3D, PhysicsWorld3D } from '@codexo/exojs/physics/3d';
import { Geometry3D } from '@codexo/exojs/rendering/3d';
import { expect, it } from 'vitest';

import { turnZ, v } from './fixtures';

it('cooks instantiated glTF rest geometry with node transforms into a reusable world snapshot', async () => {
  const loader = new Loader();
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const source = {
    json: {
      asset: { version: '2.0' },
      buffers: [{ byteLength: 36 }],
      bufferViews: [{ buffer: 0, byteLength: 36 }],
      accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
      nodes: [{ mesh: 0, translation: [3, 1, 2], scale: [-2, 4, 1] }],
      scenes: [{ nodes: [0] }],
      scene: 0,
    },
    buffers: [positions.buffer],
  };
  const model = await loader.load({ type: GltfAssetType, source });
  const instance = model.instantiate();
  const mesh = instance.meshes[0]!;
  const shape = cookGeometry3D(mesh.geometry, { transform: mesh.getWorldMatrix(), weld: true });
  instance.destroy();
  loader.destroy();

  for (const z of [0, 3]) {
    const w = new PhysicsWorld3D();
    w.add(new PhysicsBody3D({ type: 'static', shape, position: v(0, 0, z) }));
    expect(w.castRay(v(2, 2, 10), v(0, 0, -1), 15)?.distance).toBeCloseTo(8 - z, 6);
    expect(w.castRay(v(1.25, 4, 10), v(0, 0, -1), 15)).toBeNull();
    w.destroy();
  }
});
it('ignores unreferenced vertices when cooking a centered convex proxy', () => {
  const points = [
    [0, 0, 0],
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
    [50, 50, 50],
  ];
  const vertices = new Float32Array(60);
  points.forEach((p, i) => vertices.set(p, i * 12));
  const geometry = new Geometry3D(vertices, new Uint16Array([0, 2, 1, 0, 1, 3, 1, 2, 3, 2, 0, 3]));
  const matrix = new Matrix4().compose(v(3, -1, 0), turnZ(Math.PI / 2), v(2, 3, 4));
  const hull = cookConvexGeometry3D(geometry, matrix);
  expect(hull.volume).toBeCloseTo(4, 7);
  expect(hull.center.x).toBeCloseTo(2.25, 7);
  expect(hull.center.y).toBeCloseTo(-0.5, 7);
  expect(hull.center.z).toBeCloseTo(1, 7);
  matrix.elements[3] = 0.5;
  expect(() => cookGeometry3D(geometry, { transform: matrix })).toThrow();
  geometry.destroy();
  expect(() => cookConvexGeometry3D(geometry)).toThrow();
});

it('checks winding across material or UV seams when exact welding is enabled', () => {
  const vertices = new Float32Array(72);
  [
    [0, 0, 0],
    [1, 0, 0],
    [0, 1, 0],
    [1, 0, 0],
    [0, 1, 0],
    [1, 1, 0],
  ].forEach((p, i) => vertices.set(p, i * 12));
  const g = new Geometry3D(vertices, new Uint16Array([0, 1, 2, 3, 4, 5]));
  expect(cookGeometry3D(g).triangleCount).toBe(2);
  expect(() => cookGeometry3D(g, { weld: true })).toThrow();
  g.destroy();
});

it('rejects stale out-of-range indices in borrowed spatial buffers before reading coordinates', () => {
  const vertices = new Float32Array(48);
  [
    [10, 10, 10],
    [11, 10, 10],
    [10, 11, 10],
    [10, 10, 11],
  ].forEach((p, i) => vertices.set(p, i * 12));
  const indices = new Uint16Array([0, 2, 1, 0, 1, 3, 1, 2, 3, 2, 0, 3]);
  const geometry = new Geometry3D(vertices, indices);
  indices[0] = 99;
  expect(() => cookConvexGeometry3D(geometry)).toThrow(RangeError);
  expect(() => cookGeometry3D(geometry, { weld: true })).toThrow(RangeError);
  geometry.destroy();
});
