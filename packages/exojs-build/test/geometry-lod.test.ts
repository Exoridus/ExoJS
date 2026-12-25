// @vitest-environment node
import { expect, test } from 'vitest';

import { cookGeometryLods } from '../src/geometryLod';

test('preserves thin disconnected components when simplifying the rest of the mesh', async () => {
  const vertices: number[] = [];
  const indices: number[] = [];

  const add = (x: number, y: number, z: number): void => {
    vertices.push(x, y, z, 0, 0, 1, 0, 0, 1, 1, 1, 1);
  };

  for (let y = 0; y < 9; y++) {
    for (let x = 0; x < 9; x++) {
      add(x, y, 0);
      const i = y * 9 + x;

      if (x * y) {
        indices.push(i - 10, i - 9, i, i - 10, i, i - 1);
      }
    }
  }

  add(0, 0, 1);
  add(4, 0, 1);
  add(0, 4, 1);
  add(1, 1, 1.001);
  indices.push(81, 83, 82, 81, 82, 84, 82, 83, 84, 83, 81, 84);
  const levels = await cookGeometryLods(
    'plate',
    { vertices: new Float32Array(vertices), indices: new Uint16Array(indices) },
    { ratios: [0.25] },
  );
  expect(levels).toHaveLength(2);
  const reduced = JSON.parse(new TextDecoder().decode(levels[1]!.asset.bytes)) as { vertices: number[]; indices: number[] };
  const shell = reduced.indices.filter(index => reduced.vertices[index * 12 + 2]! > 0);
  expect(shell).toHaveLength(12);
  expect(new Set(shell).size).toBe(4);
});

test('compacts independent levels while retaining source attributes and locked borders', async () => {
  const vertices: number[] = [];
  const indices: number[] = [];

  for (let y = 0; y < 9; y++) {
    for (let x = 0; x < 9; x++) {
      vertices.push(x, y, Math.sin(x * y) * 0.01, 0, 0, 1, x / 8, y / 8, 0.513, 1, 1, 1);
      const i = y * 9 + x;

      if (x * y) {
        indices.push(i - 10, i - 9, i, i - 10, i, i - 1);
      }
    }
  }

  const mesh = { vertices: new Float32Array(vertices), indices: new Uint16Array(indices) };
  const levels = await cookGeometryLods('tile', mesh, { ratios: [0.5, 0.25], quantizeColors: true });
  expect(levels.length).toBeGreaterThan(1);
  let previous = Infinity;

  for (const level of levels) {
    const data = JSON.parse(new TextDecoder().decode(level.asset.bytes)) as { vertices: number[]; indices: number[] };
    expect(level.radius).toBeGreaterThanOrEqual(Math.hypot(8, 8));
    expect(data.vertices[8]).toBe(level === levels[0] ? mesh.vertices[8] : Math.fround(131 / 255));
    expect(data.indices.length).toBeLessThan(previous);
    previous = data.indices.length;
    expect(Math.max(...data.indices)).toBeLessThan(data.vertices.length / 12);
    let borders = 0;

    for (let i = 0; i < data.vertices.length; i += 12) {
      const x = data.vertices[i]!;
      const y = data.vertices[i + 1]!;

      if (x === 0 || x === 8 || y === 0 || y === 8) {
        borders++;
      }

      expect(data.vertices.slice(i, i + 8)).toEqual([...mesh.vertices.slice((y * 9 + x) * 12, (y * 9 + x) * 12 + 8)]);
    }

    expect(borders).toBe(32);
  }

  expect(levels[1]!.error).toBeGreaterThan(0);
  expect(levels[0]!.error).toBe(0);
  await expect(cookGeometryLods('bad', { ...mesh, indices: new Uint32Array([0, 1, 81]) })).rejects.toThrow();
  await expect(cookGeometryLods('bad', mesh, { ratios: [0.1, 0.2] })).rejects.toThrow();
});
