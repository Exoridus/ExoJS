import {
  bakeNavigation3D,
  CharacterNavigation3D,
  NavigationAgent3D,
  NavigationMesh3D,
  NavigationQuery3D,
  type NavigationSurface3D,
} from '@codexo/exojs/navigation/3d';
import { CharacterController3D, PhysicsBody3D, PhysicsWorld3D } from '@codexo/exojs/physics/3d';
import { describe, expect, it } from 'vitest';

const p = (x: number, y = 0, z = 0) => ({ x, y, z });
const strip = (x: number, y = 0, z = 0, end = y, width = 2): NavigationSurface3D => ({
  vertices: [p(x, y, z), p(x + 2, end, z), p(x + 2, end, z + width), p(x, y, z + width)],
});
const profile = { radius: 0.2, height: 1.6, maxSlope: Math.PI / 4, stepHeight: 0.25 };
const build = (surfaces: NavigationSurface3D[]) => new NavigationQuery3D(new NavigationMesh3D(bakeNavigation3D(surfaces, profile)));
describe('Native navigation surfaces', () => {
  it('isolates overlapping floors and projects onto a ramp in three dimensions', () => {
    const q = build([strip(0), strip(0, 3), strip(2, 3, 0, 4)]);
    expect(q.findPath(p(1, 0, 1), p(1, 3, 1)).reason).toBe('disconnected');
    expect(q.mesh.project(p(3, 4, 1))?.position).toEqual(p(3.2, 3.6, 1));
    expect(q.mesh.project(p(3, 4, 1), 0.2)).toBeNull();
    expect(q.findPath(p(1, 3, 1), p(3, 3.5, 1)).points.map(w => w.position)).toEqual([p(1, 3, 1), p(2, 3, 1), p(3, 3.5, 1)]);
  });
  it('routes between identical XZ endpoints by walking the ramps and returning on a bridge', () => {
    const q = build([
      strip(0),
      strip(2, 0, 0, 1),
      strip(4, 1, 0, 2),
      strip(6, 2),
      strip(6, 2, 2),
      strip(4, 2, 2),
      strip(2, 2, 2),
      strip(0, 2, 2),
      strip(0, 2),
    ]);
    const up = q.findPath(p(1, 0, 1), p(1, 2, 1));
    expect(up.status).toBe('found');
    expect(up.corridor.length).toBeGreaterThanOrEqual(9);
    expect(up.points.some(w => w.position.x >= 6)).toBe(true);

    for (const [i, w] of up.points.entries()) {
      if (i === 0) {
        continue;
      }

      const a = up.points[i - 1]!.position,
        b = w.position;

      for (let k = 0; k <= 40; k++) {
        expect(
          q.mesh.project(p(a.x + ((b.x - a.x) * k) / 40, a.y + ((b.y - a.y) * k) / 40, a.z + ((b.z - a.z) * k) / 40), 1e-5),
        ).not.toBeNull();
      }
    }
  });
  it('rejects degenerate, nonplanar and ambiguous input', () => {
    expect(() => build([{ vertices: [p(0), p(1), p(2)] }])).toThrow();
    expect(() => build([{ vertices: [p(0), p(1), p(1, 0, 1), p(0, 1, 1)] }])).toThrow();
    expect(() => build([strip(0), strip(2), strip(2)])).toThrow();
    expect(() => bakeNavigation3D([strip(0), strip(2, 0.2), strip(2, -0.2)], { ...profile, height: 0.35 })).toThrow();
  });
  it('enforces explicit and geometric clearance, slope, step and radius', () => {
    expect(build([{ ...strip(0), clearance: 1.5 }, strip(2, 0, 0, 3)]).mesh.polygons).toHaveLength(0);
    expect(build([strip(0), strip(0, 1.5)]).mesh.project(p(1, 0, 1), 0.5)).toBeNull();
    expect(build([strip(0, 0, 0, 0, 0.35)]).mesh.polygons).toHaveLength(0);
    expect(build([strip(0), strip(2, 0.3)]).findPath(p(1, 0, 1), p(3, 0.3, 1)).status).toBe('unreachable');
    expect(build([strip(0)]).mesh.project(p(-2, 0, 1))?.position.x).toBeCloseTo(0.2);
  });
  it('erodes boundaries across triangle seams without eroding internal portals', () => {
    const a = p(0),
      b = p(2),
      c = p(2, 0, 2),
      d = p(0, 0, 2);
    const q = build([{ vertices: [a, b, c] }, { vertices: [d, c, a] }]);
    expect(q.findPath(p(1.7, 0, 0.3), p(0.3, 0, 1.7)).points).toHaveLength(2);
    expect(q.mesh.project(p(0.1, 0, 0.1), 0.1)).toBeNull();
  });
  it('pulls a straight corridor tight and keeps every turn on the eroded surface', () => {
    const q = build([strip(0), strip(2), strip(4), strip(4, 0, 2), strip(4, 0, 4)]);
    const route = q.findPath(p(1, 0, 1), p(5, 0, 5));
    expect(route.status).toBe('found');
    expect(route.points).toHaveLength(3);
    expect(route.points[1]!.position.x).toBeCloseTo(4.2);
    expect(route.points[1]!.position.z).toBeCloseTo(1.8);

    for (let i = 1; i < route.points.length; i++) {
      const a = route.points[i - 1]!.position,
        b = route.points[i]!.position;

      for (let k = 0; k <= 100; k++) {
        expect(q.mesh.project(p(a.x + ((b.x - a.x) * k) / 100, 0, a.z + ((b.z - a.z) * k) / 100), 1e-6)).not.toBeNull();
      }
    }
  });
  it('bounds search and invalidates routes only when effective occupancy changes', () => {
    const q = build([strip(0), strip(2), strip(4), strip(2, 3)]);
    const a = p(1, 0, 1),
      b = p(5, 0, 1);
    expect(q.findPath(a, b, { maxExpandedNodes: 2 })).toMatchObject({ status: 'partial', reason: 'budget', expandedNodes: 2 });
    const route = q.findPath(a, b);
    expect(route.points).toHaveLength(2);
    const box = { min: p(2.9, 0, 0.9), max: p(3.1, 1, 1.1) };
    q.mesh.setBlocker('door', box);
    q.mesh.setBlocker('crate', box);
    q.mesh.setBlocker('crate', null);
    expect(q.mesh.revision).toBe(1);
    expect(q.findPath(a, b, { revision: route.revision }).status).toBe('stale');
    expect(q.findPath(a, b).status).toBe('unreachable');
    expect(q.mesh.project(p(3, 3, 1), 0.1)).not.toBeNull();
    q.mesh.setBlocker('door', null);
    expect(q.findPath(a, b).status).toBe('found');
  });
  it('serializes a directed transition and refuses unowned or unfinished traversal', () => {
    const from = p(1, 0, 1),
      to = p(1, 3, 1);
    const data = bakeNavigation3D([strip(0), strip(0, 3)], profile, [{ id: 'east', kind: 'lift', from, to }]);
    const q = new NavigationQuery3D(new NavigationMesh3D(JSON.parse(JSON.stringify(data))));
    expect(q.findPath(to, from).status).toBe('unreachable');
    expect(q.findPath(from, to).points[1]?.link?.id).toBe('east');
    const motion = {
      feet: { ...from },
      move: () => {
        throw new Error('ordinary motion during traversal');
      },
    };
    const agent = new NavigationAgent3D(q, motion, { speed: 2, traverse: () => 'complete' });
    agent.setDestination(to);
    agent.plan();
    agent.step(1 / 60);
    expect(agent.status).toBe('blocked');
  });
  it('hands off a running link and replans after landing if the overlay changed', () => {
    const feet = p(1, 0, 1),
      to = p(1, 3, 1);
    const data = bakeNavigation3D([strip(0), strip(0, 3), strip(4)], profile, [{ id: 'east', kind: 'lift', from: feet, to }]);
    const q = new NavigationQuery3D(new NavigationMesh3D(data));
    const agent = new NavigationAgent3D(
      q,
      {
        feet,
        move: () => {
          throw new Error('ordinary motion during traversal');
        },
      },
      {
        speed: 1,
        traverse(link, dt) {
          expect(link.kind).toBe('lift');
          feet.y += dt * 6;

          return feet.y === 3 ? 'complete' : 'running';
        },
      },
    );
    agent.setDestination(to);
    agent.plan();
    agent.step(0.25);
    q.mesh.setBlocker('far', { min: p(5), max: p(5, 1, 1) });
    expect(agent.status).toBe('traversing');
    agent.step(0.25);
    expect(agent.status).toBe('pending');
    agent.plan();
    agent.step(0.25);
    expect(agent.status).toBe('arrived');
  });
  it('detects lack of progress, bounds retries and waits for a new plan on change', () => {
    const q = build([strip(0), strip(2)]);
    const agent = new NavigationAgent3D(q, { feet: p(1, 0, 1), move: () => undefined }, { speed: 1, blockedSeconds: 0.1 });
    agent.setDestination(p(3, 0, 1));

    for (let i = 0; i < 3; i++) {
      expect(agent.status).toBe('pending');
      agent.plan();
      agent.step(0.11);
    }

    expect(agent.status).toBe('blocked');
    q.mesh.setBlocker('gate', { min: p(3), max: p(3, 2, 2) });
    expect(agent.status).toBe('pending');
    agent.plan();
    expect(agent.status).toBe('unreachable');
  });
  it('drives an actual capsule over a riser without writing its transform', () => {
    const world = new PhysicsWorld3D();

    for (const [x, y] of [
      [1, 0],
      [3, 0.2],
      [5, 0.4],
    ] as const) {
      world.add(new PhysicsBody3D({ type: 'static', position: p(x, y - 0.5, 1), shape: { type: 'box', halfExtents: p(1, 0.5, 1) } }));
    }

    const controller = new CharacterController3D(world, {
      radius: 0.2,
      halfHeight: 0.6,
      position: p(1, 0.81, 1),
      stepHeight: 0.25,
      snapDistance: 0.25,
    });
    controller.move(p(0, -0.1), 1 / 60);
    const motion = new CharacterNavigation3D(controller, { radius: 0.2, halfHeight: 0.6 });
    const q = build([strip(0), strip(2, 0.2), strip(4, 0.4)]);
    const agent = new NavigationAgent3D(q, motion, { speed: 2 });
    agent.setDestination(p(5, 0.4, 1));
    agent.plan();

    for (let i = 0; i < 240 && agent.status === 'moving'; i++) {
      world.step(1 / 60);
      agent.step(1 / 60);
    }

    expect(controller.grounded).toBe(true);
    expect(motion.feet.x).toBeGreaterThan(4.95);
    expect(motion.feet.y).toBeCloseTo(0.4, 3);
    expect(agent.status).toBe('arrived');
    world.destroy();
  });

  it('tracks a sloping support up and down and stops on its surface', () => {
    const world = new PhysicsWorld3D();
    const angle = Math.atan(0.65);
    world.add(
      new PhysicsBody3D({
        type: 'static',
        position: p(1, 0.65 - 0.1 / Math.cos(angle), 1),
        rotation: { x: 0, y: 0, z: Math.sin(angle / 2), w: Math.cos(angle / 2) },
        shape: { type: 'box', halfExtents: p(3, 0.1, 2) },
      }),
    );
    const options = { radius: 0.3, halfHeight: 0.5, position: p(0.4, 1.3, 1), snapDistance: 0.25 };
    const controller = new CharacterController3D(world, options);
    controller.move(p(0, -0.5), 1 / 60);
    const motion = new CharacterNavigation3D(controller, options);
    const q = new NavigationQuery3D(new NavigationMesh3D(bakeNavigation3D([strip(0, 0, 0, 1.3)], { ...profile, radius: 0.3 })));
    const agent = new NavigationAgent3D(q, motion, { speed: 1.6 });

    for (const x of [1.6, 0.4]) {
      agent.setDestination(p(x, x * 0.65, 1));
      agent.plan();

      for (let i = 0; i < 120 && agent.status === 'moving'; i++) {
        world.step(1 / 60);
        agent.step(1 / 60);
      }

      expect(agent.status).toBe('arrived');
      expect(controller.grounded).toBe(true);
      expect(motion.feet.x).toBeCloseTo(x, 1);
      expect(motion.feet.y).toBeCloseTo(x * 0.65, 1);
    }

    world.destroy();
  });
  it('replans around a closed bay and stops steering after an external shove', () => {
    const q = build([strip(0), strip(2), strip(4), strip(0, 0, 2), strip(2, 0, 2), strip(4, 0, 2)]);
    const feet = p(1, 0, 1);
    const agent = new NavigationAgent3D(
      q,
      {
        feet,
        move(d) {
          feet.x += d.x;
          feet.z += d.z;
        },
      },
      { speed: 2 },
    );
    agent.setDestination(p(5, 0, 1));
    agent.plan();
    expect(agent.path?.points).toHaveLength(2);
    q.mesh.setBlocker('bay', { min: p(2.5, 0, 0.4), max: p(3.5, 1, 1.6) });
    agent.step(0.1);
    expect(agent.status).toBe('pending');
    expect(feet.x).toBe(1);
    agent.plan();
    expect(agent.path?.corridor).toHaveLength(5);
    agent.step(0.1);
    feet.x = 0.25;
    agent.step(0.1);
    expect(agent.status).toBe('pending');
    agent.plan();

    for (let i = 0; i < 120 && agent.status === 'moving'; i++) {
      agent.step(0.05);
    }

    expect(agent.status).toBe('arrived');
  });
});
