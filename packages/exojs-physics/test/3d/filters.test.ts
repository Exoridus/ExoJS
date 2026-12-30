import { Collider3D, PhysicsBody3D, PhysicsWorld3D } from '@codexo/exojs/physics/3d';
import { expect, it } from 'vitest';

import { box, sphere, step, v } from './fixtures';

it('reports one stable owned hit per matching collider and resolves ties consistently', () => {
  const w = new PhysicsWorld3D();
  const a = w.add(new PhysicsBody3D({ type: 'static', shape: sphere(), position: v(3), mask: 0, group: 5 }));
  const c = a.addCollider({ shape: sphere(), sensor: true });
  const b = w.add(new PhysicsBody3D({ shape: sphere(), position: v(5), group: 5, mask: 0 }));
  const q = { shape: sphere() };
  const filter = { mask: 0, layer: 1, group: 5 };
  const all = w.castShapeAll(q, v(8), filter);
  expect(all.map(h => h.collider)).toEqual([c, a.collider, b.collider]);
  expect(all.map(h => h.fraction)).toEqual([0.25, 0.25, 0.5]);
  expect(w.castShape(q, v(8), filter)).toEqual(all[0]);
  expect(w.raycastAll(v(), v(1), 8, filter).map(h => h.collider)).toEqual([c, a.collider, b.collider]);
  expect(w.raycast(v(), v(1), 8, filter)?.collider).toBe(c);
  expect(w.castShapeAll(q, v(8), { ...filter, includeSensors: false, excludeBody: b })).toHaveLength(1);
  expect(w.overlapShape({ shape: box(8) }, filter)).toHaveLength(2);
  expect(w.castShapeAll(q, v(8), { mask: 0 })).toEqual([]);
  w.castShapeAll({ shape: sphere(), position: v(8) }, v(-8), filter);
  expect(all[0]!.point.x).toBeCloseTo(2.5);
  expect(all[0]!.normal.x).toBe(-1);
  c.setFilter({ group: -2, mask: -1 });
  expect(w.raycast(v(), v(1), 8, { group: -2, layer: 1 })).toBeNull();
  expect(a.group).toBe(5);
  expect(w.raycast(v(), v(1), 8, filter)?.collider).toBe(a.collider);
});

it('retires and recreates sleeping trigger pairs only on a real filter transition', () => {
  const w = new PhysicsWorld3D({ gravity: v() });
  const events: string[] = [];
  w.onEvent(e => events.push(e.type));
  const a = w.add(new PhysicsBody3D({ type: 'static', shape: box(), sensor: true, group: -7 }));
  const b = w.add(new PhysicsBody3D({ shape: sphere() }));
  step(w, 80);
  expect(b.sleeping).toBe(true);
  b.collider.setFilter({ group: -7 });
  step(w, 80);
  expect(events).toEqual(['triggerenter', 'triggerexit']);
  a.collider.setFilter({ group: 7 });
  step(w, 2);
  expect(events).toEqual(['triggerenter', 'triggerexit', 'triggerenter']);
  a.collider.setFilter({ mask: 0 });
  step(w, 1);
  expect(events.at(-1)).toBe('triggerexit');
});

it.each(['static', 'discrete'] as const)('uses the same group override in %s high speed sweeps', ccd => {
  for (const group of [-1, 1]) {
    const w = new PhysicsWorld3D({ gravity: v() });
    const mask = group === 1 ? 0 : -1;
    w.add(new PhysicsBody3D({ type: 'static', shape: box(0.01), mask, group }));
    const b = w.add(new PhysicsBody3D({ shape: sphere(0.1), position: v(-2), linearVelocity: v(300), ccd, mask, group }));
    step(w, 1);

    if (group === 1) {
      expect(b.position.x).toBeLessThan(0);
    } else {
      expect(b.position.x).toBeCloseTo(3);
    }
  }
});

it('validates filters atomically including empty queries, ownership and traversal', () => {
  const w = new PhysicsWorld3D({ gravity: v() });
  expect(() => w.raycast(v(), v(1), 5, { layer: NaN })).toThrow();
  expect(() => w.overlapShape({ shape: sphere() }, { group: 2 ** 31 })).toThrow();
  const c = new Collider3D({ shape: sphere() });
  c.setFilter({ layer: 8 });
  const a = w.add(new PhysicsBody3D({ colliders: [c] }));
  expect(() => c.setFilter({ layer: 2, group: 1.5 })).toThrow();
  expect(a.layer).toBe(8);
  w.add(new PhysicsBody3D({ shape: sphere(), position: v(0.99) }));
  step(w, 1);
  let visits = 0;
  w.forEachContact(() => {
    visits++;
    expect(() => c.setFilter({ group: -1 })).toThrow();
    expect(c.group).toBe(0);
  });
  expect(visits).toBeGreaterThan(0);
  a.destroy();
  expect(() => c.setFilter({ group: 1 })).toThrow();
});
