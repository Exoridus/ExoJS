import { describe, expect, it } from 'vitest';

import { Body } from '../../../../src/physics/3d/Body';
import { Collider3D } from '../../../../src/physics/3d/Collider3D';
import { SatAxisKind } from '../../../../src/physics/3d/convexCache';
import { createConvexHull3D } from '../../../../src/physics/3d/ConvexHull3D';
import { BoxShape3D, SphereShape3D } from '../../../../src/physics/3d/geometry';
import { WeldJoint3D } from '../../../../src/physics/3d/joint3D';
import { PhysicsWorld3D } from '../../../../src/physics/3d/PhysicsWorld3D';
import { box, turnZ, v } from './fixtures';

const makeOctaHull = (r = 0.5) =>
  createConvexHull3D([
    v(r, 0, 0),
    v(-r, 0, 0),
    v(0, r, 0),
    v(0, -r, 0),
    v(0, 0, r),
    v(0, 0, -r),
    v(r * 0.65, r * 0.65, r * 0.45),
    v(-r * 0.65, r * 0.65, -r * 0.45),
    v(r * 0.65, -r * 0.65, -r * 0.45),
    v(-r * 0.65, -r * 0.65, r * 0.45),
  ]);

describe('3D world persistent convex pair cache integration', () => {
  it('stays unallocated for non-convex scenes and is never mutated by public one-shot queries', () => {
    const world = new PhysicsWorld3D({ gravity: v() });
    const a = world.add(new Body({ shape: new BoxShape3D(v(0.5, 0.5, 0.5)), position: v(0, 0, 0) })) as Body;
    const b = world.add(new Body({ shape: new SphereShape3D(0.5), position: v(0.9, 0, 0) })) as Body;

    world.step(1 / 60);
    expect(world['_convexCache']).toBeUndefined();

    // One-shot public queries with a convex probe must never allocate or mutate the persistent store.
    const hull = makeOctaHull(0.5);
    const hits = world.overlapShape({ shape: hull, position: v(0.1, 0, 0) });
    expect(hits).toContain(a);
    expect(hits).toContain(b);
    const cast = world.castShape({ shape: hull, position: v(-3, 0, 0) }, v(5, 0, 0));
    expect(cast).not.toBeNull();
    expect(world['_convexCache']).toBeUndefined();

    // Even when the store already exists, one-shot queries must not add entries or alter existing stamps.
    const c = world.add(new Body({ shape: hull, position: v(5, 0, 0) })) as Body;
    const d = world.add(new Body({ shape: hull, position: v(5.85, 0.4, 0) })) as Body;
    world.step(1 / 60);

    const store = world['_convexCache']!;
    expect(store).toBeDefined();
    const sizeBefore = store.size;
    const entryBefore = store.get(c, d);
    expect(entryBefore).toBeDefined();
    const stampBefore = entryBefore!.stamp;

    world.overlapShape({ shape: hull, position: v(5.2, 0.2, 0) });
    world.castShape({ shape: hull, position: v(3, 0, 0) }, v(4, 0, 0));
    world.castRay(v(3, 0, 0), v(1, 0, 0), 10);

    expect(store.size).toBe(sizeBefore);
    expect(store.get(c, d)?.stamp).toBe(stampBefore);
  });

  it('retains separated broadphase candidate caches independently of contact Pairs and evicts stale pairs', () => {
    const world = new PhysicsWorld3D({ gravity: v() });
    const hull = makeOctaHull(0.5);

    // Rotated octahedra positioned diagonally so their AABBs overlap while the solids are separated.
    const a = world.add(new Body({ shape: hull, position: v(0, 0, 0), rotation: turnZ(0.35), allowSleep: false })) as Body;
    const b = world.add(new Body({ shape: hull, position: v(0.88, 0.55, 0), rotation: turnZ(-0.4), allowSleep: false })) as Body;

    world.step(1 / 60);
    const store = world['_convexCache']!;
    expect(store).toBeDefined();
    expect(world['_pairs'].length).toBe(0);
    expect(store.size).toBe(1);

    const entry = store.get(a, b);
    expect(entry).toBeDefined();
    expect(entry!.kind).not.toBe(SatAxisKind.none);
    expect(entry!.tokenA).toBe(hull);
    expect(entry!.tokenB).toBe(hull);

    // Move far apart so broadphase AABBs no longer overlap; stale entry must be pruned after >2 outer steps.
    b.setVelocity(v(100, 0, 0));
    world.step(1 / 60);
    world.step(1 / 60);
    world.step(1 / 60);
    world.step(1 / 60);
    expect(store.size).toBe(0);
    expect(store.pooledCount).toBeGreaterThanOrEqual(1);

    // Re-enter broadphase: entry should be acquired from pool cleanly.
    b.setVelocity(v(0, 0, 0));
    b.teleport(v(0.88, 0.55, 0));
    world.step(1 / 60);
    expect(store.size).toBe(1);
    expect(store.get(a, b)).toBeDefined();
  });

  it('invalidates caches on teleport, disable, remove/transfer, child detach, non-colliding joint, destroy, and world destroy', () => {
    const worldA = new PhysicsWorld3D({ gravity: v() });
    const worldB = new PhysicsWorld3D({ gravity: v() });
    const hull = makeOctaHull(0.5);

    const a = worldA.add(new Body({ shape: hull, position: v(0, 0, 0), allowSleep: false })) as Body;
    const b = worldA.add(new Body({ shape: box(0.5, 0.5, 0.5), position: v(0.95, 0.1, 0), allowSleep: false })) as Body;
    const childHandle = a.addCollider(new Collider3D({ shape: hull, offset: v(0.3, 0, 0) }));
    const child = a.compound!.children[0]!;

    worldA.step(1 / 60);
    const storeA = worldA['_convexCache']!;
    expect(storeA.size).toBeGreaterThanOrEqual(1);
    expect(storeA.get(child, b)).toBeDefined();

    // 1. Teleport invalidates body and its children.
    a.teleport(v(0, 0, 0));
    expect(storeA.get(a, b)).toBeUndefined();
    expect(storeA.get(child, b)).toBeUndefined();

    // Re-populate cache.
    worldA.step(1 / 60);
    expect(storeA.get(child, b)).toBeDefined();

    // 2. Child removal invalidates detached child immediately.
    childHandle.destroy();
    expect(storeA.get(child, b)).toBeUndefined();

    // Re-populate primary pair.
    b.teleport(v(0.85, 0, 0));
    worldA.step(1 / 60);
    expect(storeA.get(a, b)).toBeDefined();

    // 3. Disablement invalidates immediately.
    b.setActive(false);
    expect(storeA.get(a, b)).toBeUndefined();
    b.setActive(true);
    worldA.step(1 / 60);
    expect(storeA.get(a, b)).toBeDefined();

    // 4. Adding a non-colliding joint invalidates the pair immediately.
    const joint = worldA.addJoint(new WeldJoint3D({ a, b, collideConnected: false }));
    expect(storeA.get(a, b)).toBeUndefined();
    worldA.removeJoint(joint);
    worldA.step(1 / 60);
    expect(storeA.get(a, b)).toBeDefined();

    // 5. Removal and world transfer leaves zero entries in worldA and builds independent cache in worldB.
    worldA.remove(b);
    expect(storeA.get(a, b)).toBeUndefined();
    expect(storeA.size).toBe(0);

    const c = worldB.add(new Body({ shape: hull, position: v(0, 0, 0), allowSleep: false })) as Body;
    worldB.add(b);
    worldB.step(1 / 60);
    const storeB = worldB['_convexCache']!;
    expect(storeB.size).toBe(1);
    expect(storeB.get(c, b)).toBeDefined();

    // 6. Body destruction invalidates immediately.
    b.destroy();
    expect(storeB.size).toBe(0);

    // 7. World destruction clears store and pool completely.
    const d = worldB.add(new Body({ shape: hull, position: v(0.8, 0, 0), allowSleep: false })) as Body;
    worldB.step(1 / 60);
    expect(storeB.get(c, d)).toBeDefined();
    worldB.destroy();
    expect(storeB.size).toBe(0);
    expect(storeB.pooledCount).toBe(0);
  });

  it('produces deterministic identical trajectories on multi-body tumbling convex pile', () => {
    const run = () => {
      const world = new PhysicsWorld3D({ gravity: v(0, -9.81, 0) });
      world.add(new Body({ type: 'static', shape: box(5, 0.5, 5), position: v(0, -0.5, 0) }));
      const hullA = makeOctaHull(0.45);
      const hullB = makeOctaHull(0.35);
      const bodies: Body[] = [];

      for (let i = 0; i < 8; i++) {
        bodies.push(
          world.add(
            new Body({
              shape: i % 2 === 0 ? hullA : hullB,
              position: v((i % 2) * 0.25 - 0.125, 0.6 + i * 0.95, ((i >> 1) % 2) * 0.25 - 0.125),
              rotation: turnZ(i * 0.31),
              linearVelocity: v(0, 0, 0),
              angularVelocity: v(0.5 * ((i % 3) - 1), 0.7, -0.3),
            }),
          ) as Body,
        );
      }

      for (let s = 0; s < 90; s++) {
        world.step(1 / 60);
      }

      return bodies.map(b => [b.position.x, b.position.y, b.position.z, b.rotation.x, b.rotation.y, b.rotation.z, b.rotation.w]);
    };

    expect(run()).toEqual(run());
  });
});
