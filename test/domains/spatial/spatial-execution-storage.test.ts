import { Matrix4 } from '@codexo/exojs/math';
import { Sphere3 } from '@codexo/exojs/math';
import { describe, expect, test, vi } from 'vitest';

import { Camera3D } from '#rendering/3d/Camera3D';
import { createBox3D } from '#rendering/3d/geometryPrimitives';
import { InstancedMesh3D } from '#rendering/3d/InstancedMesh3D';
import { Node3D } from '#rendering/3d/Node3D';
import { PreparedLayer } from '#rendering/3d/rendering/spatialRendering';

describe('spatial execution storage boundaries', () => {
  test('cached winding follows reflection, singular transforms, hierarchy changes and recycled slots', () => {
    const geometry = createBox3D();
    const population = new InstancedMesh3D(geometry);
    const slot = population.add({ position: { x: 0, y: 0, z: 0 } });
    const matrix = new Matrix4();
    const initial = population._windingRevision;
    population.setPositionFast(slot, 3, 4, 5);
    expect(population._windingRevision).toBe(initial);
    expect(population._windingData[slot]).toBe(0);

    for (const [x, y, z, reflected] of [
      [-2, 3, 4, 1],
      [-2, -3, 4, 0],
      [-1e-30, 1e30, 1e-20, 1],
      [0, -3, 4, 0],
    ] as const) {
      const before = population._windingData[slot];
      const version = population._windingRevision;
      matrix.compose({ x: 4, y: 5, z: 6 }, { x: 0, y: 0.6, z: 0, w: 0.8 }, { x, y, z });
      population.setMatrix(slot, matrix);
      expect(population._windingRevision).toBe(version + (before === reflected ? 0 : 1));
      expect(population._windingData[slot]).toBe(reflected);
      expect(population.getDeterminant(slot) < 0).toBe(reflected === 1);
    }

    population.setMatrix(slot, new Matrix4());
    population.setScale(-2, 3, 4);
    population.syncWorldData();
    expect(population._windingData[slot]).toBe(1);
    population.remove(slot);
    expect(population.add({ position: { x: 0, y: 0, z: 0 }, scale: { x: -1, y: 1, z: 1 } })).toBe(slot);
    population.syncWorldData();
    expect(population._windingData[slot]).toBe(0);
    population.clear();
    population.add({ position: { x: 0, y: 0, z: 0 } });
    population.syncWorldData();
    expect(population._windingData[0]).toBe(1);
    population.destroy();
    geometry.destroy();
  });

  test('world bounds conservatively enclose the Float32 basis at extreme scales and shear', () => {
    const geometry = createBox3D();
    const population = new InstancedMesh3D(geometry);
    const slot = population.add({ position: { x: 0, y: 0, z: 0 } });
    const matrix = new Matrix4();
    const sphere = new Sphere3();
    const scales = [0, 2 ** -149, 1e-30, 0.125, 1, 1e20, 1e38];

    for (const scale of scales) {
      for (let sample = 0; sample < 16; sample++) {
        const basis: number[] = [];

        for (let column = 0; column < 3; column++) {
          for (let row = 0; row < 3; row++) {
            const value = Math.fround(Math.sin(sample * 13 + column * 5 + row * 3) * scale);
            matrix.elements[column * 4 + row] = value;
            basis.push(value);
          }
        }

        population.setMatrix(slot, matrix);
        population.getInstanceWorldSphere(slot, sphere);
        const reference = Math.hypot(...basis) * geometry.boundingRadius;
        expect(Number.isFinite(sphere.radius)).toBe(true);
        expect(sphere.radius).toBeGreaterThanOrEqual(reference);
        expect(sphere.radius).toBeLessThanOrEqual(reference * (1 + 1e-14));
      }
    }

    population.destroy();
    geometry.destroy();
  });

  test('unculled selections reuse unchanged membership through transform and camera motion', () => {
    const population = new InstancedMesh3D(createBox3D(), undefined, { frustumCulling: false });

    for (let slot = 0; slot < 128; slot++) {
      population.add({ position: { x: slot, y: 0, z: -slot } });
    }

    const camera = new Camera3D();
    camera.sync();
    const prepared = new PreparedLayer(population, population.textureBindings);
    expect(prepared.prepare(camera, false, camera.frustum)).toBe(true);
    const selection = vi.spyOn(population, '_prepareVisibility');

    for (let slot = 0; slot < 128; slot++) {
      population.setPositionFast(slot, -slot, 2, slot);
    }

    camera.position.x = 2;
    camera.sync();
    expect(prepared.prepare(camera, false, camera.frustum)).toBe(false);
    expect(selection).not.toHaveBeenCalled();
    expect(prepared.mainCount).toBe(128);
    expect(population.getInstanceWorldMatrix(127, new Matrix4()).elements[14]).toBe(127);
    population.material.color = 0xff0000;
    population.setColor(0, 0, 1, 0, 1);
    expect(prepared.prepare(camera, false, camera.frustum)).toBe(false);
    expect(selection).not.toHaveBeenCalled();
    population.remove(63);
    expect(prepared.prepare(camera, false, camera.frustum)).toBe(true);
    expect(Array.from(prepared.mainOrder.subarray(0, prepared.mainCount))).toEqual(
      Array.from({ length: 128 }, (_, slot) => slot).filter(slot => slot !== 63),
    );
    population.material.transparency = 'sorted';
    expect(prepared.prepare(camera, false, camera.frustum)).toBe(true);
    population.setPositionFast(0, 0, 0, -1000);
    expect(prepared.prepare(camera, false, camera.frustum)).toBe(true);
    expect(prepared.mainOrder[0]).toBe(0);
    population.frustumCulling = true;
    expect(prepared.prepare(camera, false, camera.frustum)).toBe(true);
    population.visible = false;
    expect(prepared.prepare(camera, false, camera.frustum)).toBe(true);
    expect(prepared.mainCount).toBe(0);
    population.visible = true;
    population.frustumCulling = false;
    population.material.transparency = 'opaque';
    expect(prepared.prepare(camera, false, camera.frustum)).toBe(true);
    population.geometry.destroy();
    expect(prepared.prepare(camera, false, camera.frustum)).toBe(true);
    expect(prepared.mainCount).toBe(0);
    selection.mockRestore();
    population.destroy();
  });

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
