import { describe, expect, test, vi } from 'vitest';

import { createBox3D } from '#geometryPrimitives';
import { InstancedMesh3D } from '#InstancedMesh3D';
import { Matrix4 } from '#math/Matrix4';
import { Node3D } from '#Node3D';

describe('spatial execution storage boundaries', () => {
  test('only casting billboards make the shadow selection camera-dependent', () => {
    const population = new InstancedMesh3D(createBox3D());
    const fixed = population.add({ position: { x: 0, y: 0, z: 0 }, flags: 32 });
    const billboard = population.add({ position: { x: 1, y: 0, z: 0 }, flags: 1 });
    expect(population.castShadow).toBe(true);
    expect(population.cameraDependent).toBe(false);
    population.setMaterialMeta(billboard, 0, 33);
    expect(population.cameraDependent).toBe(true);
    population.remove(billboard);
    expect(population.cameraDependent).toBe(false);
    population.add({ position: { x: 1, y: 0, z: 0 }, flags: 1 });
    expect(population.cameraDependent).toBe(false);
    population.remove(fixed);
    expect(population.castShadow).toBe(false);
    population.clear();
    population.add({ position: { x: 0, y: 0, z: 0 } });
    expect(population.castShadow).toBe(true);
    population.material.castShadow = false;
    expect(population.castShadow).toBe(false);
    population.destroy();
  });
  test('execution selection validates untyped requests and invalidates on-demand preparation', () => {
    const population = new InstancedMesh3D(createBox3D());
    const before = population.contentVersion;
    population.visibility = 'cpu';
    expect(population.contentVersion).toBeGreaterThan(before);
    expect(() => {
      population.visibility = 'unknown' as 'cpu';
    }).toThrow(RangeError);
    expect(population.visibility).toBe('cpu');
    population.destroy();
  });
  test('membership-only removals preserve the record upload revision', () => {
    const population = new InstancedMesh3D(createBox3D());
    population.add({ position: { x: 0, y: 0, z: 0 } });
    population.add({ position: { x: 1, y: 0, z: 0 } });
    const records = population.recordVersion;
    const visibility = population.dataVersion;
    population.remove(0);
    expect(population.dataVersion).toBeGreaterThan(visibility);
    expect(population.recordVersion).toBe(records);
    population.setPositionFast(1, 2, 0, 0);
    expect(population.recordVersion).toBeGreaterThan(records);
    const moved = population.recordVersion;
    population.clear();
    expect(population.recordVersion).toBe(moved);
    population.add({ position: { x: 0, y: 0, z: 0 } });
    expect(population.recordVersion).toBeGreaterThan(moved);
    population.destroy();
  });
  test('compiled identity groups accept world rows without repeating affine reconciliation', () => {
    const population = new InstancedMesh3D(createBox3D());
    const slot = population.add({ position: { x: 0, y: 0, z: 0 } });
    const world = new Matrix4().compose({ x: 4, y: 5, z: 6 }, { x: 0, y: 0.6, z: 0, w: 0.8 }, { x: -2, y: 3, z: 4 });
    population._setPreparedMatrix(slot, world);
    const version = population.dataVersion;
    const actual = population.getInstanceWorldMatrix(slot, new Matrix4());

    for (let component = 0; component < 16; component++) {
      expect(actual.elements[component]).toBeCloseTo(world.elements[component]!, 5);
    }

    expect(population.dataVersion).toBe(version);
    population.setPosition(1, 0, 0);
    expect(population.getInstanceWorldMatrix(slot, new Matrix4()).elements[12]).toBe(5);
    const before = population.instanceData.slice();
    const invalid = new Matrix4();
    invalid.elements[0] = Infinity;
    expect(() => population._setPreparedMatrix(slot, invalid)).toThrow();
    expect(population.instanceData).toEqual(before);
    population.destroy();
  });

  test('membership identity changes only for admission, removal and clear', () => {
    const population = new InstancedMesh3D(createBox3D(), undefined, { maxCapacity: 65 });
    const initial = population.membershipVersion;
    const slot = population.add({ position: { x: 0, y: 0, z: 0 } });
    expect(population.membershipVersion).toBeGreaterThan(initial);
    const admitted = population.membershipVersion;
    population.setPositionFast(slot, 3, 2, 1);
    population.setColor(slot, 1, 0, 0);
    population.syncWorldData();
    expect(population.membershipVersion).toBe(admitted);
    population.reserve(65);
    expect(population.activeData.byteLength % 4).toBe(0);
    expect(population.activeData[slot]).toBe(1);
    population.remove(slot);
    expect(population.activeData[slot]).toBe(0);
    expect(population.membershipVersion).toBeGreaterThan(admitted);
    const removed = population.membershipVersion;
    expect(population.remove(slot)).toBe(false);
    expect(population.membershipVersion).toBe(removed);
    population.add({ position: { x: 1, y: 2, z: 3 } });
    const reused = population.membershipVersion;
    population.clear();
    expect(population.membershipVersion).toBeGreaterThan(reused);
    expect(population.activeData.every(value => value === 0)).toBe(true);
    population.destroy();
  });

  test('transform changes preserve the validated appearance revision', () => {
    const population = new InstancedMesh3D(createBox3D());
    const slot = population.add({ position: { x: 0, y: 0, z: 0 } });
    population.syncWorldData();
    const appearance = population.appearanceVersion;
    const data = population.dataVersion;
    population.setPositionFast(slot, 4, 5, 6);
    population.syncWorldData();
    expect(population.dataVersion).toBeGreaterThan(data);
    expect(population.appearanceVersion).toBe(appearance);
    population.setMaterialMeta(slot, 2, 32);
    expect(population.appearanceVersion).toBeGreaterThan(appearance);
    const metadata = population.appearanceVersion;
    population.material.emissive = 2;
    population.syncWorldData();
    expect(population.appearanceVersion).toBeGreaterThan(metadata);
    population.destroy();
  });

  test('one parent world reconciliation serves a fully dynamic population', () => {
    const root = new Node3D();
    const population = new InstancedMesh3D(createBox3D(), undefined, { initialCapacity: 1000 });
    root.addChild(population);

    for (let slot = 0; slot < 1000; slot++) {
      population.add({ position: { x: slot, y: slot % 3, z: -slot } });
    }

    population.syncWorldData();
    const worldReads = vi.spyOn(population, 'getWorldMatrix');
    root.setScale(-2, 3, 0.5).setRotationEuler(0.7, 0.2, 0.3);
    population.syncWorldData();
    expect(worldReads.mock.calls.length).toBeLessThanOrEqual(3);
    worldReads.mockRestore();
    const local = new Matrix4().compose({ x: 999, y: 0, z: -999 }, { x: 0, y: 0, z: 0, w: 1 }, { x: 1, y: 1, z: 1 });
    const reference = new Matrix4().multiplyMatrices(root.getWorldMatrix(), local);
    const actual = population.getInstanceWorldMatrix(999, new Matrix4());

    for (let component = 0; component < 16; component++) {
      expect(actual.elements[component]).toBeCloseTo(reference.elements[component]!, 3);
    }

    root.destroy();
  });
});
