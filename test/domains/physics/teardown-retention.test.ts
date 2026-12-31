import { describe, expect, it } from 'vitest';

import type { ContactGraph } from '../../../src/physics/2d/ContactGraph';
import { BoxShape, CircleShape, DistanceJoint, PhysicsBody, PhysicsWorld } from '../../../src/physics/2d/index';
import { buildChains } from './fields';

interface RetainedWorldState {
  _activeJoints: unknown[];
  _steppedBodies: unknown[];
  _leafScratch: unknown[];
  _ccdCandidates: unknown[];
  _islandParent: number[];
  _islandMinSleep: number[];
  _backend: { contactGraph: ContactGraph; spatialIndex: { _syncingCollider: unknown; _syncingProxy: number } };
  _query: {
    _scratchHits: unknown[];
    _scratchHitsForEach: unknown[];
    _scratchSeenForEach: unknown[];
    _castCandidates: unknown[];
    _castState: { target: unknown };
    _castStart: { shape: unknown; worldVertices: number[]; worldNormals: number[] };
    _castEnd: { shape: unknown; worldVertices: number[]; worldNormals: number[] };
  };
}

const retainedState = (world: PhysicsWorld): RetainedWorldState => world as unknown as RetainedWorldState;

const addBox = (world: PhysicsWorld, x: number, sensor = false): PhysicsBody =>
  world.add(new PhysicsBody({ type: 'dynamic', position: { x, y: 0 }, colliders: [{ shape: new BoxShape(10, 10), isSensor: sensor }] }));

describe('physics world teardown retention', () => {
  it('releases contact snapshots and solid contacts while a destroyed world remains referenced', () => {
    const world = new PhysicsWorld({ gravity: { x: 0, y: 0 } });
    const first = addBox(world, 0);
    addBox(world, 8);
    addBox(world, 4, true);
    world.step(1 / 60);
    const graph = retainedState(world)._backend.contactGraph;

    expect(graph.collisionStart.length).toBeGreaterThan(0);
    expect(graph.sensorEnter.length).toBeGreaterThan(0);
    expect(graph.solidContacts.length).toBeGreaterThan(0);
    world.destroy();

    expect(first.destroyed).toBe(true);
    expect(graph.recordCount).toBe(0);
    expect(graph.collisionStart).toHaveLength(0);
    expect(graph.collisionEnd).toHaveLength(0);
    expect(graph.sensorEnter).toHaveLength(0);
    expect(graph.sensorExit).toHaveLength(0);
    expect(graph.solidContacts).toHaveLength(0);
    expect(graph.removalCollisionEnd).toHaveLength(0);
    expect(graph.removalSensorExit).toHaveLength(0);
  });

  it('releases the broadphase collider used to discover neighbors', () => {
    const world = new PhysicsWorld();
    const body = addBox(world, 0);
    world.step(1 / 60);
    const spatialIndex = retainedState(world)._backend.spatialIndex;

    expect(spatialIndex._syncingCollider).toBe(body.colliders[0]);
    world.destroy();

    expect(spatialIndex._syncingCollider).toBeNull();
    expect(spatialIndex._syncingProxy).toBe(-1);
  });

  it('releases the last contact modifier context with the graph', () => {
    const world = new PhysicsWorld({ gravity: { x: 0, y: 0 }, contactModifier: () => undefined });
    const first = addBox(world, 0);
    addBox(world, 8);
    world.step(1 / 60);
    const graph = retainedState(world)._backend.contactGraph as unknown as { _modifierContext: { bodyA: unknown; colliderA: unknown } };

    expect(graph._modifierContext.bodyA).toBe(first);
    world.destroy();

    expect(graph._modifierContext.bodyA).toBeUndefined();
    expect(graph._modifierContext.colliderA).toBeUndefined();
  });

  it('releases the last active body and joint snapshots and island storage', () => {
    const { world } = buildChains(3, 5, { enableSleeping: true });
    world.step(1 / 60);
    const state = retainedState(world);

    expect(state._activeJoints).toHaveLength(15);
    expect(state._steppedBodies).toHaveLength(15);
    expect(state._islandParent.length).toBeGreaterThan(0);
    world.destroy();

    expect(state._activeJoints).toHaveLength(0);
    expect(state._steppedBodies).toHaveLength(0);
    expect(state._islandParent).toHaveLength(0);
    expect(state._islandMinSleep).toHaveLength(0);
  });

  it('releases query candidates and the previous shape-cast target without mutating caller results', () => {
    const world = new PhysicsWorld({ gravity: { x: 0, y: 0 } });
    const box = addBox(world, 0);
    const bounds = { minX: -20, minY: -20, maxX: 20, maxY: 20 };
    const hits = world.queryAabb(bounds);
    world.forEachAabbHit(bounds, undefined, () => undefined);
    const shape = new BoxShape(4, 4);
    const hit = world.castShape(shape, { x: -20, y: 0 }, { x: 40, y: 0 });
    const query = retainedState(world)._query;

    expect(query._scratchHits.length).toBeGreaterThan(0);
    expect(query._scratchHitsForEach.length).toBeGreaterThan(0);
    expect(query._castCandidates.length).toBeGreaterThan(0);
    expect(query._castState.target).not.toBeNull();
    expect(query._castStart.shape).toBe(shape);
    expect(query._castStart.worldVertices.length).toBeGreaterThan(0);
    world.destroy();

    expect(query._scratchHits).toHaveLength(0);
    expect(query._scratchHitsForEach).toHaveLength(0);
    expect(query._scratchSeenForEach).toHaveLength(0);
    expect(query._castCandidates).toHaveLength(0);
    expect(query._castState.target).toBeNull();
    expect(query._castStart.shape).toBeNull();
    expect(query._castEnd.shape).toBeNull();
    expect(query._castStart.worldVertices).toHaveLength(0);
    expect(query._castStart.worldNormals).toHaveLength(0);
    expect(hits).toHaveLength(1);
    expect(hits[0]?.body).toBe(box);
    expect(hit?.body).toBe(box);
    expect(world.queryAabb(bounds)).toHaveLength(0);
  });

  it('releases CCD candidates and its last synchronized broadphase leaf buffer', () => {
    const world = new PhysicsWorld({ gravity: { x: 0, y: 0 } });
    world.add(new PhysicsBody({ type: 'static', position: { x: 40, y: 0 }, colliders: [{ shape: new BoxShape(4, 400) }] }));
    const bullet = world.add(new PhysicsBody({ type: 'dynamic', isBullet: true, colliders: [{ shape: new CircleShape(2) }] }));
    bullet.linearVelocityX = 6000;
    world.step(1 / 60);
    const state = retainedState(world);

    expect(bullet.x).toBeLessThan(40);
    expect(state._ccdCandidates.length).toBeGreaterThan(0);
    expect(state._leafScratch.length).toBeGreaterThan(0);
    world.destroy();

    expect(state._ccdCandidates).toHaveLength(0);
    expect(state._leafScratch).toHaveLength(0);
  });

  it('clears teardown storage when destruction happens inside a collision callback', () => {
    const world = new PhysicsWorld({ gravity: { x: 0, y: 0 } });
    const a = addBox(world, 0);
    const b = addBox(world, 8);
    world.addJoint(new DistanceJoint({ bodyA: a, bodyB: b, length: 8, collideConnected: true }));
    let callbacks = 0;
    world.onCollisionStart.add(() => {
      callbacks++;
      world.destroy();
    });

    world.step(1 / 60);
    const state = retainedState(world);

    expect(callbacks).toBe(1);
    expect(world.destroyed).toBe(true);
    expect(state._steppedBodies).toHaveLength(0);
    expect(state._activeJoints).toHaveLength(0);
    expect(state._backend.contactGraph.solidContacts).toHaveLength(0);
    expect(() => world.destroy()).not.toThrow();
  });
});

it('reuses inactive contact constraints without retaining old bodies or contact records', () => {
  const world = new PhysicsWorld({ gravity: { x: 0, y: 0 } });
  const slots = (
    world as unknown as { _backend: { _solver: { _constraints: Array<{ record: unknown; bodyA: unknown; bodyB: unknown }> } } }
  )._backend._solver._constraints;
  let previous;

  for (let i = 0; i < 20; i++) {
    const first = addBox(world, 0);
    const second = addBox(world, 8);
    world.step(1 / 60);
    expect(slots).toHaveLength(1);
    const slot = slots[0]!;

    if (previous !== undefined) {
      expect(slot).toBe(previous);
    }

    expect(slot.record).toBeTruthy();
    previous = slot;
    world.destroyBody(first);
    world.destroyBody(second);
    world.step(1 / 60);
    expect(slot.bodyA === null && slot.bodyB === null && slot.record === null).toBe(true);
  }

  world.destroy();
  expect(slots).toHaveLength(0);
});
