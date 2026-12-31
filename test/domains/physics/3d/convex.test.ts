import { createConvexHull3D, PhysicsBody3D, PhysicsWorld3D, type ShapeQuery3D } from '@codexo/exojs/physics/3d';
import { describe, expect, it } from 'vitest';

import { box, capsule, floor, sphere, step, turnZ, v } from './fixtures';

type Point = ReturnType<typeof v>;
const tips = [v(1), v(-1), v(0, 1), v(0, -1), v(0, 0, 1), v(0, 0, -1)];
const corners = (x: number, y: number, z: number) => [x, -x].flatMap(a => [y, -y].flatMap(b => [z, -z].map(c => v(a, b, c))));
const turnX = (angle: number) => ({ x: Math.sin(angle / 2), y: 0, z: 0, w: Math.cos(angle / 2) });

// The unit octahedron is the L1 ball. Nearest points on its faces,
// edges and vertices come from thresholding the sorted absolute coordinates.
const octaDistance = (p: Point) => {
  const [x, y, z] = [Math.abs(p.x), Math.abs(p.y), Math.abs(p.z)].sort((a, b) => b - a);
  const threshold = Math.max(0, x - 1, (x + y - 1) / 2, (x + y + z - 1) / 3);

  return Math.hypot(Math.min(x, threshold), Math.min(y, threshold), Math.min(z, threshold));
};

// Convex distance along an edge is unimodal. Every intersection of two
// solid polyhedra has a witness on some original edge, including containment.
const minDistance = (distance: (t: number) => number) => {
  let low = 0,
    high = 1;

  for (let i = 0; i < 64; i++) {
    const a = (2 * low + high) / 3,
      b = (low + 2 * high) / 3;

    if (distance(a) > distance(b)) {
      low = a;
    } else {
      high = b;
    }
  }

  return Math.min(distance(low), distance(high));
};

const intersectsSolid = (vertices: Point[], changes: number, distance: (p: Point) => number) =>
  vertices.some((a, i) =>
    vertices.some((b, j) => {
      if (i >= j || Number(a.x !== b.x) + Number(a.y !== b.y) + Number(a.z !== b.z) !== changes) {
        return false;
      }

      return minDistance(t => distance(v(a.x + t * (b.x - a.x), a.y + t * (b.y - a.y), a.z + t * (b.z - a.z)))) <= 1e-9;
    }),
  );

const matches = (first: ShapeQuery3D, second: ShapeQuery3D, expected: boolean) => {
  const world = new PhysicsWorld3D();
  const a = world.add(new PhysicsBody3D({ ...first, type: 'static' }));
  expect(world.overlapShape(second).length === 1).toBe(expected);
  a.destroy();
  world.add(new PhysicsBody3D({ ...second, type: 'static' }));
  expect(world.overlapShape(first).length === 1).toBe(expected);
};

describe('3D convex narrowphase', () => {
  it('agrees with independent distance minimization against spheres, shafts, boxes and other hulls in both orders', () => {
    const octa = createConvexHull3D(tips);
    const brick = box(0.15, 0.78, 0.31);
    const { x, y, z } = brick.halfExtents;
    const vertices = corners(x, y, z);
    const prism = createConvexHull3D(vertices);
    let seed = 11239;

    const sample = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;

      return seed / 2147483648 - 1;
    };

    for (let i = 0; i < 96; i++) {
      const angle = sample() * Math.PI,
        tilt = sample() * Math.PI;
      const c = Math.cos(angle),
        s = Math.sin(angle),
        u = Math.cos(tilt),
        w = Math.sin(tilt);
      const p = v(1.15 * sample(), 1.15 * sample(), 1.15 * sample());

      const inOcta = (q: Point) => {
        const a = q.x + p.x,
          b = q.y * u - q.z * w + p.y;

        return octaDistance(v(a * c + b * s, b * c - a * s, q.z * u + q.y * w + p.z));
      };

      const inBrick = (q: Point) => {
        const a = q.x * c - q.y * s - p.x,
          b = q.y * c + q.x * s - p.y,
          d = q.z - p.z;

        return Math.max(0, Math.abs(a) - x, Math.abs(b * u + d * w) - y, Math.abs(d * u - b * w) - z);
      };

      const first = { shape: octa, rotation: turnZ(angle) };
      const pose = { position: p, rotation: turnX(tilt) };
      const overlapped = intersectsSolid(tips, 2, inBrick) || intersectsSolid(vertices, 1, inOcta);
      matches(first, { ...pose, shape: brick }, overlapped);
      matches(first, { ...pose, shape: prism }, overlapped);
      matches(first, { ...pose, shape: sphere(0.29) }, inOcta(v()) <= 0.29);
      const gap = minDistance(t => inOcta(v(0, (t - 0.5) * 1.6)));
      matches(first, { ...pose, shape: capsule(0.13, 0.8) }, gap <= 0.13);
    }
  });

  it('preserves asymmetric world bounds during translation and rotation', () => {
    const shape = createConvexHull3D([v(), v(4), v(0, 4), v(0, 0, 4)]);
    const world = new PhysicsWorld3D({ gravity: v() });
    const body = world.add(new PhysicsBody3D({ shape, offset: shape.center, linearVelocity: v(3) }));

    for (const x of [0, 1.5, 3]) {
      expect(body.bounds.min.x).toBeCloseTo(x, 9);
      expect(body.bounds.max.x).toBeCloseTo(x + 4, 9);
      expect(world.overlapAabb({ min: v(x - 1.8), max: v(x - 1.5) })).toHaveLength(0);
      step(world, 30);
    }

    body.teleport(v(), turnZ(Math.PI / 2));
    expect(body.bounds.min.x).toBeCloseTo(-4, 9);
    expect(body.bounds.max.x).toBeCloseTo(0, 9);
    expect(world.overlapAabb({ min: v(1), max: v(1.5) })).toHaveLength(0);
  });

  it('resolves ray distances and outward face normals beyond the broadphase bounds test', () => {
    const world = new PhysicsWorld3D();
    const far = 1e8;
    const octa = world.add(new PhysicsBody3D({ shape: createConvexHull3D(tips), type: 'static', position: v(far, far, far) }));
    const start = v(far + 0.25, far + 0.125, far + 3);
    const hit = world.raycast(start, v(0, 0, -3), 4);
    expect(hit?.body).toBe(octa);
    expect(hit?.distance).toBeCloseTo(2.375, 6);

    for (const k of ['x', 'y', 'z'] as const) {
      expect(hit?.normal[k]).toBeCloseTo(1 / Math.sqrt(3), 7);
    }

    expect(world.raycast(start, v(0, 0, -1), 2.374)).toBeNull();
    expect(world.raycast(v(far + 0.625, far + 0.5, far + 3), v(0, 0, -1), 6)).toBeNull();
    const inside = world.raycast(v(far, far, far), v(1), 1);
    expect(inside?.distance).toBe(0);
    expect(inside?.normal.x).toBe(-1);
  });

  it('distinguishes the edge and vertex Voronoi regions from the offset face planes', () => {
    const first = { shape: createConvexHull3D(tips) };

    for (const delta of [-1e-5, 1e-5]) {
      const radius = 0.2,
        shift = radius + delta;
      const x = 0.5 + Math.SQRT1_2 * shift;
      matches(first, { shape: sphere(radius), position: v(x, x) }, delta < 0);
      matches(first, { shape: capsule(radius, 1), position: v(x, x), rotation: turnX(Math.PI / 2) }, delta < 0);
      matches(first, { shape: capsule(radius, 1), position: v(1 + shift) }, delta < 0);
    }
  });

  it('uses the common perpendicular at a skew edge pair even when no face axis separates', () => {
    const h = 0.1;
    const first = { shape: createConvexHull3D(corners(1, h, h)) };
    // Rotate 45 degrees about Y then X. The rods run along X and (0,1,1).
    // On their common perpendicular n=(0,-1,1)/sqrt(2) both project to
    // intervals of half-width h*sqrt(2), each supported by one long edge.
    const c = Math.cos(Math.PI / 8),
      s = Math.sin(Math.PI / 8);
    const other = { shape: createConvexHull3D(corners(h, 1, h)), rotation: { x: s * c, y: s * c, z: s * s, w: c * c } };

    const pose = (depth: number) => {
      const d = 2 * h - depth * Math.SQRT1_2;

      return { ...other, position: v(0, -d, d) };
    };

    matches(first, pose(-1e-5), false);
    matches(first, pose(1e-5), true);
    const world = new PhysicsWorld3D({ gravity: v(), substeps: 1 });
    world.add(new PhysicsBody3D({ ...first, type: 'static' }));
    world.add(new PhysicsBody3D(pose(0.01)));
    const depths: number[] = [];
    world.step(1 / 60);
    world.forEachContact((_a, _b, p, n, d) => {
      expect(n.x).toBeCloseTo(0, 7);
      expect(n.y).toBeCloseTo(-Math.SQRT1_2, 7);
      expect(n.z).toBeCloseTo(Math.SQRT1_2, 7);
      expect(p.x).toBeCloseTo(0, 7);
      expect(p.y + p.z).toBeCloseTo(0, 7);
      depths.push(d);
    });
    expect(depths).toHaveLength(1);
    expect(depths[0]).toBeCloseTo(0.01, 7);
  });

  it('keeps the midpoint of two nearly parallel support edges as the impact lever arm', () => {
    const world = new PhysicsWorld3D({ gravity: v(), substeps: 1 });
    const shape = createConvexHull3D(corners(1, 0.1, 0.1));
    const c = Math.cos(Math.PI / 8),
      s = Math.sin(Math.PI / 8);
    // Orient each rod with a ridge toward the other, then yaw the second
    // about Z. The ridges still cross above the origin, even at tiny yaw.
    const angle = 1e-8;
    const x = Math.cos(angle / 2),
      y = Math.sin(angle / 2);
    world.add(new PhysicsBody3D({ type: 'static', shape, rotation: turnX(Math.PI / 4) }));
    world.add(
      new PhysicsBody3D({
        shape,
        rotation: { x: s * x, y: s * y, z: c * y, w: c * x },
        position: v(0, 0, 0.2 * Math.SQRT2 - 1e-9),
      }),
    );
    world.step(1 / 60);
    const leverArms: number[] = [];
    world.forEachContact((_a, _b, p) => leverArms.push(p.x));
    expect(leverArms).toHaveLength(1);
    expect(leverArms[0]).toBeCloseTo(0, 6);
  });

  it('returns the analytical normal and penetration at a slanted face in either pair order', () => {
    const octa = createConvexHull3D(tips);
    const position = v(0.4, 0.4, 0.4);

    for (const reverse of [false, true]) {
      const world = new PhysicsWorld3D({ gravity: v(), substeps: 1 });
      const solid = { shape: octa, type: 'static' } as const;
      const ball = { shape: sphere(0.2), position };
      world.add(new PhysicsBody3D(reverse ? ball : solid));
      world.add(new PhysicsBody3D(reverse ? solid : ball));
      world.step(1 / 60);
      const depths: number[] = [];
      world.forEachContact((a, _b, _p, n, d) => {
        const component = (a.type === 'static' ? 1 : -1) / Math.sqrt(3);
        expect(n.x).toBeCloseTo(component, 7);
        expect(n.y).toBeCloseTo(component, 7);
        expect(n.z).toBeCloseTo(component, 7);
        depths.push(d);
      });
      expect(depths).toHaveLength(1);
      expect(depths[0]).toBeCloseTo(0.2 - 0.2 / Math.sqrt(3), 7);
    }
  });

  it('retains a broad face patch on a nearly parallel convex tower and settles without collapse', () => {
    const world = new PhysicsWorld3D();
    floor(world);
    const shape = createConvexHull3D(corners(0.5, 0.5, 0.5));
    const lower = world.add(new PhysicsBody3D({ shape, position: v(0, 0.5) }));
    const upper = world.add(new PhysicsBody3D({ shape, position: v(0, 1.499), rotation: turnZ(1e-10) }));
    world.step(1 / 60);
    const patch = new Set<string>();
    world.forEachContact((a, b, p, n) => {
      if (a === lower && b === upper) {
        expect(n.y).toBeCloseTo(1, 5);
        patch.add(`${Math.sign(p.x)},${Math.sign(p.z)}`);
      }
    });
    expect(patch.size).toBe(4);
    step(world, 360);
    expect(lower.position.y).toBeCloseTo(0.5, 2);
    expect(upper.position.y).toBeCloseTo(1.5, 2);
    expect(upper.sleeping && lower.sleeping).toBe(true);
  });
});

it('preserves a pentagonal support patch with sleeping disabled', () => {
  const w = new PhysicsWorld3D();
  floor(w);
  const shape = createConvexHull3D(
    [-0.5, 0.5].flatMap(y =>
      Array.from({ length: 5 }, (_, i) => v(0.5 * Math.cos((2 * i * Math.PI) / 5), y, 0.5 * Math.sin((2 * i * Math.PI) / 5))),
    ),
  );

  for (const y of [0.65, 1.75]) {
    w.add(new PhysicsBody3D({ shape, position: v(0, y), allowSleep: false }));
  }

  step(w, 120);
  const top = w.bodies[2]!;
  const x = top.position.x,
    z = top.position.z;
  step(w, 1200);
  expect(Math.hypot(top.position.x - x, top.position.z - z)).toBeLessThan(0.002);
  expect(top.position.y).toBeCloseTo(1.5, 2);
});
