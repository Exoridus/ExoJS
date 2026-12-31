import { Box3 } from '@codexo/exojs/math';
import { Ray3 } from '@codexo/exojs/math';
import { Sphere3 } from '@codexo/exojs/math';
import { Vector3 } from '@codexo/exojs/math';
import { describe, expect, it } from 'vitest';

import { createBox3D } from '#rendering/3d/geometryPrimitives';
import { InstancedMesh3D } from '#rendering/3d/InstancedMesh3D';
import { Material3D } from '#rendering/3d/Material3D';
import { Node3D } from '#rendering/3d/Node3D';
import { nextRayCandidate } from '#rendering/3d/rendering/populationTransform';
import { SpatialRaycaster } from '#rendering/3d/SpatialRaycaster';

let seed = 3;

const random = (): number => {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;

  return seed / 2 ** 32;
};

const build = (count: number, frustumCulling: boolean) => {
  const root = new Node3D();
  const mesh = new InstancedMesh3D(createBox3D(1, 0.5, 2), new Material3D(), { initialCapacity: count, frustumCulling });
  root.addChild(mesh);

  for (let slot = 0; slot < count; slot++) {
    mesh.add({
      position: { x: random() * 60 - 30, y: random() * 60 - 30, z: random() * 60 - 30 },
      scale: { x: 0.2 + random(), y: 0.2 + random(), z: random() < 0.2 ? -1 : 1 },
    });
  }

  mesh._syncRecords();

  return { root, mesh };
};

/** Every slot the exact sphere test accepts, found without the filter. */
const exactHits = (mesh: InstancedMesh3D, ray: Ray3): number[] => {
  const sphere = new Sphere3();
  const point = new Vector3();
  const hits: number[] = [];

  for (let slot = 0; slot < mesh.count; slot++) {
    if (mesh.isActive(slot) && ray.intersectSphere(mesh.getInstanceWorldSphere(slot, sphere), point) !== null) {
      hits.push(slot);
    }
  }

  return hits;
};

const candidates = (mesh: InstancedMesh3D, ray: Ray3): Set<number> => {
  mesh._syncRecords();
  const world = mesh._population === null ? null : mesh.getWorldMatrix().elements;
  const found = new Set<number>();

  for (let slot = -1; (slot = nextRayCandidate(ray, mesh._centers, mesh.activeData, world, slot + 1, mesh.count)) < mesh.count;) {
    found.add(slot);
  }

  return found;
};

describe('instance picking', () => {
  it.each([
    ['world', 900, true],
    ['local', 1500, false],
  ])('never filters an exact hit out of %s records', (space, count, frustumCulling) => {
    const { root, mesh } = build(count, frustumCulling);
    let hits = 0;
    let kept = 0;

    for (let round = 0; round < 60; round++) {
      // Far populations and origins stress the cancellation slack.
      const far = [0, 40, 1e4][round % 3]!;
      root
        .setPosition(random() * 5, far / 50, random())
        .setRotationEuler(random() * 6, random())
        .setScale(0.5 + random(), 1, 2 * random() + 0.1);
      mesh._syncRecords();
      expect(mesh._population !== null).toBe(space === 'local');
      const target = new Vector3();
      mesh.getInstanceWorldSphere(Math.floor(random() * count), new Sphere3(target));
      mesh.getWorldBounds(new Box3()).getCenter(target);
      const origin = { x: target.x + random() * 9 - 4, y: target.y + random() * 9 - 4, z: target.z + far };
      const ray = new Ray3(origin, { x: random() * 0.2 - 0.1, y: random() * 0.2 - 0.1, z: random() < 0.2 ? 1 : -1 });
      // The direction is mutable, so its length is not guaranteed.
      const length = [1, 0.25, 4][Math.floor(round / 3) % 3]!;
      ray.direction.set(ray.direction.x * length, ray.direction.y * length, ray.direction.z * length);
      const exact = exactHits(mesh, ray);
      const filtered = candidates(mesh, ray);
      exact.forEach(slot => expect(filtered.has(slot)).toBe(true));
      hits += exact.length;
      kept += filtered.size;
    }

    expect(hits).toBeGreaterThan(50);
    expect(kept).toBeLessThan(count * 60 * 0.2);
  });

  it.each([
    ['subnormal', 1e-323, 1e-323, 0],
    ['smallest', 5e-324, 5e-324, 5e-324],
    ['unequal subnormal', 1.5e-323, 1e-323, 5e-324],
    ['large', 1.7e308, 1.7e308, 0],
    ['largest', Number.MAX_VALUE, -Number.MAX_VALUE, Number.MAX_VALUE],
  ])('keeps an instance on a ray with a %s direction', (_, x, y, z) => {
    const { root, mesh } = build(200, true);
    const { x: ux, y: uy, z: uz } = new Vector3(x, y, z).normalize();
    const slot = mesh.add({ position: { x: ux * 90, y: uy * 90, z: uz * 90 } });
    const ray = new Ray3({ x: ux * 80, y: uy * 80, z: uz * 80 }, { x: 1, y: 0, z: 0 });
    ray.direction.set(x, y, z);

    expect(exactHits(mesh, ray)).toEqual([slot]);
    expect([...candidates(mesh, ray)]).toEqual([slot]);
    expect(new SpatialRaycaster().cast(root, ray)?.instanceSlot).toBe(slot);
  });

  it('picks the same instance before and after its population moves', () => {
    const { root, mesh } = build(1500, false);
    const caster = new SpatialRaycaster();
    mesh.clear();

    for (let slot = 0; slot < 1500; slot++) {
      mesh.add({ position: { x: (slot % 50) * 3, y: Math.floor(slot / 50) * 3, z: 0 }, userId: slot + 7 });
    }

    const pick = (x: number, y: number) => caster.cast(root, new Ray3({ x, y, z: 50 }, { x: 0, y: 0, z: -1 }));
    expect(pick(30, 6)?.instanceId).toBe(117);
    root.setPosition(1, 0, 0);
    expect(pick(31, 6)?.instanceId).toBe(117);
    expect(mesh._population).not.toBeNull();
    expect(pick(32.4, 6)).toBeNull();
    mesh.remove(110);
    expect(pick(31, 6)).toBeNull();
  });
});
