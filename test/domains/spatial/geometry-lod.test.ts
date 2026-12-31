import { Matrix4 } from '@codexo/exojs/math';
import { expect, test } from 'vitest';

import { GeometryLod } from '../../../src/rendering/3d/GeometryLod';
import { Camera3D } from '../../../src/rendering/3d/index';

test.each([0, 1])('near plane jitter does not alternate between levels at near=%i', near => {
  const camera = new Camera3D({ projection: 'orthographic', near, orthoHeight: 10 });
  const world = new Matrix4();
  const lod = new GeometryLod([0, 0.01], 1);

  for (const [z, level] of [
    [-3, 1],
    [-near - 0.99999, 0],
    [-near - 1.00001, 0],
    [-2.3, 1],
  ] as const) {
    world.elements[14] = z;
    expect(lod.select(camera, world, 100, 1)).toBe(level);
  }
});

test('perspective uses nearest depth and lateral extent, including shear and the near plane', () => {
  const camera = new Camera3D({ fovY: Math.PI / 2, near: 1 });
  const lod = new GeometryLod([0, 0.1, 0.2], 1);
  const world = new Matrix4();
  world.elements[14] = -12;
  expect(lod.select(camera, world, 200, 2)).toBe(1);
  expect(lod.pixelError).toBeGreaterThan(0.9);
  world.elements[12] = 30;
  expect(lod.select(camera, world, 200, 2)).toBe(0);
  world.elements[12] = 0;
  world.elements[4] = 2;
  expect(lod.select(camera, world, 200, 2)).toBe(0);
  world.identity();
  world.elements[14] = -2;
  expect(lod.select(camera, world, 200, 100)).toBe(0);
});

test('orthographic selection respects scale, independent of distance, and refines at the hard limit', () => {
  const camera = new Camera3D({ projection: 'orthographic', orthoHeight: 10 });
  const world = new Matrix4();
  const lod = new GeometryLod([0, 0.1], 1);
  world.elements[14] = -5;
  expect(lod.select(camera, world, 90, 1)).toBe(0);
  expect(lod.select(camera, world, 80, 1)).toBe(1);
  world.elements[14] = -500;
  expect(lod.select(camera, world, 90, 1)).toBe(1);
  world.elements[0] = -2;
  expect(lod.select(camera, world, 90, 1)).toBe(0);
  expect(() => new GeometryLod([0, 1, 0.5], 1)).toThrow();
  expect(() => lod.select(camera, world, NaN, 1)).toThrow();
});
