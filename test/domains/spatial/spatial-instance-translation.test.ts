import { Matrix4 } from '@codexo/exojs/math';
import { Sphere3 } from '@codexo/exojs/math';
import { describe, expect, test, vi } from 'vitest';

import { createBox3D } from '#rendering/3d/geometryPrimitives';
import { InstancedMesh3D } from '#rendering/3d/InstancedMesh3D';
import { Node3D } from '#rendering/3d/Node3D';

const origin = { x: 0, y: 0, z: 0 };

describe('retained instance translation', () => {
  test('fast translations retain the linear record, bounding radius and handedness', () => {
    const geometry = createBox3D();
    const mesh = new InstancedMesh3D(geometry);

    try {
      const slot = mesh.add({ position: origin, scale: { x: -2, y: 3, z: 0.25 } });
      const before = mesh.getInstanceWorldMatrix(slot, new Matrix4());
      const radius = mesh.getInstanceWorldSphere(slot, new Sphere3()).radius;
      const winding = mesh._windingRevision;
      const revision = mesh.recordVersion;
      mesh.dirtyTracker.consume(mesh.count);
      const sqrt = vi.spyOn(Math, 'sqrt');

      try {
        mesh.setPositionFast(slot, 11, -7, 0.5);
        mesh.setPositionFast(slot, 12, -8, 0.75);
        const after = mesh.getInstanceWorldMatrix(slot, new Matrix4());
        const bounds = mesh.getInstanceWorldSphere(slot, new Sphere3());
        expect(after.elements.subarray(0, 12)).toEqual(before.elements.subarray(0, 12));
        expect(Array.from(after.elements.subarray(12, 15))).toEqual([12, -8, 0.75]);
        expect([bounds.center.x, bounds.center.y, bounds.center.z]).toEqual([12, -8, 0.75]);
        expect(bounds.radius).toBe(radius);
        expect(mesh._windingData[slot]).toBe(1);
        expect(mesh._windingRevision).toBe(winding);
        expect(mesh.recordVersion).toBe(revision + 1);
        expect(sqrt).not.toHaveBeenCalled();
        const dirty = mesh.dirtyTracker.consume(mesh.count);
        expect(dirty.count).toBe(1);
        expect(dirty.ranges[0]).toEqual({ start: slot, count: 1 });
      } finally {
        sqrt.mockRestore();
      }
    } finally {
      mesh.destroy();
      geometry.destroy();
    }
  });

  test('full matrix edits preserve Float32 packing and signed-zero arithmetic', () => {
    const geometry = createBox3D();
    const mesh = new InstancedMesh3D(geometry);

    try {
      const slot = mesh.add({ position: origin });
      const matrix = new Matrix4();
      matrix.elements[0] = 1 / 3;
      mesh.setMatrix(slot, matrix);
      mesh.syncWorldData();
      const radius = mesh.getInstanceWorldSphere(slot, new Sphere3()).radius;
      const sqrt = vi.spyOn(Math, 'sqrt');

      try {
        matrix.elements[0] += Number.EPSILON;
        matrix.elements[12] = 9;
        mesh.setMatrix(slot, matrix);
        mesh.syncWorldData();
        expect(mesh.getInstanceWorldSphere(slot, new Sphere3()).radius).toBe(radius);
        expect(sqrt).toHaveBeenCalledTimes(1);
        matrix.elements[1] = -0;
        matrix.elements[12] = -0;
        mesh.setMatrix(slot, matrix);
        mesh.syncWorldData();
        expect(sqrt).toHaveBeenCalledTimes(2);
        const world = mesh.getInstanceWorldMatrix(slot, new Matrix4());
        expect(Object.is(world.elements[1], 0)).toBe(true);
        expect(Object.is(world.elements[12], 0)).toBe(true);
      } finally {
        sqrt.mockRestore();
      }
    } finally {
      mesh.destroy();
      geometry.destroy();
    }
  });

  test.each([false, true])('a pending linear edit survives another translation (translation first: %s)', translationFirst => {
    const geometry = createBox3D();
    const mesh = new InstancedMesh3D(geometry);

    try {
      const slot = mesh.add({ position: origin });
      const before = mesh.getInstanceWorldSphere(slot, new Sphere3()).radius;
      const matrix = new Matrix4();
      matrix.elements[0] = -4;
      matrix.elements[12] = 7;

      if (translationFirst) {
        mesh.setPositionFast(slot, 9, 0, 0);
      }

      mesh.setMatrix(slot, matrix);

      if (!translationFirst) {
        mesh.setPositionFast(slot, 9, 0, 0);
      }

      const world = mesh.getInstanceWorldMatrix(slot, new Matrix4());
      expect(world.elements[0]).toBe(-4);
      expect(world.elements[12]).toBe(translationFirst ? 7 : 9);
      expect(mesh._windingData[slot]).toBe(1);
      expect(mesh.getInstanceWorldSphere(slot, new Sphere3()).radius).toBeGreaterThan(before);
    } finally {
      mesh.destroy();
      geometry.destroy();
    }
  });

  test('geometry updates invalidate a retained radius and recycled or cleared slots rebuild bounds', () => {
    const geometry = createBox3D();
    const mesh = new InstancedMesh3D(geometry);

    try {
      const slot = mesh.add({ position: origin });
      const before = mesh.getInstanceWorldSphere(slot, new Sphere3()).radius;
      geometry.vertices[0] = -8;
      geometry.update();
      mesh.setPositionFast(slot, 5, 0, 0);
      expect(mesh.getInstanceWorldSphere(slot, new Sphere3()).radius).toBeGreaterThan(before);
      mesh.remove(slot);
      mesh.scale.set(-3, 2, 1);
      geometry.vertices[0] = -16;
      geometry.update();
      mesh.syncWorldData();
      expect(mesh.add({ position: origin })).toBe(slot);
      const recycled = mesh.getInstanceWorldMatrix(slot, new Matrix4());
      expect(recycled.elements[0]).toBe(-3);
      expect(mesh._windingData[slot]).toBe(1);
      const radius = mesh.getInstanceWorldSphere(slot, new Sphere3()).radius;
      expect(radius).toBeGreaterThan(16 * 3);
      mesh.clear();
      mesh.scale.set(1, 1, 1);
      mesh.syncWorldData();
      mesh.reserve(129);
      expect(mesh.add({ position: origin })).toBe(0);
      expect(mesh.getInstanceWorldMatrix(0, new Matrix4()).elements[0]).toBe(1);
      expect(mesh._windingData[0]).toBe(0);
      expect(mesh.getInstanceWorldSphere(0, new Sphere3()).radius).toBeLessThan(radius);
    } finally {
      mesh.destroy();
      geometry.destroy();
    }
  });

  test.each(['matrix', 'revision'] as const)('custom world %s providers remain conservative', provider => {
    const geometry = createBox3D();
    const mesh = new InstancedMesh3D(geometry);
    const custom = new Matrix4();

    if (provider === 'matrix') {
      mesh.getWorldMatrix = () => custom;
    } else {
      mesh.getWorldVersion = () => 0;
    }

    try {
      const slot = mesh.add({ position: origin });
      const before = mesh.getInstanceWorldSphere(slot, new Sphere3()).radius;
      custom.elements[0] = -4;

      if (provider === 'revision') {
        mesh.scale.x = -4;
      }

      mesh.setPositionFast(slot, 3, 0, 0);
      const world = mesh.getInstanceWorldMatrix(slot, new Matrix4());
      expect(world.elements[0]).toBe(-4);
      expect(world.elements[12]).toBe(-12);
      expect(mesh._windingData[slot]).toBe(1);
      expect(mesh.getInstanceWorldSphere(slot, new Sphere3()).radius).toBeGreaterThan(before);
    } finally {
      mesh.destroy();
      geometry.destroy();
    }
  });

  test('repeated slot replacement before synchronization leaves other pending translations reachable', () => {
    const geometry = createBox3D();
    const mesh = new InstancedMesh3D(geometry, undefined, { maxCapacity: 2 });

    try {
      const recycled = mesh.add({ position: origin });
      const retained = mesh.add({ position: origin });
      mesh.syncWorldData();

      for (let index = 0; index < 40; index++) {
        mesh.remove(recycled);
        expect(mesh.add({ position: { x: index, y: 0, z: 0 } })).toBe(recycled);
      }

      mesh.setPositionFast(retained, 7, 8, 9);
      expect(mesh.getInstanceWorldMatrix(recycled, new Matrix4()).elements[12]).toBe(39);
      expect(Array.from(mesh.getInstanceWorldMatrix(retained, new Matrix4()).elements.subarray(12, 15))).toEqual([7, 8, 9]);
    } finally {
      mesh.destroy();
      geometry.destroy();
    }
  });

  test('restoring a standard world provider after a custom edit refreshes previously written bases', () => {
    const geometry = createBox3D();
    const mesh = new InstancedMesh3D(geometry);

    try {
      const slot = mesh.add({ position: origin });
      mesh.syncWorldData();
      const standard = mesh.getWorldMatrix;
      const custom = new Matrix4();
      custom.elements[0] = -3;
      mesh.getWorldMatrix = () => custom;
      mesh.setPositionFast(slot, 1, 0, 0);
      expect(mesh.getInstanceWorldMatrix(slot, new Matrix4()).elements[0]).toBe(-3);
      mesh.getWorldMatrix = standard;
      mesh.setPositionFast(slot, 2, 0, 0);
      const world = mesh.getInstanceWorldMatrix(slot, new Matrix4());
      expect(world.elements[0]).toBe(1);
      expect(world.elements[12]).toBe(2);
      expect(mesh._windingData[slot]).toBe(0);
    } finally {
      mesh.destroy();
      geometry.destroy();
    }
  });

  test('a custom provider restoring itself during synchronization cannot retain stale linear rows', () => {
    const geometry = createBox3D();
    const mesh = new InstancedMesh3D(geometry);

    try {
      const slot = mesh.add({ position: origin });
      mesh.syncWorldData();
      const standard = mesh.getWorldMatrix;
      const custom = new Matrix4();
      custom.elements[0] = -3;
      let reads = 0;

      mesh.getWorldMatrix = () => {
        // The first read belongs to getWorldVersion; the second supplies the record.
        if (++reads === 2) {
          mesh.getWorldMatrix = standard;
        }

        return custom;
      };

      mesh.setPositionFast(slot, 2, 0, 0);
      mesh.syncWorldData();
      const world = mesh.getInstanceWorldMatrix(slot, new Matrix4());
      expect(world.elements[0]).toBe(-3);
      expect(world.elements[12]).toBe(-6);
      mesh.setPositionFast(slot, 3, 0, 0);
      expect(mesh.getInstanceWorldMatrix(slot, new Matrix4()).elements[0]).toBe(1);
    } finally {
      mesh.destroy();
      geometry.destroy();
    }
  });

  test.each([1e-30, 1, 1e30])('translation under a sheared, mirrored hierarchy preserves world records at scale %s', magnitude => {
    const geometry = createBox3D();
    const root = new Node3D();
    const mesh = new InstancedMesh3D(geometry);
    root.addChild(mesh);
    root.scale.set(-2, 3, 0.25);
    root.rotation.setFromAxisAngle({ x: 0, y: 0, z: 1 }, 0.7);
    mesh.scale.set(0.5, 4, 1.5);
    mesh.rotation.setFromAxisAngle({ x: 0, y: 1, z: 0 }, 0.4);

    try {
      const slot = mesh.add({ position: origin });
      const local = new Matrix4();
      local.elements[0] = magnitude;
      local.elements[4] = magnitude * 0.7;
      local.elements[5] = -magnitude * 2;
      local.elements[10] = magnitude * 0.5;
      mesh.setMatrix(slot, local);
      const before = mesh.getInstanceWorldMatrix(slot, new Matrix4());
      const radius = mesh.getInstanceWorldSphere(slot, new Sphere3()).radius;
      mesh.setPositionFast(slot, 7, -3, 1);
      const actual = mesh.getInstanceWorldMatrix(slot, new Matrix4());
      const packed = new Matrix4().fromArray(Float32Array.from(local.elements));
      packed.elements[12] = 7;
      packed.elements[13] = -3;
      packed.elements[14] = 1;
      const expected = new Matrix4().multiplyMatrices(mesh.getWorldMatrix(), packed);
      expect(Array.from(actual.elements)).toEqual(Array.from(Float32Array.from(expected.elements)));
      expect(actual.elements.subarray(0, 12)).toEqual(before.elements.subarray(0, 12));
      expect(mesh.getInstanceWorldSphere(slot, new Sphere3()).radius).toBe(radius);
      expect(Number.isFinite(radius)).toBe(true);
    } finally {
      root.destroy();
      geometry.destroy();
    }
  });

  test('finite validation and retries remain active after translation reuse', () => {
    const geometry = createBox3D();
    const mesh = new InstancedMesh3D(geometry);

    try {
      const slot = mesh.add({ position: origin });
      const before = mesh.instanceData.slice();
      const invalid = new Matrix4();
      invalid.elements[14] = Infinity;
      expect(() => mesh.setMatrix(slot, invalid)).toThrow(RangeError);
      expect(mesh.instanceData).toEqual(before);
      // This accepted double rounds to the largest Float32, above the existing storage limit.
      mesh.setPositionFast(slot, 3.402823466e38, 0, 0);
      expect(() => mesh.syncWorldData()).toThrow(RangeError);
      mesh.setPositionFast(slot, 7, 8, 9);
      expect(Array.from(mesh.getInstanceWorldMatrix(slot, new Matrix4()).elements.subarray(12, 15))).toEqual([7, 8, 9]);
      mesh.scale.x = 2;
      mesh.setPositionFast(slot, 2e38, 0, 0);
      expect(() => mesh.syncWorldData()).toThrow(RangeError);
      mesh.setPositionFast(slot, 3, 0, 0);
      expect(mesh.getInstanceWorldMatrix(slot, new Matrix4()).elements[12]).toBe(6);
    } finally {
      mesh.destroy();
      geometry.destroy();
    }
  });

  test('an overflow retry preserves newly dirty slots after earlier slots completed', () => {
    const geometry = createBox3D();
    const mesh = new InstancedMesh3D(geometry, undefined, { maxCapacity: 3 });

    try {
      for (let slot = 0; slot < 3; slot++) {
        mesh.add({ position: origin });
      }

      mesh.syncWorldData();
      mesh.setPositionFast(0, 1, 0, 0);
      mesh.setPositionFast(1, 3.402823466e38, 0, 0);
      expect(() => mesh.syncWorldData()).toThrow(RangeError);
      mesh.setPositionFast(0, 2, 0, 0);
      mesh.setPositionFast(1, 3, 0, 0);
      mesh.setPositionFast(2, 4, 0, 0);

      for (let slot = 0; slot < 3; slot++) {
        expect(mesh.getInstanceWorldMatrix(slot, new Matrix4()).elements[12]).toBe(slot + 2);
      }
    } finally {
      mesh.destroy();
      geometry.destroy();
    }
  });
});
