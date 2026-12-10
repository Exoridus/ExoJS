import assert from 'node:assert/strict';
import test from 'node:test';

import {
  compose,
  identity,
  invert,
  lookAt,
  multiply,
  orthographic,
  perspective,
  project,
  rayBox,
  rayPlane,
  screenRay,
  sphereInFrustum,
  unproject,
  type DepthRange,
  type Mat4,
  type Vec3,
} from './spatialMath.ts';

const close = (actual: number, expected: number, tolerance = 2e-5): void => {
  assert.ok(Number.isFinite(actual), `Non-finite result ${actual}`);
  assert.ok(Math.abs(actual - expected) <= tolerance * Math.max(1, Math.abs(expected)), `${actual} != ${expected}`);
};
const closeVector = (actual: ArrayLike<number>, expected: ArrayLike<number>, tolerance = 2e-5): void => {
  assert.equal(actual.length, expected.length);
  for (let i = 0; i < actual.length; i++) close(actual[i]!, expected[i]!, tolerance);
};

// Independent row-major Gaussian elimination with partial pivoting, deliberately unlike the cofactor implementation.
const inverseReference = (matrix: Mat4): number[] => {
  const rows = Array.from({ length: 4 }, (_, row) =>
    Array.from({ length: 8 }, (_, column) => (column < 4 ? matrix[column * 4 + row]! : Number(column - 4 === row))),
  );
  for (let pivot = 0; pivot < 4; pivot++) {
    let strongest = pivot;
    for (let row = pivot + 1; row < 4; row++) if (Math.abs(rows[row]![pivot]!) > Math.abs(rows[strongest]![pivot]!)) strongest = row;
    [rows[pivot], rows[strongest]] = [rows[strongest]!, rows[pivot]!];
    const divisor = rows[pivot]![pivot]!;
    assert.notEqual(divisor, 0);
    for (let column = 0; column < 8; column++) rows[pivot]![column]! /= divisor;
    for (let row = 0; row < 4; row++) {
      if (row === pivot) continue;
      const factor = rows[row]![pivot]!;
      for (let column = 0; column < 8; column++) rows[row]![column]! -= factor * rows[pivot]![column]!;
    }
  }
  return Array.from({ length: 16 }, (_, index) => rows[index % 4]![4 + Math.floor(index / 4)]!);
};

const applyReference = (matrix: Mat4, point: readonly [number, number, number, number]): number[] =>
  Array.from({ length: 4 }, (_, row) => point.reduce((sum, component, column) => sum + component * matrix[column * 4 + row]!, 0));

test('matrix composition applies right operand first and supports aliased outputs', () => {
  const translation = compose([3, -2, 5], [0, 0, 0, 1], [1, 1, 1]);
  const scale = compose([0, 0, 0], [0, 0, 0, 1], [2, 3, 4]);
  const result = multiply(translation, scale);
  closeVector(applyReference(result, [1, 2, 3, 1]), [5, 4, 17, 1]);
  closeVector(multiply(translation.slice(), scale, translation.slice()), result);
  const a = translation.slice();
  multiply(a, scale, a);
  closeVector(a, result);
  const b = scale.slice();
  multiply(translation, b, b);
  closeVector(b, result);
  closeVector(multiply(identity(), result), result);
});

test('quaternion TRS uses right-handed Y rotation, nonuniform scale and normalized rotation', () => {
  const q = Math.SQRT1_2;
  const result = compose([3, 4, 5], [0, q * 2, 0, q * 2], [2, 3, 4]);
  closeVector(applyReference(result, [1, 0, 0, 1]), [3, 4, 3, 1]);
  closeVector(applyReference(result, [0, 1, 0, 1]), [3, 7, 5, 1]);
  closeVector(applyReference(result, [0, 0, 1, 1]), [7, 4, 5, 1]);
  assert.throws(() => compose([0, 0, 0], [0, 0, 0, 0], [1, 1, 1]), RangeError);
});

test('lookAt maps eye to origin and target along negative Z', () => {
  const view = lookAt([3, 2, 5], [3, 2, 4], [0, 1, 0]);
  closeVector(applyReference(view, [3, 2, 5, 1]), [0, 0, 0, 1]);
  closeVector(applyReference(view, [3, 2, 4, 1]), [0, 0, -1, 1]);
  const tilted = lookAt([4, 3, 7], [0, 0, 0], [0, 1, 0]);
  closeVector(applyReference(tilted, [0, 0, 0, 1]), [0, 0, -Math.sqrt(74), 1]);
  assert.throws(() => lookAt([0, 0, 0], [0, 0, 0], [0, 1, 0]), RangeError);
  assert.throws(() => lookAt([0, 1, 0], [0, 0, 0], [0, 1, 0]), RangeError);
});

for (const range of ['webgl', 'webgpu'] as const) {
  const nearDepth = range === 'webgl' ? -1 : 0;
  test(`${range}: perspective maps analytic near/far and off-center coordinates`, () => {
    const projection = perspective(Math.PI / 2, 2, 1, 11, range);
    close(project([0, 0, -1], projection, 800, 600, range).depth, nearDepth);
    close(project([0, 0, -11], projection, 800, 600, range).depth, 1);
    const point = project([2, 1, -2], projection, 800, 600, range);
    close(point.x, 600);
    close(point.y, 150);
    close(point.w, 2);
    assert.equal(point.visible, true);
    assert.equal(project([0, 0, -1], projection, 800, 600, range).visible, true);
    assert.equal(project([0, 0, -0.5], projection, 800, 600, range).visible, false);
    assert.equal(project([0, 0, 0.5], projection, 800, 600, range).visible, false);
    assert.equal(project([0, 0, -12], projection, 800, 600, range).visible, false);
    assert.equal(project([20, 0, -2], projection, 800, 600, range).visible, false);
    assert.equal(project([0, 0, 0], projection, 800, 600, range).visible, false);
  });
  test(`${range}: orthographic maps analytical corners and preserves size over depth`, () => {
    const projection = orthographic(-4, 6, -2, 8, 1, 11, range);
    const near = project([-4, 8, -1], projection, 1000, 500, range);
    close(near.x, 0);
    close(near.y, 0);
    close(near.depth, nearDepth);
    const far = project([6, -2, -11], projection, 1000, 500, range);
    close(far.x, 1000);
    close(far.y, 500);
    close(far.depth, 1);
    close(project([0, 0, -2], projection, 1000, 500, range).x, project([0, 0, -10], projection, 1000, 500, range).x);
  });
  test(`${range}: project/unproject round trips rotated view and non-square viewport`, () => {
    const viewProjection = multiply(perspective(1.1, 1.5, 0.3, 70, range), lookAt([4, 3, 7], [0, 0, 0], [0, 1, 0]));
    const inverse = invert(viewProjection);
    assert.ok(inverse);
    for (const point of [
      [0, 0, 0],
      [1, 0.5, -2],
      [-2, 1, -1],
      [0, -1, 2],
    ] satisfies Vec3[]) {
      const projected = project(point, viewProjection, 900, 600, range);
      assert.equal(projected.visible, true);
      const reconstructed = unproject(projected.x, projected.y, projected.depth, inverse, 900, 600);
      assert.ok(reconstructed);
      closeVector(reconstructed, point, 4e-5);
    }
  });
  test(`${range}: center screen ray intersects ground at target for perspective and orthographic cameras`, () => {
    for (const projection of [perspective(Math.PI / 3, 1.5, 0.2, 50, range), orthographic(-5, 5, -4, 4, 0.2, 50, range)]) {
      const inverse = invert(multiply(projection, lookAt([0, 5, 5], [0, 0, 0], [0, 1, 0])));
      assert.ok(inverse);
      const ray = screenRay(450, 300, inverse, 900, 600, range);
      assert.ok(ray);
      const distance = rayPlane(ray, [0, 0, 0], [0, 1, 0]);
      assert.notEqual(distance, null);
      closeVector(
        ray.origin.map((value, index) => value + ray.direction[index]! * distance!),
        [0, 0, 0],
      );
      close(Math.hypot(...ray.direction), 1);
    }
  });
  test(`${range}: frustum sphere tests include near crossings and exclude offscreen/behind objects`, () => {
    const projection = perspective(Math.PI / 2, 1, 1, 11, range);
    assert.equal(sphereInFrustum([0, 0, -5], 0.5, projection, range), true);
    assert.equal(sphereInFrustum([0, 0, -0.5], 0.6, projection, range), true);
    assert.equal(sphereInFrustum([0, 0, -0.5], 0.1, projection, range), false);
    assert.equal(sphereInFrustum([0, 0, 2], 0.5, projection, range), false);
    assert.equal(sphereInFrustum([20, 0, -5], 0.5, projection, range), false);
    assert.equal(sphereInFrustum([0, 0, -12], 0.5, projection, range), false);
  });
}

test('inverse agrees with an independent pivoted solver for general nonsymmetric matrices', () => {
  let state = 0x12345678;
  for (let trial = 0; trial < 24; trial++) {
    const matrix = Float32Array.from({ length: 16 }, (_, index) => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return state / 0x100000000 - 0.5 + (index % 5 === 0 ? 2 : 0);
    });
    const expected = inverseReference(matrix);
    const inverse = invert(matrix);
    assert.ok(inverse);
    closeVector(inverse, expected, 2e-6);
    const alias = matrix.slice();
    assert.equal(invert(alias, alias), alias);
    closeVector(alias, expected, 2e-6);
  }
});

test('singular inverse preserves output; invalid projections fail explicitly', () => {
  const output = identity();
  assert.equal(invert(new Float32Array(16), output), null);
  closeVector(output, identity());
  assert.throws(() => perspective(0, 1, 1, 2, 'webgl'), RangeError);
  assert.throws(() => perspective(1, 1, 0, 2, 'webgl'), RangeError);
  assert.throws(() => perspective(1, 1, 2, 1, 'webgpu'), RangeError);
  assert.throws(() => orthographic(1, 1, -1, 1, 0, 10, 'webgpu'), RangeError);
  assert.throws(() => project([0, 0, -1], identity(), 0, 10), RangeError);
});

test('ray-plane and ray-box handle parallel, behind, inside and boundary cases', () => {
  const forward = { origin: [0, 0, 5] as Vec3, direction: [0, 0, -1] as Vec3 };
  assert.equal(rayBox(forward, [-1, -1, -1], [1, 1, 1]), 4);
  assert.equal(rayBox({ origin: [0, 0, 0], direction: [0, 1, 0] }, [-1, -1, -1], [1, 1, 1]), 0);
  assert.equal(rayBox({ origin: [2, 0, 5], direction: [0, 0, -1] }, [-1, -1, -1], [1, 1, 1]), null);
  assert.equal(rayBox({ origin: [0, 0, 5], direction: [0, 0, 1] }, [-1, -1, -1], [1, 1, 1]), null);
  assert.equal(rayBox({ origin: [1, 0, 5], direction: [0, 0, -1] }, [-1, -1, -1], [1, 1, 1]), 4);
  assert.equal(rayPlane(forward, [0, 0, 0], [0, 1, 0]), null);
  assert.equal(rayPlane(forward, [0, 0, 6], [0, 0, 1]), null);
  assert.equal(rayPlane(forward, [0, 0, 0], [0, 0, 2]), 5);
});

test('frustum retains analytically exact float32 near/far/side tangencies for both depth conventions', () => {
  const near = 0.1;
  const far = 150;
  const fov = 0.85;
  const aspect = 1.6;
  const sideX = 5 * Math.tan(fov / 2) * aspect;
  const sideY = 5 * Math.tan(fov / 2);
  for (const range of ['webgl', 'webgpu'] as const) {
    const projection = perspective(fov, aspect, near, far, range);
    // These world coordinates come directly from the camera geometry, not
    // from the matrix under test or from its inverse.
    for (const center of [
      [0, 0, -near],
      [0, 0, -far],
      [sideX, 0, -5],
      [-sideX, 0, -5],
      [0, sideY, -5],
      [0, -sideY, -5],
    ] satisfies Vec3[]) {
      assert.equal(sphereInFrustum(center, 0, projection, range), true, `${range}: ${center}`);
    }
    assert.equal(sphereInFrustum([0, 0, -0.05], 0.05, projection, range), true);
    assert.equal(sphereInFrustum([0, 0, -150.25], 0.25, projection, range), true);
    assert.equal(sphereInFrustum([0, 0, -0.05], 0.049, projection, range), false);
    assert.equal(sphereInFrustum([0, 0, -151], 0.25, projection, range), false);
    assert.equal(sphereInFrustum([sideX + 0.01, 0, -5], 0, projection, range), false);
  }
});
