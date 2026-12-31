import { describe, expect, test } from 'vitest';

import { Camera3D } from '#rendering/3d/Camera3D';
import { createBox3D } from '#rendering/3d/geometryPrimitives';
import { InstancedMesh3D } from '#rendering/3d/InstancedMesh3D';
import { Material3D } from '#rendering/3d/Material3D';

describe('stable transparent population depth order', () => {
  test.each([0, 1, 2, 7, 9, 65])('preserves equal-depth slot order and its owned buffer for %s instances', count => {
    const geometry = createBox3D();
    const material = new Material3D({ transparency: 'sorted' });
    const population = new InstancedMesh3D(geometry, material, { frustumCulling: false });
    const camera = new Camera3D({ position: { x: 0, y: 0, z: 0 }, target: { x: 0, y: 0, z: -1 } });
    const depths = Array.from({ length: count }, (_, slot) => ((slot * 17) % 5) - 2);

    try {
      for (const depth of depths) {
        population.add({ position: { x: 0, y: 0, z: -depth } });
      }

      const buffer = population.orderIndices;
      camera.sync();
      population.prepareVisibility(camera);
      const expected = depths.map((_, slot) => slot).sort((a, b) => depths[b]! - depths[a]!);
      expect(Array.from(population.orderIndices.subarray(0, population.visibleCount))).toEqual(expected);
      expect(population.orderIndices).toBe(buffer);

      camera.setTarget(0, 0, 1);
      camera.sync();
      population.prepareVisibility(camera);
      const reversed = depths.map((_, slot) => slot).sort((a, b) => depths[a]! - depths[b]!);
      expect(Array.from(population.orderIndices.subarray(0, population.visibleCount))).toEqual(reversed);
      expect(population.orderIndices).toBe(buffer);
    } finally {
      population.destroy();
      geometry.destroy();
      material.destroy();
      camera.destroy();
    }
  });
});
