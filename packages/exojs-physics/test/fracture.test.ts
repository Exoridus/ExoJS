import { BoxShape, Fracture2D, PhysicsBody, PhysicsWorld, PolygonShape } from '@codexo/exojs/physics';
import { BoxShape3D, createConvexHull3D, Fracture3D, PhysicsBody3D, PhysicsWorld3D, SphereShape3D } from '@codexo/exojs/physics/3d';
import type { Vector3Like } from '@codexo/exojs/spatial';
import { describe, expect, it } from 'vitest';

import { turnZ, v } from './3d/fixtures';

const xCut = { point: v(), normal: v(1) };
const yCut = { point: v(), normal: v(0, 1) };
const oblique = { point: v(0.11), normal: v(1, -0.5, 0.75) };

describe('planar fracture', () => {
  it('conserves a rotated rigid velocity field including off-axis applied impulse', () => {
    const world = new PhysicsWorld();
    const shape = new BoxShape(8, 4);
    const plan = new Fracture2D(shape, [xCut, { ...yCut, fragment: 0 }]);
    expect(plan.fragments.map(f => f.shape.massProperties.area)).toEqual([8, 8, 16]);
    const parent = world.add(
      new PhysicsBody({
        position: v(10000, -10000),
        angle: 0.72,
        colliders: [{ shape, offset: v(3, 2), rotation: -0.35, density: 2, friction: 0.75 }],
      }),
    );
    parent.linearVelocityX = 4;
    parent.linearVelocityY = -7;
    parent.angularVelocity = 3;
    const cx = parent.worldCenterOfMassX,
      cy = parent.worldCenterOfMassY;
    const group = plan.activate(world, parent, { fragment: 1, point: v(cx + 2, cy - 1), impulse: v(5, 6) });
    expect(parent.destroyed).toBe(true);
    let mass = 0,
      px = 0,
      py = 0,
      L = 0;

    for (const b of group.bodies) {
      expect(b.colliders[0].friction).toBe(0.75);
      const x = b.worldCenterOfMassX - cx,
        y = b.worldCenterOfMassY - cy;
      mass += b.mass;
      px += b.mass * b.linearVelocityX;
      py += b.mass * b.linearVelocityY;
      L += b.inertia * b.angularVelocity + b.mass * (x * b.linearVelocityY - y * b.linearVelocityX);
      expect(world.queryPoint(b.position)[0].body).toBe(b);
    }

    expect(mass).toBe(64);
    expect(px).toBeCloseTo(64 * 4 + 5, 8);
    expect(py).toBeCloseTo(-64 * 7 + 6, 8);
    expect(L).toBeCloseTo(((64 * (8 * 8 + 4 * 4)) / 12) * 3 + 17, 8);
    group.cull(b => b.mass < 32);
    expect(world.bodies).toHaveLength(1);
    group.destroy();
    group.destroy();
    expect(world.bodies).toHaveLength(0);
    world.destroy();
  });
  it('rejects misses, slivers, invalid normals and over-budget cuts without publishing partial results', () => {
    const shape = new BoxShape(2, 2);

    for (const point of [v(1), v(2), v(0.99999)]) {
      expect(() => new Fracture2D(shape, [{ point, normal: v(1) }], { minArea: 0.01 })).toThrow();
    }

    expect(() => new Fracture2D(shape, [xCut, yCut], { maxFragments: 3 })).toThrow();
    expect(() => new Fracture2D(shape, [{ point: v(), normal: v() }])).toThrow();
    const asset = new Fracture2D(shape, [xCut]);
    const world = new PhysicsWorld(),
      other = new PhysicsWorld();
    const b = world.add(new PhysicsBody({ colliders: [{ shape }] }));
    expect(() => asset.activate(other, b)).toThrow();
    expect(() => asset.activate(world, b, { point: v(), impulse: v(), fragment: 3 })).toThrow();
    expect(world.bodies).toEqual([b]);
    expect(b.destroyed).toBe(false);
    const group = asset.activate(world, b);
    const first = group.bodies[0];
    world.remove(first);
    other.add(first);
    group.destroy();
    expect(first.destroyed).toBe(false);
    expect(world.bodies).toHaveLength(0);
    world.destroy();
    other.destroy();
  });
  it('replays 1000 seeded oblique cuts against the independent rectangle integral', () => {
    let seed = 127;

    const random = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;

      return seed / 4294967296;
    };

    const source = new PolygonShape([v(1, 1), v(1, 7), v(5, 7), v(5, 1)]);

    for (let i = 0; i < 1000; i++) {
      const cut = { point: v(2 + random() * 2, 2 + random() * 4), normal: v(random() - 0.5, random() - 0.5) };
      const cells = new Fracture2D(source, [cut]).fragments;
      expect(cells).toEqual(new Fracture2D(source, [cut]).fragments);
      let inertia = 0;

      for (const { shape, center } of cells) {
        const { unitInertia, area } = shape.massProperties;
        inertia += unitInertia + area * ((center.x - 3) ** 2 + (center.y - 4) ** 2);
      }

      expect(inertia).toBeCloseTo((24 * (16 + 36)) / 12, 10);
    }
  });
});

// Integrate the affine rigid velocity over the actual tetrahedra using a degree-two
// four-point rule. This reference never reads the hull's principal moments or axes.
const integrate = (bodies: readonly PhysicsBody3D[], origin: Vector3Like) => {
  let mass = 0,
    energy = 0;
  const linear = v(),
    angular = v();
  const a = (5 + 3 * Math.sqrt(5)) / 20,
    b = (5 - Math.sqrt(5)) / 20;

  for (const body of bodies) {
    const hull = body.shape;

    if (hull.type !== 'convex') {
      throw new Error('Expected convex debris.');
    }

    const p = body.position,
      w = body.angularVelocity,
      u = body.linearVelocity;

    for (const { indices } of hull.faces) {
      for (let j = 2; j < indices.length; j++) {
        // Parent is rotated +90 degrees around Z.
        const [q, r, s] = [indices[0], indices[j - 1], indices[j]].map(i => hull.vertices[i]).map(t => v(-t.y, t.x, t.z));
        const volume = (q.x * (r.y * s.z - r.z * s.y) + q.y * (r.z * s.x - r.x * s.z) + q.z * (r.x * s.y - r.y * s.x)) / 6;
        const dm = (volume * body.mass) / (4 * hull.volume);

        for (const t of [v(), q, r, s]) {
          const x = b * (q.x + r.x + s.x) + (a - b) * t.x,
            y = b * (q.y + r.y + s.y) + (a - b) * t.y,
            z = b * (q.z + r.z + s.z) + (a - b) * t.z;
          const vx = u.x + w.y * z - w.z * y,
            vy = u.y + w.z * x - w.x * z,
            vz = u.z + w.x * y - w.y * x;
          const rx = p.x - origin.x + x,
            ry = p.y - origin.y + y,
            rz = p.z - origin.z + z;
          mass += dm;
          energy += (dm * (vx * vx + vy * vy + vz * vz)) / 2;
          linear.x += dm * vx;
          linear.y += dm * vy;
          linear.z += dm * vz;
          angular.x += dm * (ry * vz - rz * vy);
          angular.y += dm * (rz * vx - rx * vz);
          angular.z += dm * (rx * vy - ry * vx);
        }
      }
    }
  }

  return { mass, energy, linear, angular };
};

describe('solid fracture', () => {
  it.each([false, true])('matches box angular momentum and energy by tetrahedral quadrature, impact %s', impact => {
    const world = new PhysicsWorld3D({ gravity: v() });
    const shape = new BoxShape3D(v(1, 2, 3));
    const asset = new Fracture3D(shape, [oblique, { ...yCut, fragment: 0 }]);
    const parent = world.add(
      new PhysicsBody3D({
        shape,
        rotation: turnZ(Math.PI / 2),
        mass: 12,
        position: v(1e4, -1e4, 0),
        offset: v(1),
        linearVelocity: v(1, 2, 3),
        angularVelocity: v(3, -2, 1),
      }),
    );
    const origin = { ...parent.centerOfMass };
    const group = asset.activate(
      world,
      parent,
      impact ? { fragment: 0, impulse: v(3, 0, -2), point: v(origin.x + 1, origin.y + 2, origin.z) } : undefined,
    );
    expect(parent.destroyed).toBe(true);
    const { mass, linear, angular, energy } = integrate(group.bodies, origin);
    expect(mass).toBeCloseTo(12, 10);
    expect(linear.x).toBeCloseTo(12 + (impact ? 3 : 0), 9);
    expect(linear.y).toBeCloseTo(24, 9);
    expect(linear.z).toBeCloseTo(36 - (impact ? 2 : 0), 9);
    expect(angular.x).toBeCloseTo(40 * 3 - (impact ? 4 : 0), 9);
    expect(angular.y).toBeCloseTo(-52 * 2 + (impact ? 2 : 0), 9);
    expect(angular.z).toBeCloseTo(20 - (impact ? 6 : 0), 9);

    if (!impact) {
      expect(energy).toBeCloseTo((12 * 14 + 40 * 9 + 52 * 4 + 20) / 2, 9);
    }

    for (const body of group.bodies) {
      expect(world.overlapShape({ shape: new SphereShape3D(0.001), position: body.position })).toContain(body);
    }

    world.step(1 / 60);
    group.destroy();
    expect(world.activeCount).toBe(0);
    world.destroy();
  });
  it('closes caps through existing edges and vertices and ignores cooking offsets', () => {
    const shape = createConvexHull3D([1, -1].flatMap(x => [1, -1].flatMap(y => [1, -1].map(z => v(1e4 + x, y, z)))));
    const asset = new Fracture3D(shape, [{ point: v(), normal: v(1, 1) }]);

    for (const h of asset.fragments) {
      expect(h.volume).toBeCloseTo(4, 12);
      expect(h.vertices.length - h.edges.length / 2 + h.faces.length).toBe(2);
      expect(h.faces.some(f => Math.abs(f.normal.x) > 0.7 && Math.abs(f.normal.y) > 0.7)).toBe(true);
    }

    const world = new PhysicsWorld3D({ gravity: v() });
    const parent = world.add(new PhysicsBody3D({ shape, type: 'static', mass: 8 }));
    const group = asset.activate(world, parent);

    for (const child of group.bodies) {
      expect(child.mass).toBeCloseTo(4);
      expect(Math.abs(child.position.x)).toBeLessThan(1);
    }

    world.destroy();
    group.destroy();
  });
  it('rejects invalid budgets and tiny pieces before mutation', () => {
    const shape = new BoxShape3D(v(1, 1, 1));
    expect(() => new Fracture3D(shape, [xCut, yCut], { maxFragments: 2 })).toThrow();
    expect(() => new Fracture3D(shape, [{ ...xCut, point: v(0.99) }], { minVolume: 0.1 })).toThrow();
    expect(() => new Fracture3D(shape, [{ ...xCut, normal: v(NaN) }])).toThrow();
    expect(() => new Fracture3D(shape, [{ ...xCut, point: v(1) }])).toThrow();
  });
});
it('returns normal sleeping debris and supports a second local cut after a rigid step', () => {
  const world = new PhysicsWorld3D({ gravity: v() });
  const box = { type: 'box', halfExtents: v(1, 1, 1) } as const;
  const asset = new Fracture3D(box, [xCut]);
  const first = asset.activate(world, world.add(new PhysicsBody3D({ shape: box, mass: 6 })));

  for (let i = 0; i < 120; i++) {
    world.step(1 / 60);
  }

  expect(first.bodies.every(b => b.sleeping)).toBe(true);
  const a = first.bodies[0];

  if (a.shape.type !== 'convex') {
    throw new Error('Expected convex piece.');
  }

  const second = new Fracture3D(a.shape, [yCut]).activate(world, a);
  expect(second.bodies.map(b => b.mass)).toEqual([1.5, 1.5]);
  expect(first.bodies[1].sleeping).toBe(false);

  for (let i = 0; i < 120; i++) {
    world.step(1 / 60);
  }

  first.cull(b => b.sleeping);
  expect(world.bodies).toHaveLength(2);
  second.destroy();
  first.destroy();
  world.destroy();
});

it('guards the live 2D contact dispatch and permits a queued activation afterwards', () => {
  const world = new PhysicsWorld();
  const shape = new BoxShape(8, 8);
  const asset = new Fracture2D(shape, [xCut]);
  const b = world.add(new PhysicsBody({ colliders: [{ shape }] }));
  world.add(new PhysicsBody({ type: 'static', position: v(0, 7), colliders: [{ shape }] }));
  let seen = false;
  world.onContactSolved.add(() => {
    seen = true;
    expect(() => asset.activate(world, b)).toThrow();
  });
  world.step(1 / 60);
  expect(seen).toBe(true);
  expect(world.bodies).toHaveLength(2);
  asset.activate(world, b);
  expect(world.bodies).toHaveLength(3);
  world.destroy();
});
