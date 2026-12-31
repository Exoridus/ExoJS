import { Matrix4 } from '@codexo/exojs/math';
import { Sphere3 } from '@codexo/exojs/math';
import { describe, expect, test } from 'vitest';

import { Camera3D } from '#rendering/3d/Camera3D';
import { DirtyRangeTracker } from '#rendering/3d/DirtyRangeTracker';
import { createBox3D } from '#rendering/3d/geometryPrimitives';
import { INSTANCE_FLOATS, InstancedMesh3D } from '#rendering/3d/InstancedMesh3D';
import { Material3D } from '#rendering/3d/Material3D';
import { Node3D } from '#rendering/3d/Node3D';

const origin = { x: 0, y: 0, z: 0 };

describe('persistent spatial population storage', () => {
  test.each([0, 1, 2, 16, 32, 63, 64, 65, 127, 128, 129, 1000])('pads native rows for capacity %s', capacity => {
    const mesh = new InstancedMesh3D(createBox3D(), undefined, { initialCapacity: capacity });
    expect(mesh.instanceData.length % (64 * INSTANCE_FLOATS)).toBe(0);
    expect(mesh.instanceData.length).toBeGreaterThanOrEqual(capacity * INSTANCE_FLOATS);

    for (let index = 0; index < capacity; index++) {
      mesh.add({ position: { x: index, y: 0, z: 0 } });
    }

    expect(mesh.activeCount).toBe(capacity);
    expect(mesh.instanceData.every(Number.isFinite)).toBe(true);
    mesh.destroy();
  });

  test('stable slots survive removals and growth with distinct user identities', () => {
    const mesh = new InstancedMesh3D(createBox3D(), undefined, { maxCapacity: 65 });
    const a = mesh.add({ position: origin });
    const b = mesh.add({ position: { x: 5, y: 0, z: 0 } });
    const oldId = mesh.getUserId(a);
    mesh.remove(a);
    const replacement = mesh.add({ position: { x: 9, y: 0, z: 0 } });
    expect(replacement).toBe(a);
    expect(mesh.getUserId(replacement)).not.toBe(oldId);
    expect(b).toBe(1);

    for (let index = 2; index < 65; index++) {
      mesh.add({ position: origin });
    }

    expect(mesh.capacity).toBe(65);
    expect(mesh.instanceData[b * INSTANCE_FLOATS + 3]).toBe(5);
    expect(() => mesh.add({ position: origin })).toThrow();
    expect(mesh.activeCount).toBe(65);
  });

  test('invalid additions and edits do not mutate a population', () => {
    const mesh = new InstancedMesh3D(createBox3D());
    const slot = mesh.add({ position: origin });
    const before = mesh.instanceData.slice();
    expect(() => mesh.add({ position: { x: Infinity, y: 0, z: 0 } })).toThrow();
    expect(() => mesh.setPositionFast(slot, 1e100, 0, 0)).toThrow();
    expect(() => mesh.setMatrix(slot, new Matrix4().makePerspective(1, 1, 0.1, 100))).toThrow();
    expect(mesh.instanceData).toEqual(before);
    expect(mesh.activeCount).toBe(1);
    mesh.destroy();
    expect(() => mesh.reserve(100)).toThrow();
    expect(() => mesh.clear()).toThrow();
  });

  test('camera movement does not dirty unchanged world instances', () => {
    const mesh = new InstancedMesh3D(createBox3D());
    mesh.add({ position: origin });
    mesh.syncWorldData();
    mesh.dirtyTracker.consume(mesh.count);
    const version = mesh.dataVersion;
    const camera = new Camera3D();
    camera.position.set(0, 0, 10);
    camera.setTarget(0, 0, 0);
    camera.sync();
    mesh.prepareVisibility(camera);
    camera.position.x = 2;
    camera.setTarget(0, 0, 0);
    camera.sync();
    mesh.prepareVisibility(camera);
    expect(mesh.dataVersion).toBe(version);
    expect(mesh.dirtyTracker.hasDirty).toBe(false);
  });

  test('instance frustum culling matches the public sphere test and shadow preparation keeps off-camera casters', () => {
    const mesh = new InstancedMesh3D(createBox3D());
    const reference = new Sphere3();

    for (let index = 0; index < 400; index++) {
      mesh.add({ position: { x: ((index * 37) % 61) - 30, y: ((index * 11) % 23) - 11, z: ((index * 53) % 71) - 60 } });
    }

    const camera = new Camera3D();
    camera.position.set(3, 2, 12);
    camera.setTarget(0, 0, -10);
    camera.sync();
    const visible = mesh.prepareVisibility(camera);
    const expected: number[] = [];

    for (let slot = 0; slot < mesh.count; slot++) {
      if (camera.frustum.intersectsSphere(mesh.getInstanceWorldSphere(slot, reference))) {
        expected.push(slot);
      }
    }

    expect(visible).toBeGreaterThan(0);
    expect(visible).toBeLessThan(mesh.count);
    expect(Array.from(mesh.orderIndices.subarray(0, visible))).toEqual(expected);
    expect(mesh.prepareVisibility(camera, true)).toBe(mesh.count);
  });

  test('a sparse update retains one record while hierarchy motion updates every world position', () => {
    const root = new Node3D();
    const mesh = new InstancedMesh3D(createBox3D());
    root.addChild(mesh);

    for (let index = 0; index < 200; index++) {
      mesh.add({ position: { x: index, y: 0, z: 0 } });
    }

    mesh.syncWorldData();
    mesh.dirtyTracker.consume(mesh.count);
    mesh.setPositionFast(70, 99, 3, 4);
    mesh.syncWorldData();
    const ranges = mesh.dirtyTracker.consume(mesh.count);
    expect(ranges.count).toBe(1);
    expect(ranges.ranges[0]).toEqual({ start: 70, count: 1 });
    root.position.x = 10;
    expect(mesh.instanceData[3]).toBe(10);
    expect(mesh.instanceData[70 * INSTANCE_FLOATS + 3]).toBe(109);
  });

  test('two sparse edits across native texture rows preserve exact records and storage padding', () => {
    const geometry = createBox3D();
    const mesh = new InstancedMesh3D(geometry);

    try {
      for (let index = 0; index < 256; index++) {
        mesh.add({ position: { x: index, y: 0, z: 0 } });
      }

      const data = mesh.instanceData;
      mesh.dirtyTracker.consume(mesh.count);
      mesh.setPositionFast(70, 99, 3, 4);
      mesh.setPositionFast(200, 201, 5, 6);
      mesh.syncWorldData();
      const dirty = mesh.dirtyTracker.consume(mesh.count);
      expect(dirty.count).toBe(2);
      expect(dirty.ranges.slice(0, dirty.count)).toEqual([
        { start: 70, count: 1 },
        { start: 200, count: 1 },
      ]);
      expect(mesh.instanceData).toBe(data);
      expect(data.length % (64 * INSTANCE_FLOATS)).toBe(0);
      expect(mesh.dirtyTracker.hasDirty).toBe(false);
    } finally {
      mesh.destroy();
      geometry.destroy();
    }
  });

  test.each([1000, 10_000])('one-percent sparse changes retain exact ranges for %s instances', count => {
    const geometry = createBox3D();
    const mesh = new InstancedMesh3D(geometry);

    try {
      for (let index = 0; index < count; index++) {
        mesh.add({ position: { x: index, y: 0, z: 0 } });
      }

      mesh.syncWorldData();
      mesh.dirtyTracker.consume(mesh.count);
      const expected = [];

      for (let slot = 33; slot < count; slot += 100) {
        mesh.setPositionFast(slot, slot, 1, 2);
        expected.push({ start: slot, count: 1 });
      }

      mesh.syncWorldData();
      const dirty = mesh.dirtyTracker.consume(mesh.count);
      expect(dirty.count).toBe(count / 100);
      expect(dirty.ranges.slice(0, dirty.count)).toEqual(expected);
    } finally {
      mesh.destroy();
      geometry.destroy();
    }
  });

  test('fragmentation above the bounded 256-run budget preserves every change in a covering span', () => {
    const geometry = createBox3D();
    const mesh = new InstancedMesh3D(geometry);

    try {
      for (let slot = 0; slot < 1024; slot++) {
        mesh.add({ position: origin });
      }

      mesh.syncWorldData();
      mesh.dirtyTracker.consume(mesh.count);

      for (let slot = 0; slot <= 512; slot += 2) {
        mesh.setPositionFast(slot, slot, 1, 2);
      }

      mesh.syncWorldData();
      const dirty = mesh.dirtyTracker.consume(mesh.count);
      expect(dirty.count).toBe(1);
      expect(dirty.ranges[0]).toEqual({ start: 0, count: 513 });
      expect(mesh.dirtyTracker.hasDirty).toBe(false);
    } finally {
      mesh.destroy();
      geometry.destroy();
    }
  });

  test('material edits propagate inherited fields and preserve explicit overrides', () => {
    const material = new Material3D({ color: 0xff0000 });
    const mesh = new InstancedMesh3D(createBox3D(), material);
    const inherited = mesh.add({ position: origin });
    const explicit = mesh.add({ position: origin, color: [0, 0, 1, 0.5], emissive: 3 });
    mesh.syncWorldData();
    material.color = 0x00ff00;
    material.emissive = 2;
    expect(Array.from(mesh.instanceData.slice(inherited * 24 + 12, inherited * 24 + 16))).toEqual([0, 1, 0, 1]);
    expect(Array.from(mesh.instanceData.slice(explicit * 24 + 12, explicit * 24 + 16))).toEqual([0, 0, 1, 0.5]);
    expect(mesh.instanceData[22]).toBe(2);
    expect(mesh.instanceData[46]).toBe(3);
    mesh.destroy();
    expect(material.destroyed).toBe(false);
    const owned = new InstancedMesh3D(createBox3D());
    const defaultMaterial = owned.material;
    owned.destroy();
    expect(defaultMaterial.destroyed).toBe(true);
  });

  test('dirty-consumption epoch detects another renderer consuming an earlier edit', () => {
    const dirty = new DirtyRangeTracker();
    dirty.markAll(129);
    const start = dirty.consumptionVersion;
    dirty.consume(129);
    expect(dirty.consumptionVersion).toBe(start + 1);
    const epoch = dirty.consumptionVersion;
    dirty.markSlot(128);
    expect(dirty.consumptionVersion).toBe(epoch);
    dirty.consume(129);
    expect(dirty.consumptionVersion).toBe(epoch + 1);
    dirty.consume(129);
    expect(dirty.consumptionVersion).toBe(epoch + 1);
  });
});
