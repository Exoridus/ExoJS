import { PhysicsBody3D, PhysicsWorld3D } from '@codexo/exojs/physics/3d';
import { describe, expect, it } from 'vitest';

import { Body } from '../../../../src/physics/3d/Body';
import { Tree } from '../../../../src/physics/3d/Tree';
import { box, capsule, sphere, turnZ, v } from './fixtures';

type Vector = ReturnType<typeof v>;
type Shape = ReturnType<typeof box | typeof capsule | typeof sphere>;

const fixture = (seed: number) => {
  const sample = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;

    return seed / 4294967296;
  };

  return {
    point: (scale: number) => v((sample() - 0.5) * scale, (sample() - 0.5) * scale, (sample() - 0.5) * scale),
    angle: () => sample() * Math.PI * 2,
  };
};

// A numerical oracle for the ray tests. Distance to the solid is convex along a
// line. Find its minimum, then bisect the first crossing of the zero level set.
// The production ray equations, bounds and transformed axes are not used here.
const distance = (shape: Shape, center: Vector, angle: number) => {
  const c = Math.cos(angle);
  const s = Math.sin(angle);

  return (point: Vector) => {
    const x = (point.x - center.x) * c + (point.y - center.y) * s;
    const y = (point.y - center.y) * c - (point.x - center.x) * s;
    const z = point.z - center.z;

    if (shape.type === 'box') {
      const h = shape.halfExtents;

      return Math.hypot(Math.max(0, Math.abs(x) - h.x), Math.max(0, Math.abs(y) - h.y), Math.max(0, Math.abs(z) - h.z));
    }

    const half = shape.type === 'sphere' ? 0 : shape.halfHeight;

    return Math.hypot(x, Math.max(0, Math.abs(y) - half), z) - shape.radius;
  };
};

const firstHit = (dist: (t: number) => number, maxDistance: number) => {
  let lo = 0;
  let hi = maxDistance;

  for (let i = 0; i < 55; i++) {
    const a = lo + (hi - lo) / 3;
    const b = hi - (hi - lo) / 3;

    if (dist(a) > dist(b)) {
      lo = a;
    } else {
      hi = b;
    }
  }

  if (dist(hi) > 0) {
    return Infinity;
  }

  lo = 0;

  for (let i = 0; i < 45; i++) {
    const mid = (lo + hi) / 2;

    if (dist(mid) > 0) {
      lo = mid;
    } else {
      hi = mid;
    }
  }

  return hi;
};

const ids = (bodies: readonly PhysicsBody3D[]) => bodies.map(b => b.id).sort((a, b) => a - b);

describe('3D queries', () => {
  it('keeps neighbor traversal in tree order through contained moves and proxy reuse', () => {
    const tree = new Tree();
    const random = fixture(491);
    const bodies = Array.from({ length: 128 }, (_, i) => {
      const body = new Body({ shape: box(), position: random.point(6) });
      body.index = i;
      tree.move(body);

      return body;
    });
    const neighbors: number[] = [];
    const all: number[] = [];

    for (let i = 0; i < 3; i++) {
      for (const body of bodies) {
        const expected = all.slice(0, tree.query(body.bounds, all)).filter(index => index !== body.index);
        expect(neighbors.slice(0, tree.queryNeighbors(body, neighbors))).toEqual(expected);

        if (body.index % 3 === i) {
          tree.remove(body);
          body.position.copy(random.point(7));
        } else {
          body.position.add({ x: 0.02, y: 0, z: 0 });
        }

        body.refresh();
        tree.move(body);
      }
    }
  });

  it('matches brute force for randomized oblique rays and sphere overlaps of rotated solids', () => {
    const world = new PhysicsWorld3D();
    const random = fixture(659);
    const shapes = [box(0.28, 0.65, 0.46), sphere(0.48), capsule(0.34, 0.55)];
    const entries = Array.from({ length: 72 }, (_, i) => {
      const position = random.point(6);
      const angle = random.angle();
      const shape = shapes[i % 3];
      const body = world.add(new PhysicsBody3D({ type: i % 2 ? 'static' : 'dynamic', position, rotation: turnZ(angle), shape }));

      return { body, dist: distance(shape, position, angle) };
    });
    let totalHits = 0;

    for (let i = 0; i < 72; i++) {
      const point = random.point(5);
      const overlaps = entries.filter(e => e.dist(point) <= 0.4).map(e => e.body);
      expect(ids(world.overlapShape({ shape: sphere(0.4), position: point }))).toEqual(ids(overlaps));
      const origin = v(point.x, point.y, -5);
      const delta = random.point(0.6);
      const scale = 1 / Math.hypot(delta.x, delta.y, 1);
      const dir = v(delta.x * scale, delta.y * scale, scale);
      const hits = entries
        .map(({ body, dist }) => ({
          body,
          t: firstHit(t => dist(v(origin.x + dir.x * t, origin.y + dir.y * t, origin.z + dir.z * t)), 10),
        }))
        .filter(hit => Number.isFinite(hit.t))
        .sort((a, b) => a.t - b.t);
      const actual = world.raycastAll(origin, dir, 10);
      totalHits += actual.length;
      expect(actual.map(h => h.body.id)).toEqual(hits.map(h => h.body.id));

      for (let j = 0; j < hits.length; j++) {
        expect(actual[j].distance).toBeCloseTo(hits[j].t, 6);
        const { x, y, z } = actual[j].normal;
        expect(Math.hypot(x, y, z)).toBeCloseTo(1, 7);
        expect(x * dir.x + y * dir.y + z * dir.z).toBeLessThan(0);
      }

      expect(world.raycast(origin, dir, 10)?.body).toBe(hits[0]?.body);
    }

    expect(totalHits).toBeGreaterThan(50);
  });

  it('keeps exact broadphase overlap parity through growth, removal, movement and deactivation', () => {
    const world = new PhysicsWorld3D({ gravity: v() });
    const random = fixture(455);
    const bodies = Array.from({ length: 1000 }, (_, i) =>
      world.add(
        new PhysicsBody3D({
          shape: sphere(0.4),
          position: random.point(15),
          type: i % 3 === 0 ? 'static' : i % 3 === 1 ? 'dynamic' : 'kinematic',
        }),
      ),
    );
    const out: PhysicsBody3D[] = [];

    for (let frame = 0; frame < 4; frame++) {
      const set = bodies.filter(body => !body.destroyed && body.active);

      for (let j = 0; j < 40; j++) {
        const point = random.point(15);
        const min = v(point.x - 1, point.y - 1, point.z - 1);
        const max = v(point.x + 1, point.y + 1, point.z + 1);
        const matches = set.filter(
          ({ position: p }) => Math.abs(p.x - point.x) <= 1.4 && Math.abs(p.y - point.y) <= 1.4 && Math.abs(p.z - point.z) <= 1.4,
        );
        expect(world.overlapAabb({ min, max }, undefined, out)).toBe(out);
        expect(ids(out)).toEqual(ids(matches));
      }

      for (let i = 0; i < set.length; i += 5) {
        const b = set[i];

        if (i % 3 === 0) {
          b.destroy();
        } else if (i % 3 === 1) {
          b.setActive(false);
        } else {
          b.teleport(random.point(15));
        }
      }
    }
  });

  it('keeps query output independent and filters sensors and high layer bits', () => {
    const world = new PhysicsWorld3D();
    const sensor = world.add(new PhysicsBody3D({ shape: sphere(), sensor: true, layer: 0x80000000, position: v(2) }));
    const solid = world.add(new PhysicsBody3D({ shape: box(), layer: 2, position: v(4) }));
    const hits = world.raycastAll(v(), v(1), 5);
    expect(world.raycast(v(), v(1), 5, { includeSensors: false })?.body).toBe(solid);
    expect(world.raycast(v(), v(1), 5, { mask: 2 })?.body).toBe(solid);
    expect(world.raycast(v(), v(1), 5, { mask: 1 })).toBeNull();
    expect(world.raycast(v(), v(1), 1.49)).toBeNull();
    expect(world.overlapShape({ shape: box(5, 1, 1) }, { mask: 0x80000000 })).toEqual([sensor]);
    sensor.teleport(v(7));
    expect(hits.map(h => h.point.x)).toEqual([1.5, 3.5]);
    expect(hits.map(h => h.normal.x)).toEqual([-1, -1]);
  });

  it('applies body rotation to local offsets and composes local collider rotations', () => {
    const world = new PhysicsWorld3D();
    const body = world.add(
      new PhysicsBody3D({
        type: 'static',
        shape: capsule(0.2, 1),
        offset: v(2),
        rotation: turnZ(Math.PI / 2),
        localRotation: turnZ(-Math.PI / 2),
        position: v(5, 3),
      }),
    );
    expect(body.colliderPosition.x).toBeCloseTo(5, 10);
    expect(body.colliderPosition.y).toBeCloseTo(5, 10);
    expect(world.raycast(v(5), v(0, 1), 10)?.distance).toBeCloseTo(3.8, 9);
    expect(world.raycast(v(0, 5), v(1), 10)?.distance).toBeCloseTo(4.8, 9);
    expect(world.raycast(v(0, 6.12), v(1), 10)?.distance).toBeCloseTo(4.84, 8);
  });

  it('preserves sub-metre granularity far from the origin', () => {
    const world = new PhysicsWorld3D();
    const far = 1e8;
    const body = world.add(new PhysicsBody3D({ shape: sphere(0.25), position: v(far + 0.5, far, far) }));
    expect(world.raycast(v(far, far, far), v(1), 1)?.distance).toBeCloseTo(0.25, 7);
    expect(world.overlapShape({ shape: sphere(0.24), position: v(far, far, far) })).toHaveLength(0);
    expect(world.overlapShape({ shape: sphere(0.26), position: v(far, far, far) })).toEqual([body]);
  });
});

// Two convex boxes intersect iff an edge of one meets the other solid, including
// full containment. Search along twelve edges in each direction without SAT.
const edgeHits = (half: Vector, intoOther: (point: Vector) => number) => {
  for (const i of [-1, 1]) {
    for (const j of [-1, 1]) {
      const alongX = (t: number) => intoOther(v((t - 1) * half.x, i * half.y, j * half.z));
      const alongY = (t: number) => intoOther(v(i * half.x, (t - 1) * half.y, j * half.z));
      const alongZ = (t: number) => intoOther(v(i * half.x, j * half.y, (t - 1) * half.z));

      if (firstHit(alongX, 2) < Infinity || firstHit(alongY, 2) < Infinity || firstHit(alongZ, 2) < Infinity) {
        return true;
      }
    }
  }

  return false;
};

it('agrees with convex distance minimization for skew boxes and capsule segments', () => {
  const world = new PhysicsWorld3D();
  const random = fixture(2201);
  const a = box(0.85, 0.28, 0.15);
  const b = box(0.17, 0.8, 0.32);
  const round = capsule(0.17, 0.84);
  const distB = distance(b, v(), 0);

  for (const shape of [a, round]) {
    const body = world.add(new PhysicsBody3D({ shape, type: 'static' }));

    for (let i = 0; i < 96; i++) {
      const alpha = random.angle();
      const beta = random.angle();
      const p = random.point(2.4);
      const c = Math.cos(beta),
        s = Math.sin(beta);
      const rotation = { x: Math.sin(beta / 2), y: 0, z: 0, w: Math.cos(beta / 2) };
      body.teleport(v(), turnZ(alpha));
      const distA = distance(shape, v(), alpha);
      const worldB = (q: Vector) => v(q.x + p.x, q.y * c - q.z * s + p.y, q.z * c + q.y * s + p.z);
      const roundHit = firstHit(t => distA(worldB(v(0, (t - 1) * round.halfHeight))) - round.radius, 2) < Infinity;
      const roundMatches = world.overlapShape({ shape: round, position: p, rotation });
      expect(roundMatches.length === 1).toBe(roundHit);

      if (shape.type === 'box') {
        const edgeA = edgeHits(a.halfExtents, q => {
          const x = q.x * Math.cos(alpha) - q.y * Math.sin(alpha) - p.x;
          const y = q.x * Math.sin(alpha) + q.y * Math.cos(alpha) - p.y;
          const z = q.z - p.z;

          return distB(v(x, y * c + z * s, z * c - y * s));
        });
        const edgeB = edgeHits(b.halfExtents, q => distA(worldB(q)));
        expect(world.overlapShape({ shape: b, position: p, rotation }).length === 1).toBe(edgeA || edgeB);
      }
    }

    body.destroy();
  }
});

it('treats a zero shaft as a sphere and finds grazing contacts on nearly parallel shafts', () => {
  const world = new PhysicsWorld3D();
  const body = world.add(new PhysicsBody3D({ shape: capsule(0.25, 0), position: v(0, 0, 1) }));
  expect(world.raycast(v(), v(0, 0, 1), 2)?.distance).toBeCloseTo(0.75, 8);
  body.destroy();
  const shaft = world.add(new PhysicsBody3D({ shape: capsule(0.25, 4) }));
  const pose = { shape: capsule(0.25, 4), rotation: turnZ(1e-8) };
  expect(world.overlapShape({ ...pose, position: v(0.5 - 1e-5, 1) })).toEqual([shaft]);
  expect(world.overlapShape({ ...pose, position: v(0.5 + 1e-5, 1) })).toHaveLength(0);
});

it('keeps a tip contact when nearly parallel shaft directions round to a unit dot product', () => {
  const world = new PhysicsWorld3D();
  const shape = capsule(0.25, 4);
  const a = world.add(new PhysicsBody3D({ shape }));
  // Center separation is .50000002, but at +4 the axis separation is only .49999998.
  const pose = { shape, position: v(0.50000002), rotation: turnZ(1e-8) };
  expect(world.overlapShape(pose)).toEqual([a]);
});

it('preserves a distant capsule shaft radius without producing an undefined normal', () => {
  const world = new PhysicsWorld3D();
  world.add(new PhysicsBody3D({ shape: capsule(0.25, 0.5), position: v(1e8) }));
  const hit = world.raycast(v(), v(1), 1e8);
  expect(hit?.distance).toBeCloseTo(1e8 - 0.25, 6);
  expect(hit?.normal.x).toBeCloseTo(-1, 7);
});

it('detects an interior shaft crossing even if both almost parallel capsule tips are separated', () => {
  const world = new PhysicsWorld3D();
  const shape = capsule(0.000001, 10);
  const a = world.add(new PhysicsBody3D({ shape }));
  expect(world.overlapShape({ shape, rotation: turnZ(1e-6) })).toEqual([a]);
});

it('resolves a crossing with a squared sine below machine epsilon', () => {
  const w = new PhysicsWorld3D();
  const shape = capsule(0.000001, 1000);
  const b = w.add(new PhysicsBody3D({ shape, type: 'static' }));
  expect(w.overlapShape({ shape, rotation: turnZ(1e-8), position: v(0.000003) })).toEqual([b]);
});
it('keeps both AABB endpoints conservative across a binary exponent boundary', () => {
  const w = new PhysicsWorld3D({ gravity: v(), substeps: 1 });
  const b = w.add(new PhysicsBody3D({ shape: sphere(), position: v(2 ** 30 - 0.3), linearVelocity: v(0.000004), allowSleep: false }));

  for (let i = 0; i < 1000; i++) {
    w.step(1 / 60);
  }

  expect(w.overlapShape({ shape: sphere(), position: v(b.position.x + 0.99996) })).toEqual([b]);
});
