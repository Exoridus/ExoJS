import { Sphere3 } from '@codexo/exojs/math';
import { describe, expect, test, vi } from 'vitest';

import { createQuad3D } from '#rendering/3d/geometryPrimitives';
import { InstancedMesh3D } from '#rendering/3d/InstancedMesh3D';
import { Material3D } from '#rendering/3d/Material3D';
import type { SpatialInstanceInit } from '#rendering/3d/spatialTypes';

describe('atomic native instance admission', () => {
  test.each([
    { color: [] },
    { color: [1, 0, 0] },
    { color: [1, 0, 0, 1, 2] },
    { uvRect: [] },
    { uvRect: [0, 0] },
    { uvRect: [0, 0, 1, 1, 2] },
    { color: [1, NaN, 0, 1] },
    { uvRect: [0, 0, Infinity, 1] },
    { emissive: 1e100 },
    { specular: -1 },
    { texSlot: 2048 },
    { position: { x: 1e100, y: 0, z: 0 } },
  ])('rejects malformed or overflowing records before acquiring a slot: %j', invalid => {
    const geometry = createQuad3D();
    const layer = new InstancedMesh3D(geometry);

    try {
      expect(() => layer.add({ position: { x: 0, y: 0, z: 0 }, ...invalid } as SpatialInstanceInit)).toThrow();
      expect(layer.count).toBe(0);
      expect(layer.activeCount).toBe(0);
      expect(layer.capacity).toBe(0);
      const slot = layer.add({ position: { x: 1, y: 2, z: 3 } });
      expect(slot).toBe(0);
      expect(Array.from(layer.instanceData).every(Number.isFinite)).toBe(true);
    } finally {
      layer.destroy();
      geometry.destroy();
    }
  });

  test('failed admission preserves recycled slot identity and previous data', () => {
    const geometry = createQuad3D();
    const layer = new InstancedMesh3D(geometry);

    try {
      const slot = layer.add({ position: { x: 1, y: 2, z: 3 } });
      const data = layer.instanceData.slice();
      layer.remove(slot);
      expect(() => layer.add({ position: { x: 9, y: 8, z: 7 }, uvRect: [0, 0] } as unknown as SpatialInstanceInit)).toThrow();
      expect(layer.activeCount).toBe(0);
      expect(layer.count).toBe(1);
      expect(layer.instanceData).toEqual(data);
      expect(layer.add({ position: { x: 4, y: 5, z: 6 } })).toBe(slot);
    } finally {
      layer.destroy();
      geometry.destroy();
    }
  });

  test.each(['emissive', 'specular'] as const)('validates inherited %s before activating a slot', property => {
    const geometry = createQuad3D();
    const material = new Material3D();
    const layer = new InstancedMesh3D(geometry, material);
    const inherited = vi.spyOn(material, property, 'get').mockReturnValue(1e100);

    try {
      expect(() => layer.add({ position: { x: 0, y: 0, z: 0 } })).toThrow();
      expect(layer.count).toBe(0);
      expect(layer.activeCount).toBe(0);
      expect(layer.capacity).toBe(0);
      inherited.mockRestore();
      expect(layer.add({ position: { x: 0, y: 0, z: 0 } })).toBe(0);
    } finally {
      inherited.mockRestore();
      layer.destroy();
      geometry.destroy();
      material.destroy();
    }
  });

  test('material-only changes preserve unchanged world transforms while inheriting new material channels', () => {
    const geometry = createQuad3D();
    const material = new Material3D();
    const layer = new InstancedMesh3D(geometry, material);

    try {
      layer.add({ position: { x: 1, y: 2, z: 3 } });
      layer.add({ position: { x: 4, y: 5, z: 6 } });
      const original = layer.instanceData.slice();
      const originalRadius = layer.getInstanceWorldSphere(0, new Sphere3()).radius;
      const transforms = vi.spyOn(layer, 'getWorldMatrix');
      material.color = 0xff0000;
      layer.syncWorldData();
      // One hierarchy-version lookup remains; unchanged instances need no world recomposition.
      expect(transforms).toHaveBeenCalledTimes(1);
      const changed = layer.instanceData;
      expect(changed.subarray(0, 12)).toEqual(original.subarray(0, 12));
      expect(changed.subarray(24, 36)).toEqual(original.subarray(24, 36));
      expect(Array.from(changed.subarray(12, 16))).toEqual([1, 0, 0, 1]);
      transforms.mockClear();
      geometry.vertices[0] = -4;
      geometry.update();
      layer.syncWorldData();
      // One version lookup and one parent read serve every refitted instance.
      expect(transforms).toHaveBeenCalledTimes(2);
      transforms.mockRestore();

      for (const [slot, position] of [
        [0, [1, 2, 3]],
        [1, [4, 5, 6]],
      ] as const) {
        const sphere = layer.getInstanceWorldSphere(slot, new Sphere3());
        expect(sphere.radius).toBeGreaterThan(originalRadius);

        // Independent authored-vertex enclosure reference after geometry changed.
        for (let offset = 0; offset < geometry.vertices.length; offset += geometry.stride / 4) {
          const distance = Math.hypot(
            geometry.vertices[offset]! + position[0] - sphere.center.x,
            geometry.vertices[offset + 1]! + position[1] - sphere.center.y,
            geometry.vertices[offset + 2]! + position[2] - sphere.center.z,
          );
          expect(distance).toBeLessThanOrEqual(sphere.radius + 1e-6);
        }
      }
    } finally {
      layer.destroy();
      geometry.destroy();
      material.destroy();
    }
  });
});
