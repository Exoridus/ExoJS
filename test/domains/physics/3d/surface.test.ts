import {
  cookGeometry3D,
  createConvexHull3D,
  createHeightfield3D,
  createTriangleMesh3D,
  PhysicsBody3D,
  PhysicsWorld3D,
} from '@codexo/exojs/physics/3d';
import { Geometry3D } from '@codexo/exojs/rendering/3d';
import { describe, expect, it } from 'vitest';

import { box, capsule, sphere, step, turnZ, v } from './fixtures';

const rectangle = () =>
  createTriangleMesh3D({
    vertices: [-4, 0, -3, 4, 0, -3, -4, 0, 3, 4, 0, 3],
    indices: [0, 2, 1, 1, 2, 3],
  });

const flatGrid = () => createHeightfield3D({ columns: 9, rows: 7, heights: new Float32Array(63) });
const prism = () => createConvexHull3D([-0.5, 0.5].flatMap(x => [-0.25, 0.25].flatMap(y => [-0.75, 0.75].map(z => v(x, y, z)))));

// Evaluate the two piecewise-linear height functions for every cell.
// Intersecting a parametric line with y=h(x,z) is a scalar linear solve.
const hillside = () => {
  const columns = 17,
    rows = 11,
    spacingX = 1.5,
    spacingZ = 0.75;
  const heights = Array.from({ length: columns * rows }, (_, i) => Math.sin(i * 7.3) * 0.75 + 0.5 * Math.cos(i * 0.6));
  const vertices: number[] = [],
    indices: number[] = [];
  const faces: Array<ReturnType<typeof v> & { sx: number; sz: number; sign: number }> = [];

  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < columns; col++) {
      const i = row * columns + col;
      vertices.push(col * spacingX, heights[i], row * spacingZ, 99);

      if (col + 1 === columns || row + 1 === rows) {
        continue;
      }

      indices.push(i, i + columns, i + 1, i + 1, i + columns, i + columns + 1);

      for (const sign of [1, -1]) {
        const base = sign === 1 ? i : i + columns + 1;
        faces.push({
          x: vertices[i * 4] + (sign === 1 ? 0 : spacingX),
          z: vertices[i * 4 + 2] + (sign === 1 ? 0 : spacingZ),
          y: heights[base],
          sx: ((heights[base + sign] - heights[base]) * sign) / spacingX,
          sz: ((heights[base + columns * sign] - heights[base]) * sign) / spacingZ,
          sign,
        });
      }
    }
  }

  const ray = (p: ReturnType<typeof v>, d: ReturnType<typeof v>) => {
    let best = Infinity;

    for (const { x, y, z, sx, sz, sign } of faces) {
      const t = (y + (p.x - x) * sx + (p.z - z) * sz - p.y) / (d.y - sx * d.x - sz * d.z);
      const u = (sign * (p.x + t * d.x - x)) / spacingX,
        b = (sign * (p.z + t * d.z - z)) / spacingZ;

      if (t >= 0 && u >= 0 && b >= 0 && u + b <= 1) {
        best = Math.min(best, t);
      }
    }

    return best * Math.hypot(d.x, d.y, d.z);
  };

  const mesh = createTriangleMesh3D({ vertices, indices, stride: 4 });
  const terrain = createHeightfield3D({ columns, rows, heights, spacingX, spacingZ });
  heights.fill(0);
  vertices.fill(NaN);
  indices.fill(0);

  return { mesh, terrain, ray };
};

describe('static triangle surfaces', () => {
  it('cooks an independent snapshot of a spatial mesh with a custom byte stride', () => {
    const data = new Float32Array(3 * 16);
    data.set([2, 0, 0], 16);
    data.set([0, 0, 2], 32);
    const indices = new Uint16Array([0, 2, 1]);
    const source = new Geometry3D(data, indices, 'terrain', { stride: 64 });
    const shape = cookGeometry3D(source);
    source.destroy();
    expect(() => cookGeometry3D(source)).toThrow();
    data.fill(0);
    indices.fill(0);

    for (const y of [2, 4]) {
      const world = new PhysicsWorld3D();
      world.add(new PhysicsBody3D({ type: 'static', shape, position: v(0, y) }));
      expect(world.castRay(v(0.5, 6, 0.5), v(0, -1), 8)?.distance).toBeCloseTo(6 - y, 8);
      world.destroy();
    }
  });

  it('keeps two support normals and one event lifetime at a crease', () => {
    const shape = createTriangleMesh3D({
      vertices: [0, 0, -2, 2, 0, -2, 0, 0, 2, 2, 0, 2, 0, 2, -2, 0, 2, 2],
      indices: [0, 2, 1, 1, 2, 3, 2, 0, 4, 2, 4, 5],
    });
    const world = new PhysicsWorld3D({ gravity: v(-7, -7) });
    const support = world.add(new PhysicsBody3D({ shape, type: 'static' }));
    const ball = world.add(new PhysicsBody3D({ shape: sphere(), position: v(0.5, 0.5, 0) }));
    const events: string[] = [];
    world.onEvent(e => events.push(e.type));
    step(world, 180);
    expect(ball.sleeping).toBe(true);
    const normals = new Set<string>();
    world.forEachContact((_a, _b, _p, n) => normals.add(n.x > 0.99 ? 'wall' : n.y > 0.99 ? 'floor' : 'other'));
    expect(normals).toEqual(new Set(['wall', 'floor']));
    support.destroy();
    world.step(1 / 60);
    expect(ball.sleeping).toBe(false);
    expect(events).toEqual(['collisionenter', 'collisionexit']);
  });

  it('rejects malformed triangles, inconsistent shared edges, degenerate grids and moving concave bodies', () => {
    const vertices = [0, 0, 0, 1, 0, 0, 0, 0, 1, 1, 0, 1, 2, 0, 0];

    for (const indices of [
      [0, 1],
      [0, 1, 5],
      [0, 1, 1],
      [0, 1, 4],
      [0, 2, 1, 2, 1, 3],
      [0, 1.5, 2],
    ]) {
      expect(() => createTriangleMesh3D({ vertices, indices })).toThrow();
    }

    for (const heights of [
      [0, 1, 2],
      [0, NaN, 1, 2],
    ]) {
      expect(() => createHeightfield3D({ columns: 2, rows: 2, heights })).toThrow();
    }

    expect(() => createHeightfield3D({ columns: 2, rows: 2, heights: [0, 1, 2, 3], spacingX: 0 })).toThrow();
    const world = new PhysicsWorld3D();

    for (const shape of [rectangle(), flatGrid()]) {
      expect(() => world.add(new PhysicsBody3D({ shape }))).toThrow();
      expect(() => world.add(new PhysicsBody3D({ type: 'kinematic', shape }))).toThrow();
    }

    expect(world.bodies).toHaveLength(0);
  });

  it('matches brute-force oblique ray distances on an indexed mesh and its non-square source grid after input disposal', () => {
    const { mesh, terrain, ray } = hillside();

    for (const shape of [mesh, terrain]) {
      const world = new PhysicsWorld3D();
      const body = world.add(new PhysicsBody3D({ shape, type: 'static' }));
      let hits = 0;

      for (let i = 1; i <= 100; i++) {
        const origin = v(((i * 11.2) % 29) - 2.1, i % 2 ? 4 : -4, ((i * 1.19) % 10) - 1);
        const direction = v(0.8 * Math.cos(1.2 * i), i % 2 ? -1 : 1, 0.3 * Math.sin(2.5 * i));
        const expected = ray(origin, direction);
        const hit = world.castRay(origin, direction, 12);

        if (!Number.isFinite(expected)) {
          expect(hit).toBeNull();
          continue;
        }

        hits++;
        expect(hit?.body).toBe(body);
        expect(hit?.distance).toBeCloseTo(expected, 5);
        const n = hit!.normal;
        expect(n.x * direction.x + n.y * direction.y + n.z * direction.z).toBeLessThan(0);
      }

      expect(hits).toBeGreaterThan(40);
    }
  });

  it('queries the displaced rotated surface from both sides and distinguishes its open boundary', () => {
    const shape = rectangle();
    const world = new PhysicsWorld3D();
    const wall = world.add(new PhysicsBody3D({ type: 'static', shape, position: v(1e7, 0, 0), rotation: turnZ(Math.PI / 2) }));

    for (const sign of [-1, 1]) {
      const hit = world.castRay(v(1e7 + 2 * sign, 1, 1), v(-sign), 3);
      expect(hit?.body).toBe(wall);
      expect(hit?.distance).toBeCloseTo(2, 7);
      expect(hit?.normal.x).toBeCloseTo(sign, 7);
    }

    // Edge gap .3 along Y and .4 along X gives a Euclidean clearance of .5.
    const position = v(1e7 + 0.4, 4.3, 0);
    expect(world.overlapShape({ shape: sphere(0.499), position })).toHaveLength(0);
    expect(world.overlapShape({ shape: sphere(0.501), position })).toEqual([wall]);
    wall.teleport(v());
    expect(world.castRay(v(1e7 + 2), v(-1), 3)).toBeNull();
  });

  it('crosses internal edges smoothly without injecting lateral impulses', () => {
    for (const shape of [rectangle(), flatGrid()]) {
      for (const [load, height] of [
        [sphere(0.25), 0.25],
        [capsule(), 0.75],
        [box(), 0.5],
        [prism(), 0.25],
      ] as const) {
        const world = new PhysicsWorld3D();
        world.add(new PhysicsBody3D({ type: 'static', shape, position: shape.type === 'mesh' ? v() : v(-4, 0, -3), friction: 0 }));
        const slider = world.add(new PhysicsBody3D({ shape: load, position: v(-3, height, 0.1), linearVelocity: v(3), friction: 0 }));
        step(world, 120);
        expect(slider.position.x).toBeCloseTo(3, 2);
        expect(slider.position.y).toBeCloseTo(height, 2);
        expect(slider.position.z).toBeCloseTo(0.1, 2);
        expect(slider.linearVelocity.x).toBeCloseTo(3, 2);
      }
    }
  });
});

describe('translation-only shape casts', () => {
  it('reuses hit storage while filtering individual children and excluding entire bodies', () => {
    const world = new PhysicsWorld3D();
    const body = world.add(new PhysicsBody3D({ type: 'static', shape: box(), position: v(6) }));
    const child = body.addCollider({ shape: sphere(), offset: v(-3), layer: 2, mask: 4 });
    const query = { shape: sphere() };
    const hit = world.castShape(query, v(10), { layer: 4 })!;
    expect(hit.collider).toBe(child);
    expect(hit.fraction).toBeCloseTo(0.2, 6);
    const point = hit.point;
    expect(world.castShape(query, v(10), { layer: 8 }, hit)).toBe(hit);
    expect(hit.point).toBe(point);
    expect(hit.collider).toBe(body.collider);
    expect(hit.fraction).toBeCloseTo(0.5, 6);
    expect(world.castShape(query, v(10), { excludeBody: body })).toBeNull();
  });

  it('matches plane fractions for each convex support on the seam and underside', () => {
    for (const shape of [rectangle(), flatGrid()]) {
      const world = new PhysicsWorld3D();
      const support = world.add(new PhysicsBody3D({ type: 'static', shape, position: shape.type === 'mesh' ? v() : v(-4, 0, -3) }));

      for (const sign of [-1, 1]) {
        for (const [load, height] of [
          [sphere(0.25), 0.25],
          [capsule(), 0.75],
          [box(), 0.5],
          [prism(), 0.25],
        ] as const) {
          const hit = world.castShape({ shape: load, position: v(0, 3 * sign) }, v(0, -sign * 6));
          expect(hit?.collider).toBe(support.collider);
          expect(hit?.fraction).toBeCloseTo((3 - height) / 6, 5);
          expect(hit?.normal.y).toBeCloseTo(sign, 5);
          expect(hit?.point.y).toBeCloseTo(0, 5);
        }
      }
    }
  });

  it('meets the rounded finite rim before the plane crossing, and misses a parallel outside sweep', () => {
    const world = new PhysicsWorld3D();
    world.add(new PhysicsBody3D({ type: 'static', shape: rectangle() }));
    const shape = sphere(0.5);
    // Offset .3 leaves sqrt(.5^2-.3^2)=.4 of vertical reach.
    const hit = world.castShape({ shape, position: v(4.3, 2) }, v(0, -4));
    expect(hit?.fraction).toBeCloseTo(0.4, 5);
    expect(hit?.normal.x).toBeCloseTo(0.6, 4);
    expect(hit?.normal.y).toBeCloseTo(0.8, 4);
    expect(world.castShape({ shape, position: v(4.51, 2) }, v(0, -4))).toBeNull();
  });

  it('reports the nearest filtered collider, initial depth and independent hit storage', () => {
    const world = new PhysicsWorld3D();
    const sensor = world.add(new PhysicsBody3D({ type: 'static', shape: sphere(), position: v(2), sensor: true, layer: 1 }));
    const obstacle = world.add(new PhysicsBody3D({ type: 'static', shape: sphere(), position: v(5), layer: 2 }));
    const query = { shape: sphere(), position: v(0, 0.6) };
    const hit = world.castShape(query, v(10), { includeSensors: true });
    expect(hit?.body).toBe(sensor);
    const solid = world.castShape(query, v(10), { includeSensors: false });
    expect(solid?.body).toBe(obstacle);
    expect(solid?.fraction).toBeCloseTo(0.42, 5);
    expect(solid?.normal.x).toBeCloseTo(-0.8, 5);
    expect(world.castShape(query, v(4), { mask: 2 })).toBeNull();
    const overlap = world.castShape({ shape: sphere(), position: v(5.2) }, v(1));
    expect(overlap?.fraction).toBe(0);
    expect(overlap?.depth).toBeCloseTo(0.8, 6);
    expect(hit?.fraction).toBeCloseTo(0.12, 5);
    expect(hit?.normal.y).toBeCloseTo(0.6, 5);
    expect(hit?.point.x).toBeCloseTo(1.6, 5);
  });
});
