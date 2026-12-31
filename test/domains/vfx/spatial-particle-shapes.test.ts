import { Matrix4, Transform3D, Vector3 } from '@codexo/exojs/math';
import { Geometry3D, Material3D, Mesh3D, Node3D } from '@codexo/exojs/rendering/3d';

import { ParticleShape3D } from '../../../src/vfx/3d/ParticleShape3D';

const mean = (shape: ParticleShape3D, evaluate: (x: number, y: number, z: number) => number): number => {
  let total = 0;

  for (let index = 0; index < shape.count; index++) {
    total += evaluate(shape.getX(index), shape.getY(index), shape.getZ(index));
  }

  return total / shape.count;
};

const geometry = (stride = 12): Geometry3D => {
  const vertices = new Float32Array(stride * 3);

  for (let index = 0; index < 3; index++) {
    vertices.set([index === 1 ? 2 : 0, index === 2 ? 2 : 0, 0, 0, 0, 1, 0, 0, 0.5, 1, 0, 0.5], index * stride);
  }

  return new Geometry3D(vertices, new Uint16Array([0, 1, 2]), 'sampling-test', { stride: stride * 4 });
};

describe('ParticleShape3D immutable data and path sampling', () => {
  test('copies inputs and serialized data, preserves normals, colors and all six bounds', () => {
    const positions = [1, -2, 3, 5, 6, -7];
    const colors = [0x804020ff, 0xff00ff00];
    const normals = [0, 1, 0, 0, 0, 1];
    const shape = new ParticleShape3D(positions, colors, normals);
    positions[0] = 100;
    colors[0] = 0;
    normals[1] = -1;
    shape.copyPositions()[0] = 200;
    shape.copyColors()[0] = 0;
    shape.copyNormals()![1] = -1;
    expect(shape.getPosition(0, new Vector3())).toEqual(new Vector3(1, -2, 3));
    expect(shape.getNormal(0, new Vector3())).toEqual(new Vector3(0, 1, 0));
    expect(shape.getColor(0)).toBe(0x804020ff);
    expect([shape.minX, shape.minY, shape.minZ, shape.maxX, shape.maxY, shape.maxZ]).toEqual([1, -2, -7, 5, 6, 3]);
    const restored = ParticleShape3D.fromJSON(JSON.parse(JSON.stringify(shape)));
    expect(restored.copyPositions()).toEqual(shape.copyPositions());
    expect(restored.copyColors()).toEqual(shape.copyColors());
    expect(restored.copyNormals()).toEqual(shape.copyNormals());
    expect(new ParticleShape3D([]).toJSON()).toEqual({ version: 1, dimension: 3, positions: [], colors: [] });
  });

  test('samples spatial paths by arc length with exact endpoints, loops and coincident points', () => {
    expect(Array.from(ParticleShape3D.fromPath([0, 0, 0, 3, 0, 0, 3, 0, 9], { count: 5 }).copyPositions())).toEqual([
      0, 0, 0, 3, 0, 0, 3, 0, 3, 3, 0, 6, 3, 0, 9,
    ]);
    const loop = [0, 0, 0, 4, 0, 0, 4, 0, 4, 0, 0, 4];
    expect(Array.from(ParticleShape3D.fromPath(loop, { count: 4, closed: true }).copyPositions())).toEqual(loop);
    expect(Array.from(ParticleShape3D.fromPath([2, 3, 4, 2, 3, 4], { count: 2 }).copyPositions())).toEqual([2, 3, 4, 2, 3, 4]);
    expect(ParticleShape3D.fromPath([], { count: 10 }).count).toBe(0);
  });

  test('rejects malformed, overflowing and wrong-dimensional snapshots', () => {
    expect(() => new ParticleShape3D([0, 1])).toThrow(RangeError);
    expect(() => new ParticleShape3D([NaN, 0, 0])).toThrow(RangeError);
    expect(() => new ParticleShape3D([1e100, 0, 0])).toThrow(RangeError);
    expect(() => new ParticleShape3D([0, 0, 0], [1.5])).toThrow(RangeError);
    expect(() => new ParticleShape3D([0, 0, 0], [0xffffffff + 1])).toThrow(RangeError);
    expect(() => new ParticleShape3D([0, 0, 0], [], [])).toThrow(RangeError);
    expect(() => new ParticleShape3D([]).getZ(0)).toThrow(RangeError);
    expect(() => ParticleShape3D.fromJSON({ version: 1, dimension: 2, positions: [], colors: [] })).toThrow(TypeError);
    expect(() => ParticleShape3D.fromSphere(1, { count: 2, seed: -1 })).toThrow(RangeError);
  });
});

describe('ParticleShape3D independent primitive distribution references', () => {
  test('sphere surface and volume agree with analytic radial and angular moments', () => {
    const surface = ParticleShape3D.fromSphere(2, { count: 20000, seed: 11 });
    const volume = ParticleShape3D.fromSphere(2, { count: 20000, seed: 11, mode: 'volume' });
    expect(mean(surface, (x, y, z) => x * x + y * y + z * z)).toBeCloseTo(4, 5);
    expect(mean(surface, (_x, y) => y * y)).toBeCloseTo(4 / 3, 1);
    expect(mean(surface, x => x)).toBeCloseTo(0, 1);
    expect(mean(volume, (x, y, z) => x * x + y * y + z * z)).toBeCloseTo((3 * 4) / 5, 1);
    expect(mean(volume, (x, y, z) => (Math.hypot(x, y, z) < 1 ? 1 : 0))).toBeCloseTo(1 / 8, 2);
    expect(surface.copyPositions()).toEqual(ParticleShape3D.fromSphere(2, { count: 20000, seed: 11 }).copyPositions());
    expect(surface.hasNormals).toBe(true);
    expect(volume.hasNormals).toBe(false);
  });

  test('box surfaces weight face areas and volume has the independent rectangular moments', () => {
    const surface = ParticleShape3D.fromBox({ x: 2, y: 4, z: 6 }, { count: 20000, seed: 4 });
    expect(mean(surface, x => (Math.abs(x) === 1 ? 1 : 0))).toBeCloseTo(24 / 44, 2);
    expect(mean(surface, (_x, y) => (Math.abs(y) === 2 ? 1 : 0))).toBeCloseTo(12 / 44, 2);
    expect(mean(surface, (_x, _y, z) => (Math.abs(z) === 3 ? 1 : 0))).toBeCloseTo(8 / 44, 2);
    const volume = ParticleShape3D.fromBox({ x: 2, y: 4, z: 6 }, { count: 20000, seed: 5, mode: 'volume' });
    expect(mean(volume, (_x, _y, z) => z * z)).toBeCloseTo(36 / 12, 1);
  });

  test('closed cylinder and cone distinguish their caps, lateral surface and volume distributions', () => {
    const cylinder = ParticleShape3D.fromCylinder(2, 3, { count: 20000, seed: 7 });
    expect(mean(cylinder, (_x, y) => (Math.abs(y) < 1.5 ? 1 : 0))).toBeCloseTo(3 / 5, 2);
    const cylinderVolume = ParticleShape3D.fromCylinder(2, 3, { count: 20000, seed: 8, mode: 'volume' });
    expect(mean(cylinderVolume, (x, _y, z) => x * x + z * z)).toBeCloseTo(2, 1);
    expect(mean(cylinderVolume, (_x, y) => y * y)).toBeCloseTo(9 / 12, 1);
    const cone = ParticleShape3D.fromCone(3, 4, { count: 20000, seed: 9 });
    expect(mean(cone, (_x, y) => (y !== -2 ? 1 : 0))).toBeCloseTo(5 / 8, 2);
    const coneVolume = ParticleShape3D.fromCone(3, 4, { count: 20000, seed: 10, mode: 'volume' });
    expect(mean(coneVolume, (_x, y) => y)).toBeCloseTo(-1, 1);
    expect(mean(coneVolume, (x, _y, z) => x * x + z * z)).toBeCloseTo(2.7, 1);
  });

  test('capsule surface respects cylinder/cap area and disc covers area rather than radius uniformly', () => {
    const capsule = ParticleShape3D.fromCapsule(2, 3, { count: 20000, seed: 12 });
    const sideProbability = 12 / 28;
    const sideError = Math.abs(mean(capsule, (_x, y) => (Math.abs(y) <= 1.5 ? 1 : 0)) - sideProbability);
    expect(sideError).toBeLessThan(5 * Math.sqrt((sideProbability * (1 - sideProbability)) / capsule.count));
    expect(mean(capsule, (x, y, z) => Math.hypot(x, Math.max(0, Math.abs(y) - 1.5), z))).toBeCloseTo(2, 5);
    const volume = ParticleShape3D.fromCapsule(2, 3, { count: 20000, seed: 13, mode: 'volume' });
    expect(mean(volume, (x, y, z) => (Math.hypot(x, Math.max(0, Math.abs(y) - 1.5), z) <= 2.000001 ? 1 : 0))).toBe(1);
    const disc = ParticleShape3D.fromDisc(3, { count: 20000, seed: 14 });
    expect(mean(disc, (x, _y, z) => x * x + z * z)).toBeCloseTo(4.5, 1);
    expect(mean(disc, (_x, y) => Math.abs(y))).toBe(0);
  });
});

describe('ParticleShape3D native mesh and transformed surface sampling', () => {
  test('triangle barycentrics reproduce the analytic centroid and never leave the surface', () => {
    const shape = ParticleShape3D.fromTriangles([1, 2, 3, 5, 2, 3, 1, 8, 3], { count: 20000, seed: 17 });
    expect(mean(shape, x => x)).toBeCloseTo(7 / 3, 1);
    expect(mean(shape, (_x, y) => y)).toBeCloseTo(4, 1);
    expect(mean(shape, (_x, _y, z) => z)).toBe(3);
    expect(mean(shape, (x, y) => (x >= 1 && y >= 2 && (x - 1) / 4 + (y - 2) / 6 <= 1.000001 ? 1 : 0))).toBe(1);
  });

  test('nonuniform mirrored transforms weight output-space area rather than original triangle count', () => {
    const transform = new Transform3D().setScale(-8, 2, 1).getLocalMatrix();
    const shape = ParticleShape3D.fromTriangles([0, 0, 0, 1, 0, 0, 0, 1, 0, 10, 0, 0, 10, 1, 0, 10, 0, 1], {
      count: 30000,
      seed: 18,
      indices: [0, 0, 0, 0, 1, 2, 3, 4, 5],
      transform,
    });
    expect(mean(shape, x => (x > -40 ? 1 : 0))).toBeCloseTo(8 / 9, 2);
    const filtered = ParticleShape3D.fromTriangles([0, 0, 0, 1, 0, 0, 0, 1, 0, 10, 0, 0, 10, 1, 0, 10, 0, 1], {
      count: 10,
      seed: 18,
      triangleWeights: [0, 1],
    });
    expect(mean(filtered, x => x)).toBe(10);
  });

  test('authored normals follow inverse transpose while flat normals follow transformed winding', () => {
    const transform = new Transform3D().setScale(-2, 3, 4).setRotationEuler(0.7).getLocalMatrix();
    const vertices = [1, 0, 0, 0, 1, 0, 0, 0, 1];
    const smooth = ParticleShape3D.fromTriangles(vertices, { count: 1, transform, vertexNormals: [1, 1, 1, 1, 1, 1, 1, 1, 1] });
    const flat = ParticleShape3D.fromTriangles(vertices, { count: 1, transform });
    const expected = new Vector3(
      -0.5 * Math.cos(0.7) + 0.25 * Math.sin(0.7),
      1 / 3,
      0.5 * Math.sin(0.7) + 0.25 * Math.cos(0.7),
    ).normalize();
    expect(smooth.getNormal(0).distanceTo(expected)).toBeLessThan(1e-6);
    expect(flat.getNormal(0).distanceTo(expected.multiplyScalar(-1))).toBeLessThan(1e-6);
  });

  test('native custom-stride geometry and mesh transforms snapshot dynamic data and linear appearance', () => {
    const source = geometry(16);
    const material = new Material3D({ color: 0xffffff, opacity: 0.5 });
    const mesh = new Mesh3D(source, material);
    const parent = new Node3D();
    parent.transform.setPosition(10, 20, 30);
    parent.addChild(mesh);
    mesh.transform.setScale(-2, 3, 1);
    const shape = ParticleShape3D.fromMesh(mesh, { count: 100, seed: 19 });
    expect(shape.minX).toBeGreaterThanOrEqual(6);
    expect(shape.maxX).toBeLessThanOrEqual(10);
    expect(shape.minY).toBeGreaterThanOrEqual(20);
    expect(shape.maxY).toBeLessThanOrEqual(26);
    expect(shape.getZ(0)).toBe(30);
    expect(shape.getColor(0)).toBe(0x4000ffbc);
    const before = shape.copyPositions();

    for (let offset = 0; offset < source.vertices.length; offset += 16) {
      source.vertices[offset + 2] = 5;
    }

    source.update();
    expect(ParticleShape3D.fromMesh(mesh, { count: 100, seed: 19 }).getZ(0)).toBe(35);
    expect(ParticleShape3D.fromMesh(mesh, { count: 100, seed: 19, space: 'local' }).getZ(0)).toBe(5);
    source.destroy();
    parent.destroy();
    material.destroy();
    expect(shape.copyPositions()).toEqual(before);
    expect(() => ParticleShape3D.fromGeometry(source, { count: 2 })).toThrow();
  });

  test('empty and degenerate surfaces remain bounded and invalid indices/transforms fail explicitly', () => {
    expect(ParticleShape3D.fromTriangles([], { count: 100 }).count).toBe(0);
    expect(ParticleShape3D.fromTriangles([1, 1, 1, 1, 1, 1, 1, 1, 1], { count: 100 }).count).toBe(0);
    expect(() => ParticleShape3D.fromTriangles([0, 0, 0], { count: 1, indices: [0, 0, 1] })).toThrow(RangeError);
    expect(() => ParticleShape3D.fromTriangles([0, 0, 0], { count: 1, indices: [0, 0] })).toThrow(RangeError);
    expect(() => ParticleShape3D.fromTriangles([0, 0, 0, 1, 0, 0, 0, 1, 0], { count: 1, triangleWeights: [-1] })).toThrow(RangeError);
    expect(() => ParticleShape3D.fromTriangles([0, 0, 0], { count: 1, transform: new Matrix4().makePerspective(1, 1, 0.1, 10) })).toThrow(
      RangeError,
    );
  });
});
