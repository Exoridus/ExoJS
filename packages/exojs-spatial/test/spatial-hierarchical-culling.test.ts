import { describe, expect, test } from 'vitest';

import { Camera3D } from '#Camera3D';
import { createBox3D } from '#geometryPrimitives';
import { InstancedMesh3D } from '#InstancedMesh3D';
import { Sphere3 } from '#math/Sphere3';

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
