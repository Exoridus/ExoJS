import { Box3 } from '@codexo/exojs/math';
import { Matrix4 } from '@codexo/exojs/math';
import { Quaternion } from '@codexo/exojs/math';
import { describe, expect, it } from 'vitest';

import { growTransformed, matrixHandedness, multiplyAt, writeBounds } from '#rendering/skinningMath';

let seed = 11;

const random = (): number => {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;

  return seed / 2 ** 31 - 1;
};

const randomMatrix = (scale: number): Matrix4 =>
  new Matrix4().compose(
    { x: random() * scale, y: random() * scale, z: random() * scale },
    new Quaternion(random(), random(), random(), random()),
    { x: random() * 2, y: random() * 2, z: random() * 2 },
  );

describe('skinning math', () => {
  it('multiplies exactly like Matrix4', () => {
    for (let round = 0; round < 200; round++) {
      const first = randomMatrix(10 ** (round % 7));
      const scale = { x: random() * 2, y: random() * 2, z: random() * 2 };
      const second = new Matrix4().compose(
        { x: random(), y: random(), z: random() },
        new Quaternion(random(), random(), random(), 1),
        scale,
      );
      const matrices = new Float64Array(32);
      second.toArray(matrices, 16);
      const doubles = new Float64Array(32);
      const floats = new Float32Array(32);
      const expected = new Matrix4().multiplyMatrices(first, second).elements;
      expect(multiplyAt(doubles, first.elements, matrices, 16)).toBe(true);
      expect(multiplyAt(floats, first.elements, matrices, 16)).toBe(true);
      expect(doubles.subarray(16)).toEqual(expected);
      expect(floats.subarray(16)).toEqual(new Float32Array(expected));
      expect(matrixHandedness(matrices, 16)).toBe(Math.sign(scale.x * scale.y * scale.z));
    }
  });

  it('reports products outside the target storage', () => {
    const huge = new Matrix4().compose({ x: 0, y: 0, z: 0 }, new Quaternion(), { x: 1e30, y: 1, z: 1 });
    expect(multiplyAt(new Float32Array(16), huge.elements, huge.elements, 0)).toBe(false);
    expect(multiplyAt(new Float64Array(16), huge.elements, huge.elements, 0)).toBe(true);
  });

  it('unites boxes exactly like Box3 and keeps empty bounds empty', () => {
    for (let round = 0; round < 200; round++) {
      const total = new Float64Array(6).fill(Infinity, 0, 3).fill(-Infinity, 3);
      const expected = new Box3();

      for (let joint = 0; joint < 5; joint++) {
        const matrix = randomMatrix(20);
        const low = [random() * 3, random() * 3, random() * 3] as const;
        const box = new Float64Array([...low, low[0] + 1, low[1] + 2, low[2]]);
        expect(growTransformed(total, box, matrix.elements, 0)).toBeGreaterThan(0);
        expected.union(new Box3({ x: low[0], y: low[1], z: low[2] }, { x: low[0] + 1, y: low[1] + 2, z: low[2] }).applyMatrix4(matrix));
      }

      const actual = new Box3();
      writeBounds(actual, total, 0);
      expect(actual.min).toEqual(expected.min);
      expect(actual.max).toEqual(expected.max);
    }

    const empty = new Box3();
    writeBounds(empty, new Float64Array(6).fill(Infinity, 0, 3).fill(-Infinity, 3), 1);
    expect(empty.empty).toBe(true);
  });

  it('rejects bounds beyond finite GPU arithmetic', () => {
    const matrix = new Matrix4().compose({ x: 0, y: 0, z: 0 }, new Quaternion(), { x: 1e30, y: 1, z: 1 });
    expect(() => growTransformed(new Float64Array(6), new Float64Array([1e9, 0, 0, 1e9, 0, 0]), matrix.elements, 0)).toThrow(RangeError);
  });
});
