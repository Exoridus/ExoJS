import { describe, expect, test } from 'vitest';

import { createQuad3D } from '#rendering/3d/geometryPrimitives';
import { InstancedMesh3D } from '#rendering/3d/InstancedMesh3D';
import { Material3D } from '#rendering/3d/Material3D';
import { Node3D } from '#rendering/3d/Node3D';
import { SpatialPreparation } from '#rendering/3d/scene/SpatialPreparation';
import { InstanceFlag } from '#rendering/3d/spatialTypes';
import { Sprite3D } from '#rendering/3d/Sprite3D';

const turn = Math.PI * 2;

describe('spatial renderer instance metadata', () => {
  test('billboard roll preserves flags and finite float32 storage through material changes and slot reuse', () => {
    const geometry = createQuad3D();
    const material = new Material3D();
    const instances = new InstancedMesh3D(geometry, material);

    try {
      for (const angle of [-1000, -Math.PI, -0.1, 0, 0.1, Math.PI / 2, Math.PI, 1000]) {
        const slot = instances.add({ position: { x: 0, y: 0, z: 0 }, billboardRoll: angle });
        const normalized = ((angle % turn) + turn) % turn;
        let error = Math.abs(instances.getBillboardRoll(slot) - normalized);
        error = Math.min(error, turn - error);
        expect(error).toBeLessThan(0.00005);
        const packed = instances.instanceData[slot * 24 + 21]!;
        expect(packed & 63).toBe(material.flags);
        expect(new Float32Array([packed])[0]).toBe(packed);
        material.emissive += 0.1;
        expect(instances.instanceData[slot * 24 + 21]).toBe(packed);
        instances.setMaterialMeta(slot, 0, InstanceFlag.Unlit);
        expect(instances.instanceData[slot * 24 + 21]! & 63).toBe(InstanceFlag.Unlit);
        expect(instances.getBillboardRoll(slot)).toBeCloseTo(normalized, 4);
        instances.remove(slot);
        const reused = instances.add({ position: { x: 0, y: 0, z: 0 } });
        expect(reused).toBe(slot);
        expect(instances.getBillboardRoll(slot)).toBe(0);
        instances.remove(reused);
      }

      expect(() => instances.add({ position: { x: 0, y: 0, z: 0 }, billboardRoll: Infinity })).toThrow();
      expect(instances.activeCount).toBe(0);
    } finally {
      instances.destroy();
      material.destroy();
      geometry.destroy();
    }
  });

  test('sprite roll changes shared preparation metadata without changing its spatial quaternion', () => {
    const root = new Node3D();
    const sprite = new Sprite3D(undefined, { billboard: 'spherical', billboardRoll: Math.PI / 2 });
    root.addChild(sprite);
    const prepared = SpatialPreparation.acquire(root);

    try {
      prepared.prepare();
      expect(prepared.layers[0]!.getBillboardRoll(0)).toBeCloseTo(Math.PI / 2, 4);
      sprite.billboardRoll = Math.PI;
      prepared.prepare();
      expect(prepared.layers[0]!.getBillboardRoll(0)).toBeCloseTo(Math.PI, 4);
      expect(sprite.rotation.w).toBe(1);
      expect(sprite.rotation.z).toBe(0);
      expect(() => {
        sprite.billboardRoll = NaN;
      }).toThrow();
    } finally {
      prepared.release();
      root.destroy();
    }
  });
});
