import { Box3 } from '@codexo/exojs/math';
import { Frustum } from '@codexo/exojs/math';
import { Matrix4 } from '@codexo/exojs/math';
import { Plane3 } from '@codexo/exojs/math';
import { Quaternion } from '@codexo/exojs/math';
import { Ray3 } from '@codexo/exojs/math';
import { Sphere3 } from '@codexo/exojs/math';
import { Vector3 } from '@codexo/exojs/math';
import { describe, expect, test } from 'vitest';

const expectVector = (actual: Vector3, expected: readonly number[], precision = 11): void => {
  expect(actual.x).toBeCloseTo(expected[0]!, precision);
  expect(actual.y).toBeCloseTo(expected[1]!, precision);
  expect(actual.z).toBeCloseTo(expected[2]!, precision);
};

describe('spatial vector and quaternion references', () => {
  test.each([1e308, 1e-300, Number.MIN_VALUE])('normalizes finite components of magnitude %s', magnitude => {
    const vector = new Vector3(magnitude, -magnitude, magnitude).normalize();
    expectVector(vector, [1 / Math.sqrt(3), -1 / Math.sqrt(3), 1 / Math.sqrt(3)]);
    expect(new Vector3().normalize().length).toBe(0);
  });

  test('cross products are alias-safe and perpendicular', () => {
    const a = new Vector3(3, -2, 5);
    const b = new Vector3(-1, 4, 2);
    const cross = a.clone().cross(b);
    expectVector(cross, [-24, -11, 10]);
    expect(cross.dot(a)).toBe(0);
    expect(cross.dot(b)).toBe(0);
  });

  test.each([
    { yaw: Math.PI / 2, pitch: 0, roll: 0, input: [1, 0, 0], expected: [0, 0, -1] },
    { yaw: 0, pitch: Math.PI / 2, roll: 0, input: [0, 1, 0], expected: [0, 0, 1] },
    { yaw: 0, pitch: 0, roll: Math.PI / 2, input: [1, 0, 0], expected: [0, 1, 0] },
  ])('matches an independent quarter-turn reference %#', ({ yaw, pitch, roll, input, expected }) => {
    const matrix = new Matrix4().compose(new Vector3(), new Quaternion().setFromEuler(yaw, pitch, roll), new Vector3(1, 1, 1));
    expectVector(matrix.transformPoint(new Vector3(input[0], input[1], input[2]), new Vector3()), expected);
  });

  test('quaternion axis rotation agrees with Rodrigues rotation', () => {
    const axis = new Vector3(2, 3, -4).normalize();
    const point = new Vector3(-3, 5, 2);
    const angle = 1.17;
    const reference = point.clone().multiplyScalar(Math.cos(angle));
    reference.addScaledVector(axis.clone().cross(point), Math.sin(angle));
    reference.addScaledVector(axis, axis.dot(point) * (1 - Math.cos(angle)));
    const matrix = new Matrix4().compose(new Vector3(), new Quaternion().setFromAxisAngle(axis, angle), new Vector3(1, 1, 1));
    expectVector(matrix.transformPoint(point, new Vector3()), [reference.x, reference.y, reference.z]);
  });

  test('slerp takes the shortest arc and accepts antipodal and scaled quaternions', () => {
    const halfway = new Quaternion().slerp(new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), Math.PI), 0.5);
    const matrix = new Matrix4().compose(new Vector3(), halfway, new Vector3(1, 1, 1));
    expectVector(matrix.transformPoint(new Vector3(1, 0, 0), new Vector3()), [0, 0, -1]);
    const value = new Quaternion(1e300, -2e300, 3e300, 4e300).normalize();
    const opposite = new Quaternion(-value.x, -value.y, -value.z, -value.w);
    const result = value.clone().slerp(opposite, 0.37);
    expect(Math.abs(result.x * value.x + result.y * value.y + result.z * value.z + result.w * value.w)).toBeCloseTo(1, 14);
  });

  // Powers of two scale exactly. Squares leave the double range below 2 ** -537 and above 2 ** 511.
  const magnitudes = [-1074, -1040, -600, -540, -400, -335, -334, -20, 0, 20, 329, 330, 400, 510, 512, 700, 1021].map(
    exponent => 2 ** exponent,
  );

  test.each(magnitudes)('normalizes rotations and axes of magnitude %s to the same unit values', magnitude => {
    const norm = Math.sqrt(30);
    const { x, y, z, w } = new Quaternion(magnitude, -2 * magnitude, 3 * magnitude, 4 * magnitude).normalize();
    expect(x).toBeCloseTo(1 / norm, 15);
    expect(y).toBeCloseTo(-2 / norm, 15);
    expect(z).toBeCloseTo(3 / norm, 15);
    expect(w).toBeCloseTo(4 / norm, 15);

    const axis = new Vector3(magnitude, -2 * magnitude, 2 * magnitude);
    const turned = new Quaternion().setFromAxisAngle(axis, 1.3);
    const sine = Math.sin(0.65);
    expect(turned.x).toBeCloseTo(sine / 3, 15);
    expect(turned.y).toBeCloseTo((-2 * sine) / 3, 15);
    expect(turned.z).toBeCloseTo((2 * sine) / 3, 15);
    expectVector(axis.normalize(), [1 / 3, -2 / 3, 2 / 3], 15);
  });

  test('slerp gives the same rotation for every pair of input magnitudes', () => {
    const start = [1, -2, 3, 4] as const;
    const end = [-2, 1, 1, 3] as const;
    const reference = new Quaternion(...start).slerp(new Quaternion(...end), 0.37);
    expect(Math.hypot(reference.x, reference.y, reference.z, reference.w)).toBeCloseTo(1, 15);

    for (const a of magnitudes) {
      for (const b of magnitudes) {
        const target = new Quaternion(end[0] * b, end[1] * b, end[2] * b, end[3] * b);
        const result = new Quaternion(start[0] * a, start[1] * a, start[2] * a, start[3] * a).slerp(target, 0.37);
        expect(result.x).toBeCloseTo(reference.x, 14);
        expect(result.y).toBeCloseTo(reference.y, 14);
        expect(result.z).toBeCloseTo(reference.z, 14);
        expect(result.w).toBeCloseTo(reference.w, 14);
        expect(target.w).toBe(end[3] * b);
      }
    }
  });

  test('normalization keeps the dominant component beside negligible ones', () => {
    for (const [large, small] of [
      [1, 2 ** -1074],
      [2 ** 1000, 2 ** -1000],
      [2 ** -400, 2 ** -1000],
      [2 ** 400, 2 ** 100],
    ] as const) {
      const { x, y, z, w } = new Quaternion(small, 0, -large, 0).normalize();
      expect([x, y, z, w]).toEqual([small / large, 0, -1, 0]);
    }
  });

  test('invalid quaternion and vector normalizations fail explicitly', () => {
    expect(() => new Quaternion().setFromAxisAngle(new Vector3(), 1)).toThrow(RangeError);
    expect(() => new Vector3(Infinity, 0, 0).normalize()).toThrow(RangeError);

    for (const [x, w] of [
      [0, 0],
      [NaN, 1],
      [1, Infinity],
      [-Infinity, NaN],
    ] as const) {
      const invalid = new Quaternion(x, 0, 0, w);
      const valid = new Quaternion(0, 2, 0, 0);
      expect(() => invalid.normalize()).toThrow(RangeError);
      expect(() => invalid.slerp(valid, 0.5)).toThrow(RangeError);
      expect(() => valid.slerp(invalid, 0.5)).toThrow(RangeError);
      expect([invalid.x, invalid.w]).toEqual([x, w]);
      expect(valid.y).toBe(2);
    }
  });
});

describe('homogeneous matrix references', () => {
  test('scaled quaternion composition matches Rodrigues rotation throughout the finite range', () => {
    const scales = [Number.MIN_VALUE, 1e-300, 1e-100, 1, 1e100, 1e300, Number.MAX_VALUE];
    const origin = new Vector3(4, -3, 0.5);
    const position = new Vector3(7, -11, 13);
    const point = new Vector3(-3, 5, 2);
    const scale = new Vector3(-2, 3, 0.25);

    for (const magnitude of scales) {
      for (let index = 0; index < 32; index++) {
        const rotation = new Quaternion(
          Math.sin(index * 2.4) * magnitude,
          Math.cos(index * 3.1) * magnitude,
          Math.sin(index * 1.3) * magnitude,
          (index % 2 === 0 ? 1 : -1) * magnitude,
        );
        const axis = new Vector3(rotation.x / magnitude, rotation.y / magnitude, rotation.z / magnitude);
        const angle = 2 * Math.atan2(axis.length, rotation.w / magnitude);
        axis.normalize();
        const local = point.clone().subtract(origin);
        local.set(local.x * scale.x, local.y * scale.y, local.z * scale.z);
        const expected = local.clone().multiplyScalar(Math.cos(angle));
        expected.addScaledVector(axis.clone().cross(local), Math.sin(angle));
        expected.addScaledVector(axis, axis.dot(local) * (1 - Math.cos(angle)));
        expected.add(position);
        const actual = new Matrix4().compose(position, rotation, scale, origin).transformPoint(point, new Vector3());
        expectVector(actual, [expected.x, expected.y, expected.z], 11);
      }
    }
  });

  test('composition rejects invalid inputs without changing the receiver', () => {
    const position = { x: 7, y: 11, z: 13 };
    const rotation = { x: 0, y: 0, z: 0, w: 1 };
    const scale = { x: -2, y: 3, z: 5 };
    const matrix = new Matrix4().compose(position, rotation, scale);
    const before = [...matrix.elements];

    for (const invalid of [0, NaN, Infinity, -Infinity]) {
      expect(() => matrix.compose(position, { ...rotation, w: invalid }, scale)).toThrow(RangeError);
      expect([...matrix.elements]).toEqual(before);
    }

    for (const invalid of [NaN, Infinity, -Infinity]) {
      expect(() => matrix.compose({ ...position, z: invalid }, rotation, scale)).toThrow(RangeError);
      expect(() => matrix.compose(position, rotation, { ...scale, y: invalid })).toThrow(RangeError);
      expect([...matrix.elements]).toEqual(before);
    }

    expect(() => matrix.compose(position, rotation, scale, { x: Number.MAX_VALUE, y: 0, z: 0 })).toThrow(RangeError);
    expect([...matrix.elements]).toEqual(before);
  });

  test('composes pivot, reflection, nonuniform scaling and rotation in the documented order', () => {
    const matrix = new Matrix4().compose(
      new Vector3(7, 11, 13),
      new Quaternion().setFromEuler(Math.PI / 2),
      new Vector3(-2, 3, 5),
      new Vector3(1, 2, 3),
    );
    // (3, 4, 5) - origin = (2, 2, 2); scale = (-4, 6, 10); yaw = (10, 6, 4).
    expectVector(matrix.transformPoint(new Vector3(3, 4, 5), new Vector3()), [17, 17, 17]);
  });

  test('inverts a non-affine matrix against its analytic inverse', () => {
    const matrix = new Matrix4().fromArray([1, 0, 0, 0, 2, 2, 0, 0, 3, 3, 3, 0, 4, 4, 4, 4]);
    const inverse = matrix.clone().invert();
    const expected = [1, 0, 0, 0, -1, 0.5, 0, 0, 0, -0.5, 1 / 3, 0, 0, 0, -1 / 3, 0.25];
    expected.forEach((value, index) => expect(inverse.elements[index]).toBeCloseTo(value, 14));
    const product = matrix.multiply(inverse).elements;
    product.forEach((value, index) => expect(value).toBeCloseTo(index % 5 === 0 ? 1 : 0, 14));
  });

  test.each([1e-300, 1e300, -1e-250])('inverts extreme finite diagonal scales %s without determinant overflow', scale => {
    const matrix = new Matrix4().compose(new Vector3(), new Quaternion(), new Vector3(scale, 1 / scale, -2));
    const inverse = matrix.clone().invert();
    expect(inverse.elements[0]).toBe(1 / scale);
    expect(Math.abs(inverse.elements[5]! / scale - 1)).toBeLessThan(3 * Number.EPSILON);
    expect(inverse.elements[10]).toBe(-0.5);
  });

  test('singular and unrepresentable inversion preserves its input', () => {
    for (const scale of [0, Number.MIN_VALUE]) {
      const matrix = new Matrix4().compose(new Vector3(1, 2, 3), new Quaternion(), new Vector3(scale, 1, 1));
      const before = [...matrix.elements];
      expect(() => matrix.invert()).toThrow(RangeError);
      expect([...matrix.elements]).toEqual(before);
    }
  });

  test('local matrix reads do not alter multiplication and aliasing semantics', () => {
    const a = new Matrix4().compose(new Vector3(2, 3, 4), new Quaternion().setFromEuler(0.7, -0.2, 0.3), new Vector3(2, 3, -1));
    const b = new Matrix4().compose(new Vector3(-1, 5, 8), new Quaternion().setFromEuler(-0.3, 0.6, 0.1), new Vector3(1, 2, 4));
    const point = new Vector3(7, -2, 3);
    const reference = a.transformPoint(b.transformPoint(point, new Vector3()), new Vector3());
    const out = b.clone().premultiply(a).transformPoint(point, new Vector3());
    expectVector(out, [reference.x, reference.y, reference.z]);
  });

  test('infinite homogeneous points fail without changing output', () => {
    const matrix = new Matrix4().makePerspective(1, 1, 0.1, 100);
    const out = new Vector3(3, 4, 5);
    expect(() => matrix.transformPoint(new Vector3(), out)).toThrow(RangeError);
    expectVector(out, [3, 4, 5]);
  });

  test.each(['webgl2', 'webgpu'] as const)('maps near/far projection planes correctly for %s', depth => {
    for (const matrix of [
      new Matrix4().makePerspective(Math.PI / 2, 2, 2, 10, depth),
      new Matrix4().makeOrthographic(-4, 4, -2, 2, 2, 10, depth),
    ]) {
      expect(matrix.transformPoint(new Vector3(0, 0, -2), new Vector3()).z).toBeCloseTo(depth === 'webgpu' ? 0 : -1, 12);
      expect(matrix.transformPoint(new Vector3(0, 0, -10), new Vector3()).z).toBeCloseTo(1, 12);
    }
  });
});

describe('spatial bounds, frusta and picking', () => {
  test('affine AABBs enclose all corners after shear and reflection', () => {
    const box = new Box3(new Vector3(-1, -2, -3), new Vector3(2, 4, 6));
    const matrix = new Matrix4().fromArray([-2, 0, 1, 0, 3, 2, -1, 0, 1, 4, 3, 0, 7, 8, 9, 1]);
    const transformed = box.clone().applyMatrix4(matrix);
    expectVector(transformed.min, [-6, -8, -5]);
    expectVector(transformed.max, [27, 40, 31]);
    expect(new Box3().applyMatrix4(matrix).empty).toBe(true);
    expect(transformed.intersectsBox(new Box3())).toBe(false);
  });

  test('sheared bounding spheres remain conservative', () => {
    const matrix = new Matrix4().fromArray([1, 0, 0, 0, 2, 1, 0, 0, 0, 0, -3, 0, 7, 8, 9, 1]);
    const sphere = new Sphere3(new Vector3(), 1).applyMatrix4(matrix);

    for (let index = 0; index < 100; index++) {
      const point = new Vector3(Math.sin(index * 2.4), Math.cos(index * 3.1), Math.sin(index * 1.3)).normalize();
      expect(sphere.containsPoint(matrix.transformPoint(point, point))).toBe(true);
    }
  });

  test.each(['webgl2', 'webgpu'] as const)('frustum decisions match homogeneous clip inequalities for %s', depth => {
    const projection = new Matrix4().makePerspective(0.9, 1.4, 0.3, 80, depth);
    const view = new Matrix4().makeLookAt(new Vector3(4, 7, 9), new Vector3(1, 2, -3), new Vector3(0, 1, 0));
    const matrix = projection.multiply(view);
    const frustum = new Frustum().setFromProjectionMatrix(matrix, depth);
    const m = matrix.elements;

    for (let index = 0; index < 200; index++) {
      const point = new Vector3(Math.sin(index * 2.13) * 70, Math.sin(index * 1.17) * 50, Math.cos(index * 3.21) * 90);
      const x = m[0]! * point.x + m[4]! * point.y + m[8]! * point.z + m[12]!;
      const y = m[1]! * point.x + m[5]! * point.y + m[9]! * point.z + m[13]!;
      const z = m[2]! * point.x + m[6]! * point.y + m[10]! * point.z + m[14]!;
      const w = m[3]! * point.x + m[7]! * point.y + m[11]! * point.z + m[15]!;
      const expected = x >= -w && x <= w && y >= -w && y <= w && z >= (depth === 'webgpu' ? 0 : -w) && z <= w;
      expect(frustum.containsPoint(point)).toBe(expected);
    }
  });

  test('frustum accepts an infinite far plane and rejects empty bounds', () => {
    const frustum = new Frustum().setFromProjectionMatrix(new Matrix4().makePerspective(1, 1, 0.1, Infinity));
    expect(frustum.containsPoint(new Vector3(0, 0, -1e200))).toBe(true);
    expect(frustum.intersectsBox(new Box3())).toBe(false);
    expect(frustum.intersectsSphere(new Sphere3())).toBe(false);
    expect(frustum.intersectsSphere(new Sphere3(new Vector3(0, 0, -10), 1))).toBe(true);
  });

  test('ray slabs handle axis-parallel rays exactly on and outside a face', () => {
    const box = new Box3(new Vector3(-1, -1, -1), new Vector3(1, 1, 1));
    const ray = new Ray3(new Vector3(1, 0, 4), new Vector3(0, 0, -1));
    expect(ray.distanceToBox(box)).toBe(3);
    ray.origin.x = 2;
    expect(ray.distanceToBox(box)).toBeNull();
    ray.origin.set(0, 0, 0);
    expect(ray.distanceToBox(box)).toBe(0);
  });

  test.each([1, -1])('preserves the nearest box face from a distant finite origin with direction sign %s', sign => {
    const box = new Box3(new Vector3(0.1, -1, -1), new Vector3(0.2, 1, 1));
    const ray = new Ray3(new Vector3(sign * 1e16, 0, 0), new Vector3(-sign, 0, 0));
    const out = new Vector3();
    expect(ray.distanceToBox(box)).toBe(1e16);
    expect(ray.intersectBox(box, out)).toBe(out);
    expectVector(out, [sign > 0 ? 0.2 : 0.1, 0, 0]);
    expect(box.containsPoint(out)).toBe(true);
  });

  test('preserves distant oblique box corners and the existing inside-volume convention', () => {
    const box = new Box3(new Vector3(0.1, 0.1, 0.1), new Vector3(0.2, 0.2, 0.2));
    const ray = new Ray3(new Vector3(1e16, 1e16, 1e16), new Vector3(-1, -1, -1));
    const out = new Vector3();
    expect(ray.intersectBox(box, out)).toBe(out);
    expectVector(out, [0.2, 0.2, 0.2]);
    expect(box.containsPoint(out)).toBe(true);
    ray.origin.set(0.15, 0.15, 0.15);
    expect(ray.intersectBox(box, out)).toBe(out);
    expectVector(out, [0.15, 0.15, 0.15]);
  });

  test('preserves axis-aligned and oblique plane offsets from distant ray origins', () => {
    const out = new Vector3();
    const ray = new Ray3(new Vector3(1e16, 0, 0), new Vector3(-1, 0, 0));
    expect(ray.intersectPlane(new Plane3(new Vector3(1, 0, 0), -0.2), out)).toBe(out);
    expectVector(out, [0.2, 0, 0]);
    ray.set(new Vector3(1e16, 1e16, 1e16), new Vector3(-1, -1, -1));
    expect(ray.intersectPlane(new Plane3(new Vector3(1, 1, 1), -0.6), out)).toBe(out);
    expectVector(out, [0.2, 0.2, 0.2]);
  });

  test('documents unrepresentable box parameters with an atomic failure', () => {
    const box = new Box3(new Vector3(-1.6e308, -1, -1), new Vector3(-1.5e308, 1, 1));
    const ray = new Ray3(new Vector3(1e308, 0, 0), new Vector3(-1, 0, 0));
    const out = new Vector3(3, 5, 7);
    expect(ray.distanceToBox(box)).toBe(Infinity);
    expect(() => ray.intersectBox(box, out)).toThrow(RangeError);
    expectVector(out, [3, 5, 7]);
  });

  test('keeps finite large plane and box intersections when unscaled cross products overflow', () => {
    const ray = new Ray3(new Vector3(1e308, 1e308, 1e308), new Vector3(1, -1, 0));
    const out = new Vector3();
    expect(ray.intersectPlane(new Plane3(new Vector3(1, 0, 0), -1.5e308), out)).toBe(out);
    expect(out.x / 1e308).toBeCloseTo(1.5, 12);
    expect(out.y / 1e308).toBeCloseTo(0.5, 12);
    expect(out.z / 1e308).toBeCloseTo(1, 12);
    const box = new Box3(new Vector3(1.4e308, 0.4e308, 0.9e308), new Vector3(1.6e308, 0.6e308, 1.1e308));
    expect(ray.intersectBox(box, out)).toBe(out);
    expect(out.x / 1e308).toBeCloseTo(1.4, 12);
    expect(out.y / 1e308).toBeCloseTo(0.6, 12);
    expect(out.z / 1e308).toBeCloseTo(1, 12);
    expect(box.containsPoint(out)).toBe(true);
  });

  test('plane, sphere and triangle intersections distinguish volume and exact surface', () => {
    const ray = new Ray3(new Vector3(0, 0, 5), new Vector3(0, 0, -1));
    const out = new Vector3();
    expectVector(ray.intersectPlane(new Plane3(new Vector3(0, 0, 1), -2), out)!, [0, 0, 2]);
    expectVector(ray.intersectSphere(new Sphere3(new Vector3(), 1), out)!, [0, 0, 1]);
    const a = new Vector3(-1, -1, 0);
    const b = new Vector3(1, -1, 0);
    const c = new Vector3(0, 1, 0);
    expectVector(ray.intersectTriangle(a, b, c, out, true)!, [0, 0, 0]);
    expect(ray.intersectTriangle(a, c, b, out, true)).toBeNull();
    ray.origin.set(0.9, 0.9, 5);
    expect(ray.intersectBox(new Box3(new Vector3(-1, -1, 0), new Vector3(1, 1, 0)), out)).not.toBeNull();
    expect(ray.intersectTriangle(a, b, c, out)).toBeNull();
  });

  test.each([1e-300, 1e-200, 1, 1e200, 1e300])('intersects analytic spheres and triangles at finite scale %s', scale => {
    const ray = new Ray3(new Vector3(0, 0, scale * 5), new Vector3(0, 0, -1));
    const out = new Vector3(17, 19, 23);
    expect(ray.intersectSphere(new Sphere3(new Vector3(), scale), out)).toBe(out);
    expect(out.x).toBe(0);
    expect(out.y).toBe(0);
    expect(out.z / scale).toBeCloseTo(1, 12);
    const a = new Vector3(-scale, -scale, 0);
    const b = new Vector3(scale, -scale, 0);
    const c = new Vector3(0, scale, 0);
    expect(ray.intersectTriangle(a, b, c, out, true)).toBe(out);
    expectVector(out, [0, 0, 0]);
    expect(ray.intersectTriangle(a, c, b, out, true)).toBeNull();
  });

  test('keeps a small distant sphere surface and resolves transverse misses without discriminant cancellation', () => {
    const out = new Vector3();

    for (const [distance, radius] of [
      [1e9, 1],
      [1e200, 1e-200],
    ]) {
      const ray = new Ray3(new Vector3(0, 0, distance), new Vector3(0, 0, -1));
      const sphere = new Sphere3(new Vector3(), radius);
      expect(ray.intersectSphere(sphere, out)).toBe(out);
      expect(out.z).toBe(radius);
      ray.origin.x = radius * 2;
      expect(ray.intersectSphere(sphere, out)).toBeNull();
      ray.origin.x = radius;
      expect(ray.intersectSphere(sphere, out)).toBe(out);
      expect(out.x).toBe(radius);
      expect(out.z).toBe(0);
    }
  });

  test('intersects huge opposing finite sphere coordinates without overflowing their difference', () => {
    const ray = new Ray3(new Vector3(1e308, 0, 0), new Vector3(-1, 0, 0));
    const sphere = new Sphere3(new Vector3(-1e308, 0, 0), 1e308);
    expectVector(ray.intersectSphere(sphere, new Vector3())!, [0, 0, 0]);
  });

  test('matches an oblique analytic 3-4-5 sphere chord with a mutable nonunit ray direction', () => {
    const direction = new Vector3(2, 3, -4).normalize();
    const offset = new Vector3(0, -0.8, -0.6);
    const center = new Vector3(7, -11, 13);
    const origin = center.clone().addScaledVector(direction, -12).addScaledVector(offset, 3);
    const expected = center.clone().addScaledVector(offset, 3).addScaledVector(direction, -4);
    const ray = new Ray3(origin, direction);
    const out = new Vector3();
    const sphere = new Sphere3(center, 5);
    expect(ray.intersectSphere(sphere, out)).toBe(out);
    expect(out.distanceTo(expected)).toBeLessThan(1e-12);
    ray.direction.multiplyScalar(7);
    expect(ray.intersectSphere(sphere, out)).toBe(out);
    expect(out.distanceTo(expected)).toBeLessThan(1e-12);
  });

  test('intersects a tiny triangle from a very distant ray origin and preserves barycentric coordinates', () => {
    const scale = 1e-200;
    const ray = new Ray3(new Vector3(0, -scale * 0.5, 1e200), new Vector3(0, 0, -1));
    const out = new Vector3();
    expect(ray.intersectTriangle(new Vector3(-scale, -scale, 0), new Vector3(scale, -scale, 0), new Vector3(0, scale, 0), out)).toBe(out);
    expect(out.x).toBe(0);
    expect(out.y / scale).toBeCloseTo(-0.5, 12);
    expect(out.z).toBe(0);
    ray.direction.z = 1;
    expect(ray.intersectTriangle(new Vector3(-scale, -scale, 0), new Vector3(scale, -scale, 0), new Vector3(0, scale, 0), out)).toBeNull();
  });

  test('rejects unrepresentable ray points without mutating the output', () => {
    const ray = new Ray3(new Vector3(1e308, 0, 0), new Vector3(1, 0, 0));
    const out = new Vector3(3, 5, 7);
    expect(() => ray.at(Infinity, out)).toThrow(RangeError);
    expect(() => ray.at(1e308, out)).toThrow(RangeError);
    expectVector(out, [3, 5, 7]);
  });
});
