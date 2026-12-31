import { Sphere3 } from '@codexo/exojs/math';
import { describe, expect, test } from 'vitest';

import { Camera3D } from '#rendering/3d/Camera3D';
import { createBox3D } from '#rendering/3d/geometryPrimitives';
import { InstancedMesh3D } from '#rendering/3d/InstancedMesh3D';
import { Material3D } from '#rendering/3d/Material3D';

const referenceOrder = (population: InstancedMesh3D, camera: Camera3D): number[] => {
  const result: number[] = [];
  const sphere = new Sphere3();

  for (let slot = 0; slot < population.count; slot++) {
    if (population.isActive(slot) && camera.frustum.intersectsSphere(population.getInstanceWorldSphere(slot, sphere))) {
      result.push(slot);
    }
  }

  return result;
};

describe('conservative spatial population hierarchy', () => {
  test('large mostly invisible populations prune clusters and match independent sphere queries', () => {
    const population = new InstancedMesh3D(createBox3D(), undefined, { initialCapacity: 10_000, visibility: 'cpu' });

    for (let slot = 0; slot < 10_000; slot++) {
      population.add({ position: { x: slot % 100, y: Math.floor(slot / 100), z: -20 } });
    }

    const camera = new Camera3D({
      projection: 'orthographic',
      orthoHeight: 8,
      position: { x: 4, y: 4, z: 10 },
      target: { x: 4, y: 4, z: -20 },
    });
    camera.sync();
    const count = population.prepareVisibility(camera);
    expect(Array.from(population.orderIndices.subarray(0, count))).toEqual(referenceOrder(population, camera));
    expect(population.lastVisibilityStrategy).toBe('hierarchical');
    expect(population.lastTestedInstances).toBeLessThan(1500);
    population.remove(0);
    population.setPositionFast(9999, 0, 0, -20);
    population.setScale(-2, 0.5, 1);
    const changed = population.prepareVisibility(camera);
    expect(Array.from(population.orderIndices.subarray(0, changed))).toEqual(referenceOrder(population, camera));
    population.prepareVisibility(camera);
    expect(population.lastVisibilityStrategy).toBe('hierarchical');
    population.geometry.update();
    const geometryChanged = population.prepareVisibility(camera);
    expect(Array.from(population.orderIndices.subarray(0, geometryChanged))).toEqual(referenceOrder(population, camera));
    population.clear();
    expect(population.prepareVisibility(camera)).toBe(0);
    population.add({ position: { x: 0, y: 0, z: -20 } });
    expect(population.prepareVisibility(camera)).toBe(1);
    population.destroy();
  });

  test('accepts enclosed clusters without testing their instances', () => {
    const population = new InstancedMesh3D(createBox3D(), new Material3D({ castShadow: true }), {
      initialCapacity: 9000,
      visibility: 'cpu',
    });

    for (let slot = 0; slot < 9000; slot++) {
      population.add({ position: { x: (slot % 100) - 50, y: Math.floor(slot / 100) - 45, z: (slot % 7) - 20 } });
    }

    for (let slot = 3; slot < 9000; slot += 11) {
      population.remove(slot);
    }

    for (let slot = 5; slot < 9000; slot += 97) {
      if (population.isActive(slot)) {
        population.setMaterialMeta(slot, 0, 0);
      }
    }

    const camera = new Camera3D({ projection: 'orthographic', orthoHeight: 200, near: 0.1, far: 100, position: { x: 0, y: 0, z: 10 } });
    camera.sync('webgl2', 1.6);
    expect(population.prepareVisibility(camera)).toBe(population.activeCount);
    expect(population.lastTestedInstances).toBe(0);
    expect(Array.from(population.orderIndices.subarray(0, population.activeCount))).toEqual(referenceOrder(population, camera));
    const casters = population._prepareVisibility(camera, true, camera.frustum);
    expect(casters).toBeLessThan(population.activeCount);
    expect(Array.from(population.orderIndices.subarray(0, casters))).toEqual(
      referenceOrder(population, camera).filter(slot => slot % 97 !== 5),
    );

    // Partly visible populations mix enclosed, crossing and hidden clusters.
    for (let step = 0; step < 40; step++) {
      const view = new Camera3D({ fovY: 0.4 + step * 0.02, position: { x: step - 20, y: 20 - step, z: 10 + step * 2 } });
      view.setTarget((step * 7) % 30, (step * 5) % 20, -20);
      view.sync('webgl2', 1.6);
      const count = population.prepareVisibility(view);
      expect(population.lastVisibilityStrategy).toBe('hierarchical');
      expect(Array.from(population.orderIndices.subarray(0, count))).toEqual(referenceOrder(population, view));
    }

    population.destroy();
  });

  test('small populations avoid acceleration storage and keep stable ascending slots', () => {
    const population = new InstancedMesh3D(createBox3D());

    for (let slot = 0; slot < 12; slot++) {
      population.add({ position: { x: slot - 6, y: 0, z: -20 } });
    }

    const camera = new Camera3D();
    camera.sync();
    const count = population.prepareVisibility(camera);
    expect(Array.from(population.orderIndices.subarray(0, count))).toEqual(referenceOrder(population, camera));
    expect(population.lastVisibilityStrategy).toBe('linear');
    expect(population.lastTestedInstances).toBe(12);
    population.destroy();
  });
});
