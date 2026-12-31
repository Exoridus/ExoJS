import { expect, it, vi } from 'vitest';

import { Body } from '../../../../src/physics/3d/Body';
import { ContactRefresh } from '../../../../src/physics/3d/ContactRefresh';
import { Manifold } from '../../../../src/physics/3d/Manifold';
import { ContactScratch, Pair } from '../../../../src/physics/3d/Pair';
import { PhysicsWorld3D } from '../../../../src/physics/3d/PhysicsWorld3D';
import { sphere, turnZ, v } from './fixtures';

it('keeps witness identity through reordering and rejects recycled surface patches', () => {
  const a = new Body({ shape: sphere(1) }),
    b = new Body({ shape: sphere(1) });
  const pair = new Pair(a, b);
  const scratch = new ContactScratch();
  const m = new Manifold();
  m.normal.set(0, 1, 0);

  const prepare = (first: number, second: number) => {
    m.count = 0;
    m.point(0.01, first).set(first, 0, 0);
    m.point(0.01, second).set(second, 0, 0);
    pair.capture(m);
    pair.prepare(1 / 60, 1, scratch);
  };

  prepare(0, 1);
  const id = pair.points[0]!.id;
  pair.points[0]!.normal.impulse = 4;
  prepare(1, 0);
  expect(pair.points[1]!.id).toBe(id);
  expect(pair.points[1]!.normal.impulse).toBe(4);
  expect(pair.points[1]!.triangle).toBe(0);
  const base = new Pair(a, b);
  base.patches = [pair];
  base.patchCount = 1;
  base.invalidate();
  prepare(0, 1);
  expect(pair.points[0]!.id).not.toBe(id);
  expect(pair.points[0]!.normal.impulse).toBe(0);
});

it('transports both mass-frame anchors from their original references', () => {
  const a = new Body({ shape: sphere(1) }),
    b = new Body({ shape: sphere(1), position: v(2) });
  const p = new Pair(a, b),
    scratch = new ContactScratch(),
    m = new Manifold();
  m.normal.set(1, 0, 0);
  m.point(0.01).set(1, 0, 0);
  p.capture(m);
  p.prepare(1 / 60, 1, scratch);
  const id = p.points[0]!.id;
  a.teleport(v(0.2), turnZ(Math.PI / 2));
  b.teleport(v(2.1), turnZ(-Math.PI / 2));
  p.updateAnchors(scratch);
  expect(p.points[0]!.depth).toBeCloseTo(-1.89, 12);
  expect(p.points[0]!.p.y).toBeCloseTo(1, 12);
  a.teleport(v(), turnZ(0));
  b.teleport(v(2), turnZ(0));
  p.updateAnchors(scratch);
  expect(p.points[0]!.depth).toBeCloseTo(0.01, 12);
  expect(p.points[0]!.id).toBe(id);
});

it('bounds impending closure without publishing proximity as a collision', () => {
  const world = new PhysicsWorld3D({ gravity: v(), substeps: 1 });
  world['_refresh'] = new ContactRefresh();
  world.add(new Body({ type: 'static', shape: sphere() }));
  const b = world.add(new Body({ shape: sphere(), position: v(-2), linearVelocity: v(120) }));
  const events: string[] = [];
  world.onEvent(e => events.push(e.type));
  world.step(1 / 60);
  expect(b.position.x).toBeCloseTo(-1, 10);
  expect(events).toEqual([]);
  world.forEachContact(() => {
    throw new Error('Premature contact');
  });
  world.step(1 / 60);
  expect(events).toEqual(['collisionenter']);
});

it('reuses a stationary witness only within a tick and regenerates after pose edits', () => {
  const world = new PhysicsWorld3D({ gravity: v(), substeps: 4 });
  world['_refresh'] = new ContactRefresh();
  const collision = vi.spyOn(world['_collision'], 'test');
  world.add(new Body({ type: 'static', shape: sphere() }));
  const b = world.add(new Body({ shape: sphere(), position: v(-1) }));
  world.step(1 / 60);
  expect(collision).toHaveBeenCalledTimes(1);
  world.step(1 / 60);
  expect(collision).toHaveBeenCalledTimes(2);
  b.teleport(v(1));
  world.step(1 / 60);
  world.forEachContact((_a, _b, _p, n) => expect(n.x).toBe(1));
  expect(collision).toHaveBeenCalledTimes(3);
});
