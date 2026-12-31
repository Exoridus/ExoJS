import { Matrix4 } from '@codexo/exojs/math';
import { Quaternion } from '@codexo/exojs/math';
import { Sphere3 } from '@codexo/exojs/math';
import { describe, expect, test } from 'vitest';

import { createBox3D } from '#rendering/3d/geometryPrimitives';
import { InstancedMesh3D } from '#rendering/3d/InstancedMesh3D';
import { Node3D } from '#rendering/3d/Node3D';

const pose = (seed: number): Matrix4 =>
  new Matrix4().compose(
    { x: Math.sin(seed) * 40, y: Math.cos(seed * 3) * 7, z: seed % 11 },
    new Quaternion().setFromEuler(seed, seed * 0.7, seed * 0.3),
    { x: seed % 3 === 0 ? -1.5 : 0.5, y: 2, z: 1 + (seed % 5) },
  );

const createPopulation = (count: number) => {
  const root = new Node3D();
  const geometry = createBox3D();
  const mesh = new InstancedMesh3D(geometry);
  root.addChild(mesh);
  root.setScale(2, 0.5, -3).setRotationEuler(0.4, 0.2, 0.1).setPosition(5, -6, 7);

  for (let slot = 0; slot < count; slot++) {
    mesh.add({ position: { x: slot, y: 0, z: 0 } });
  }

  return {
    root,
    mesh,
    destroy: () => {
      root.destroy();
      geometry.destroy();
    },
  };
};

describe('instance write-through', () => {
  test('edits under a retained parent equal a complete recomposition', () => {
    const { root, mesh, destroy } = createPopulation(64);

    try {
      mesh.syncWorldData();

      for (let slot = 0; slot < 64; slot++) {
        if (slot % 2 === 0) {
          mesh.setMatrix(slot, pose(slot));
        }

        if (slot % 3 === 0) {
          mesh.setPositionFast(slot, slot * 0.1, -slot, 0.3);
        }
      }

      const snapshot = () => ({
        records: mesh.instanceData.slice(),
        winding: mesh._windingData.slice(0, 64),
        spheres: Array.from({ length: 64 }, (_, slot) => {
          const { center, radius } = mesh.getInstanceWorldSphere(slot, new Sphere3());

          return [center.x, center.y, center.z, radius];
        }),
      });
      const written = snapshot();
      // An unchanged parent transform with a new revision forces every record through a full synchronization.
      root.setPosition(0, 0, 0);
      mesh.syncWorldData();
      root.setPosition(5, -6, 7);
      expect(snapshot()).toEqual(written);
    } finally {
      destroy();
    }
  });

  test('edits after an unsynchronized parent move use the new parent', () => {
    const { root, mesh, destroy } = createPopulation(2);

    try {
      mesh.syncWorldData();
      root.setScale(1).setRotationEuler(0).setPosition(100, 0, 0);
      mesh.setPositionFast(1, 1, 2, 3);
      expect(Array.from(mesh.getInstanceWorldMatrix(1, new Matrix4()).elements.subarray(12, 15))).toEqual([101, 2, 3]);
    } finally {
      destroy();
    }
  });

  test('repeated edits publish one revision per read and always reach the tree again after a read', () => {
    const { root, mesh, destroy } = createPopulation(4);

    try {
      let record = mesh.recordVersion;
      let content = root.contentVersion;

      for (let read = 0; read < 3; read++) {
        mesh.setPositionFast(0, read, 0, 0);
        mesh.setPositionFast(1, read, 0, 0);
        expect(mesh.recordVersion).toBe(record + 1);
        expect(root.contentVersion).toBeGreaterThan(content);
        record = mesh.recordVersion;
        content = root.contentVersion;
        expect(root.contentVersion).toBe(content);
      }
    } finally {
      destroy();
    }
  });

  test('restoring geometry bounds after an override refits the transformed sphere', () => {
    const { mesh, destroy } = createPopulation(1);

    try {
      const authored = mesh.getInstanceWorldSphere(0, new Sphere3());
      const bounds = mesh.getWorldBounds(mesh.geometry.localBounds.clone());
      bounds.max.x += 50;
      mesh.setInstanceWorldBounds(0, bounds);
      expect(mesh.getInstanceWorldSphere(0, new Sphere3()).radius).toBeGreaterThan(authored.radius);
      mesh.setInstanceWorldBounds(0, null);
      expect(mesh.getInstanceWorldSphere(0, new Sphere3())).toEqual(authored);
    } finally {
      destroy();
    }
  });
});
