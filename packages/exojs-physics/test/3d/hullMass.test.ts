import { createConvexHull3D, PhysicsBody3D, PhysicsWorld3D } from '@codexo/exojs/physics/3d';
import type { Vector3Like } from '@codexo/exojs/spatial';
import { describe, expect, it } from 'vitest';

import { v } from './fixtures';

const expectVector = (actual: Vector3Like, expected: Vector3Like, digits = 8): void => {
  expect(actual.x).toBeCloseTo(expected.x, digits);
  expect(actual.y).toBeCloseTo(expected.y, digits);
  expect(actual.z).toBeCloseTo(expected.z, digits);
};

const tetrahedron = (x = 0) => [v(x), v(x + 2), v(x, 4), v(x, 0, 6)];

describe('convex solid properties', () => {
  it.each([0, 1e8])('recovers the centroid and full tensor of a right tetrahedron at x = %s', x => {
    const shape = createConvexHull3D(tetrahedron(x));
    expect(shape.volume).toBeCloseTo(8, 10);
    expectVector(shape.center, v(x + 0.5, 1, 1.5), 6);

    // For a uniform simplex with intercepts a_i, E[x_i^2] = a_i^2/10 and E[x_i x_j] = a_i a_j/20.
    // At mass 20 the centroidal tensor has diagonal (39,30,15), upper triangle (2,3,6).
    // Multiplication by (2,-3,4) gives (84,-62,48). Cycle coordinates with a 120 degree local rotation.
    const world = new PhysicsWorld3D({ gravity: v() });
    const body = world.add(new PhysicsBody3D({ shape, mass: 20, localRotation: { x: 0.5, y: 0.5, z: 0.5, w: 0.5 } }));
    body.applyAngularImpulse(v(48, 84, -62));
    expectVector(body.angularVelocity, v(4, 2, -3));
    expectVector(body.colliderPosition, v());
  });

  it('owns a centered, outward, closed surface independent of repeated and interior samples', () => {
    const points = [v(0.2, 0.3, 0.4), v(0, 0, 3), v(1, 2, 3), v(0, -2, -3)];

    for (const x of [-1, 1]) {
      for (const y of [-2, 2]) {
        for (const z of [-3, 3]) {
          points.push(v(x, y, z));
        }
      }
    }

    const shape = createConvexHull3D(points);

    for (const p of points) {
      p.x = NaN;
    }

    expect(shape.volume).toBeCloseTo(48, 10);
    expectVector(shape.center, v());
    const directed = new Set<string>();

    for (const face of shape.faces) {
      const { normal: n, indices } = face;
      const projection = (point: Vector3Like) => n.x * point.x + n.y * point.y + n.z * point.z;
      const plane = projection(shape.vertices[indices[0]!]!);
      expect(Math.hypot(n.x, n.y, n.z)).toBeCloseTo(1, 10);
      expect(plane).toBeGreaterThan(0);

      for (const vertex of shape.vertices) {
        expect(projection(vertex)).toBeLessThanOrEqual(plane + 1e-9);
      }

      let twiceArea = 0;

      for (let i = 0; i < indices.length; i++) {
        const j = indices[i]!;
        const k = indices[(i + 1) % indices.length]!;
        const a = shape.vertices[j]!,
          b = shape.vertices[k]!;
        expect(projection(a)).toBeCloseTo(plane, 9);
        twiceArea += n.x * (a.y * b.z - a.z * b.y) + n.y * (a.z * b.x - a.x * b.z) + n.z * (a.x * b.y - a.y * b.x);
        expect(directed.has(`${j}/${k}`)).toBe(false);
        directed.add(`${j}/${k}`);
      }

      expect(twiceArea).toBeGreaterThan(0);
    }

    for (const edge of directed) {
      expect(directed.has(edge.split('/').reverse().join('/'))).toBe(true);
    }

    expect(shape.vertices.length - directed.size / 2 + shape.faces.length).toBe(2);

    const body = new PhysicsWorld3D().add(new PhysicsBody3D({ shape, mass: 3 }));
    body.applyAngularImpulse(v(13, 10, 5));
    expectVector(body.angularVelocity, v(1, 1, 1));
  });

  it('combines numerically coplanar samples from a distant, rotated rectangular prism', () => {
    const c = Math.cos(0.17);
    const s = Math.sin(0.17);
    const samples = [];

    for (const z of [0, 1]) {
      for (let i = 0; i < 3; i++) {
        for (let j = 0; j < 3; j++) {
          samples.push(v(1e7 + i * c - j * s, 1e7 + i * s + j * c, z));
        }
      }
    }

    const shape = createConvexHull3D(samples);
    expect(shape.volume).toBeCloseTo(4, 7);
    expectVector(shape.center, v(1e7 + c - s, 1e7 + s + c, 0.5), 7);
    expect(shape.vertices).toHaveLength(8);
    expect(shape.faces).toHaveLength(6);
  });

  it('rejects non-finite and lower-dimensional point clouds', () => {
    for (const points of [
      [],
      [v(), v(), v(), v(1)],
      [v(), v(1), v(2), v(3)],
      [v(), v(1), v(1, 1), v(0, 1)],
      [...tetrahedron(), v(NaN)],
      [...tetrahedron(), v(0, Infinity)],
    ]) {
      expect(() => createConvexHull3D(points)).toThrow();
    }
  });
});
