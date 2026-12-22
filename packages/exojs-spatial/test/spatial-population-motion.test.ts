import { describe, expect, it } from 'vitest';

import { Camera3D } from '#Camera3D';
import { createBox3D } from '#geometryPrimitives';
import { InstancedMesh3D } from '#InstancedMesh3D';
import { Material3D } from '#Material3D';
import { Box3 } from '#math/Box3';
import { Matrix4 } from '#math/Matrix4';
import { Ray3 } from '#math/Ray3';
import { Sphere3 } from '#math/Sphere3';
import { Vector3 } from '#math/Vector3';
import { Node3D } from '#Node3D';
import { PbrMaterial3D } from '#pbr/PbrMaterial3D';
import { createSpatialShaderSources } from '#rendering/spatialShaderSources';
import { SpatialRaycaster } from '#SpatialRaycaster';
import { SpatialShader } from '#SpatialShader';
import { InstanceFlag } from '#spatialTypes';

const build = (count = 1500, frustumCulling = true) => {
  const root = new Node3D();
  const mesh = new InstancedMesh3D(createBox3D(0.5, 0.7, 0.4), new Material3D(), { initialCapacity: count, frustumCulling });
  root.addChild(mesh);

  for (let slot = 0; slot < count; slot++) {
    mesh.add({
      position: { x: (slot % 50) - 25, y: Math.floor(slot / 50) - 15, z: slot % 3 },
      scale: { x: 1 + (slot % 4) * 0.2, y: 1, z: 1 },
    });
  }

  mesh._syncRecords();

  return { root, mesh };
};

const move = (root: Node3D): void => {
  root.setPosition(3, -2, 1).setRotationEuler(0.6, 0.3).setScale(1, 1.4, 0.7);
};

describe('population motion', () => {
  it('keeps records and their version while a parent moves', () => {
    const { root, mesh } = build();
    root.setPosition(1, 0, 0);
    const records = mesh._records.slice();
    const { recordVersion, dataVersion } = mesh;
    expect(mesh._population).not.toBeNull();
    move(root);
    expect(mesh._records).toEqual(records);
    expect(mesh.recordVersion).toBe(recordVersion);
    expect(mesh.dataVersion).toBeGreaterThan(dataVersion);
  });

  it('reads the same matrices, spheres, visibility and picks as complete world records', () => {
    const moved = build();
    const reference = build();
    const actual = new Matrix4();
    const expected = new Matrix4();
    const sphere = new Sphere3();
    const expectedSphere = new Sphere3();
    const camera = new Camera3D({ position: { x: 0, y: 0, z: 9 }, near: 0.1, far: 12 });
    camera.sync('webgl2', 1);

    for (const { root } of [moved, reference]) {
      move(root);
    }

    reference.mesh.syncWorldData();
    moved.mesh._syncRecords();
    // An edit after parent motion must land in the space the records are kept in.
    moved.mesh.setPositionFast(7, 1, 2, 3);
    reference.mesh.setPositionFast(7, 1, 2, 3);

    for (let slot = 0; slot < moved.mesh.count; slot++) {
      moved.mesh.getInstanceWorldMatrix(slot, actual);
      reference.mesh.getInstanceWorldMatrix(slot, expected);

      for (let index = 0; index < 16; index++) {
        expect(actual.elements[index]).toBeCloseTo(expected.elements[index]!, 4);
      }

      moved.mesh.getInstanceWorldSphere(slot, sphere);
      reference.mesh.getInstanceWorldSphere(slot, expectedSphere);
      expect(sphere.radius).toBeCloseTo(expectedSphere.radius, 5);
      expect(sphere.center.distanceTo(expectedSphere.center)).toBeLessThan(1e-4);
    }

    const visible = moved.mesh.prepareVisibility(camera);
    const selected = new Set(moved.mesh.orderIndices.subarray(0, visible));
    expect(visible).toBeLessThan(moved.mesh.count);

    // Every instance whose center is inside the frustum must survive local-space culling.
    for (let slot = 0; slot < moved.mesh.count; slot++) {
      const { center } = reference.mesh.getInstanceWorldSphere(slot, expectedSphere);

      if (
        camera.frustum.planes.every(
          plane => plane.normal.x * center.x + plane.normal.y * center.y + plane.normal.z * center.z + plane.constant >= 0,
        )
      ) {
        expect(selected.has(slot)).toBe(true);
      }
    }

    const ray = new Ray3(new Vector3(0.3, 0.2, 20), new Vector3(0, 0, -1));
    const caster = new SpatialRaycaster();
    const hit = caster.cast(moved.root, ray);
    const expectedHit = caster.cast(reference.root, ray);
    expect(hit?.instanceSlot).toBe(expectedHit!.instanceSlot);
    expect(hit?.distance).toBeCloseTo(expectedHit!.distance, 4);
    expect(moved.mesh._population).not.toBeNull();
    expect(reference.mesh._population).toBeNull();
  });

  it('matches world bounds, depth and determinants without leaving local space', () => {
    const moved = build();
    const reference = build();
    const camera = new Camera3D({ position: { x: 0, y: 0, z: 9 } });
    move(moved.root);
    move(reference.root);
    reference.mesh.syncWorldData();
    const actual = moved.mesh.getWorldBounds(new Box3());
    const expected = reference.mesh.getWorldBounds(new Box3());
    expect(actual.min.distanceTo(expected.min)).toBeLessThan(1e-3);
    expect(actual.max.distanceTo(expected.max)).toBeLessThan(1e-3);
    expect(moved.mesh.getDepth(42, camera)).toBeCloseTo(reference.mesh.getDepth(42, camera), 4);
    expect(moved.mesh.getDeterminant(42)).toBeCloseTo(reference.mesh.getDeterminant(42), 4);
    expect(moved.mesh._population).not.toBeNull();
  });

  it('selects exactly the world-space visibility under rotation and uniform scale', () => {
    const moved = build();
    const reference = build();
    const camera = new Camera3D({ position: { x: 0, y: 0, z: 9 }, near: 0.1, far: 12 });
    camera.sync('webgl2', 1);

    const select = ({ root, mesh }: ReturnType<typeof build>, world: boolean): number[] => {
      root.setPosition(3, -2, 1).setRotationEuler(0.6, 0.3).setScale(1.3);

      if (world) {
        mesh.syncWorldData();
      }

      const visible = mesh.prepareVisibility(camera);
      expect(mesh._population === null).toBe(world);

      return Array.from(mesh.orderIndices.subarray(0, visible)).sort((a, b) => a - b);
    };

    expect(select(moved, false)).toEqual(select(reference, true));
  });

  it('keeps camera-facing quads in world space unless the parent scales uniformly', () => {
    const { root, mesh } = build();
    mesh.setMaterialMeta(0, 0, InstanceFlag.BillboardSpherical);
    root.setPosition(1, 0, 0).setRotationEuler(0.4);
    mesh._syncRecords();
    expect(mesh._population).not.toBeNull();
    root.setScale(10, 1, 1);
    mesh._syncRecords();
    expect(mesh._population).toBeNull();
    mesh.setMaterialMeta(0, 0, 0);
    root.setScale(10, 1, 2);
    mesh._syncRecords();
    expect(mesh._population).not.toBeNull();
    // Becoming camera-facing afterwards must leave local space as well.
    mesh.setMaterialMeta(0, 0, InstanceFlag.BillboardSpherical);
    mesh._syncRecords();
    expect(mesh._population).toBeNull();
  });

  it('never moves a retained instanceData array into local space', () => {
    const { root, mesh } = build();
    const data = mesh.instanceData;
    root.setPosition(5, 0, 0);
    mesh._syncRecords();
    expect(mesh._population).toBeNull();
    expect(data[3]).toBe(-20);
  });

  it.each([
    ['an oversized position', (mesh: InstancedMesh3D) => mesh.setPositionFast(700, 1e37, 0, 0)],
    ['an oversized matrix', (mesh: InstancedMesh3D) => mesh.setTransform(700, { x: 0, y: 0, z: 0 }, undefined, { x: 1e37, y: 1, z: 1 })],
  ])('rejects %s like complete world records do, and recovers after a correction', (_, edit) => {
    const { root, mesh } = build();
    root.setScale(100);
    mesh._syncRecords();
    expect(mesh._population).not.toBeNull();
    // Representable locally, but not once scaled by the parent.
    edit(mesh);
    expect(() => mesh._syncRecords()).toThrow(RangeError);
    expect(() => mesh._syncRecords()).toThrow(RangeError);
    mesh.setTransform(700, { x: 1, y: 0, z: 0 });
    mesh._syncRecords();
    expect(mesh._population).toBeNull();
    expect(mesh._records[3]).toBe(-2500);
    expect(mesh._records[700 * 24 + 3]).toBe(100);
    expect(mesh._records[1499 * 24 + 3]).toBe(2400);
  });

  it('rejects a parent scale that overflows existing records', () => {
    const { root, mesh } = build();
    mesh.setPositionFast(700, 1e25, 0, 0);
    root.setScale(10);
    mesh._syncRecords();
    expect(mesh._population).toBeNull();
    expect(mesh._records[700 * 24 + 3]! / 1e26).toBeCloseTo(1, 6);
    root.setScale(1e14);
    expect(() => mesh._syncRecords()).toThrow(RangeError);
  });

  it('keeps every composition of accepted extremes finite', () => {
    const { root, mesh } = build();
    mesh.setPositionFast(700, 9e19, 0, 0);
    root.setScale(5e14);
    mesh._syncRecords();
    expect(mesh._population).not.toBeNull();
    expect(Math.fround(mesh._population![0]! * mesh._records[700 * 24 + 3]!)).toBeLessThan(Infinity);
    expect(mesh.getInstanceWorldMatrix(700, new Matrix4()).elements.every(Number.isFinite)).toBe(true);
    root.setScale(2e15);
    mesh._syncRecords();
    expect(mesh._population).toBeNull();
  });

  it('gives authored vertex stages without population support complete world records', () => {
    const { root, mesh } = build();
    const composing = new SpatialShader(createSpatialShaderSources());
    const authored = new SpatialShader({ vertex: 'void main() {}', fragment: 'void main() {}', gpu: '@vertex fn vertexMain() {}' });
    root.setPosition(5, 0, 0);
    mesh.material.shader = composing;
    mesh._syncRecords();
    expect(mesh._population).not.toBeNull();
    mesh.material.shader = authored;
    mesh._syncRecords();
    expect(mesh._population).toBeNull();
    expect(mesh._records[3]).toBe(-20);
    root.setPosition(6, 0, 0);
    mesh._syncRecords();
    expect(mesh._records[3]).toBe(-19);
    mesh.material.shader = null;
    root.setPosition(7, 0, 0);
    mesh._syncRecords();
    expect(mesh._population).not.toBeNull();
    expect(new PbrMaterial3D().shader?._composesPopulation).toBe(true);
  });

  it('uses local space again after explicit bounds are removed', () => {
    const { root, mesh } = build();
    root.setPosition(1, 0, 0);
    mesh._syncRecords();
    mesh.setInstanceWorldBounds(0, new Box3({ x: -90, y: -1, z: -1 }, { x: -88, y: 1, z: 1 }));
    expect(mesh.getInstanceWorldSphere(0, new Sphere3()).center.x).toBe(-89);
    expect(mesh._population).toBeNull();
    mesh.setInstanceWorldBounds(0, null);
    root.setPosition(2, 0, 0);
    mesh._syncRecords();
    expect(mesh._population).not.toBeNull();
    expect(mesh.getInstanceWorldSphere(0, new Sphere3()).center.x).toBe(-23);
  });

  it('returns to world records for good once they are read', () => {
    const { root, mesh } = build();
    root.setPosition(2, 0, 0);
    mesh._syncRecords();
    expect(mesh._population).not.toBeNull();
    expect(mesh.instanceData[3]).toBe(-23);
    root.setPosition(3, 0, 0);
    mesh._syncRecords();
    expect(mesh._population).toBeNull();
    expect(mesh._records[3]).toBe(-22);
  });

  it.each([
    ['a reflection', (root: Node3D) => root.setScale(-1, 1, 1)],
    ['a collapsed parent', (root: Node3D) => root.setPosition(0, 0, 0).setScale(0)],
    ['a collapsed axis', (root: Node3D) => root.setScale(1, 0, 1)],
    ['a distant parent', (root: Node3D) => root.setPosition(-1e7, 0, 0)],
  ])('keeps world records for %s', (_, change) => {
    const { root, mesh } = build();
    root.setPosition(1, 0, 0);
    mesh._syncRecords();
    expect(mesh._population).not.toBeNull();
    change(root);
    mesh._syncRecords();
    expect(mesh._population).toBeNull();
  });

  it('keeps world records for small, sorted and explicitly bounded populations', () => {
    const small = build(100);
    const sorted = build();
    const bounded = build();

    for (const { root, mesh } of [small, sorted, bounded]) {
      root.setPosition(1, 0, 0);
      mesh._syncRecords();
    }

    expect(small.mesh._population).toBeNull();
    sorted.mesh.material.transparency = 'sorted';
    sorted.mesh._syncRecords();
    expect(sorted.mesh._population).toBeNull();
    bounded.mesh.setInstanceWorldBounds(0, bounded.mesh.getWorldBounds(new Box3()));
    bounded.mesh._syncRecords();
    expect(bounded.mesh._population).toBeNull();
  });
});
