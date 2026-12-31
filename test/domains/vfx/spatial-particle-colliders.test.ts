import { describe, expect, test } from 'vitest';

import {
  ParticleColliders3D,
  type ParticleCollisionContact3D,
  ParticleCollisionFlag3D,
} from '../../../src/vfx/3d/collision/ParticleColliders3D';

const contact = (): ParticleCollisionContact3D => ({ collider: -1, normalX: 0, normalY: 0, normalZ: 0, contacts: 0 });

// Closed-form references use hand-computed contact times and geometry, independently of the packed implementation.
describe('bounded spatial visual collisions', () => {
  test('normalizes plane equations, sweeps to the intersection and splits normal/tangent velocity', () => {
    const colliders = new ParticleColliders3D();
    colliders.addPlane({ x: 0, y: 2, z: 0 }, 4, { restitution: 0.5, friction: 0.25 });
    const previous = { x: 0, y: 5, z: 0 };
    const position = { x: 4, y: 1, z: 2 };
    const velocity = { x: 4, y: -4, z: 2 };
    const hit = contact();
    expect(colliders.resolve(previous, position, velocity, 1, hit)).toBe(ParticleCollisionFlag3D.Contact);
    expect(position).toEqual({ x: 2, y: 3, z: 1 });
    expect(velocity).toEqual({ x: 3, y: 2, z: 1.5 });
    expect(hit).toEqual({ collider: 0, normalX: 0, normalY: 1, normalZ: 0, contacts: 1 });
  });

  test('depenetrates a plane while preserving already-outward velocity', () => {
    const colliders = new ParticleColliders3D();
    colliders.addPlane({ x: 1, y: 0, z: 0 });
    const position = { x: -1, y: 7, z: 9 };
    const velocity = { x: 3, y: 2, z: 1 };
    colliders.resolve({ x: -2, y: 0, z: 0 }, position, velocity);
    expect(position).toEqual({ x: 0, y: 7, z: 9 });
    expect(velocity).toEqual({ x: 3, y: 2, z: 1 });
  });

  test('catches a sphere crossed completely during a single step', () => {
    const colliders = new ParticleColliders3D();
    colliders.addSphere({ x: 0, y: 0, z: 0 }, 1, { restitution: 1 });
    const position = { x: 3, y: 0, z: 0 };
    const velocity = { x: 6, y: 0, z: 0 };
    const hit = contact();
    colliders.resolve({ x: -3, y: 0, z: 0 }, position, velocity, 0.5, hit);
    expect(position).toEqual({ x: -1.5, y: 0, z: 0 });
    expect(velocity).toEqual({ x: -6, y: 0, z: 0 });
    expect(hit.normalX).toBe(-1);
  });

  test('matches the independent offset-sphere intersection and reflected direction', () => {
    const colliders = new ParticleColliders3D();
    colliders.addSphere({ x: 2, y: -1, z: 3 }, 2, { restitution: 1 });
    const position = { x: 8, y: 0, z: 3 };
    const velocity = { x: 12, y: 0, z: 0 };
    colliders.resolve({ x: -4, y: 0, z: 3 }, position, velocity);
    expect(position.x).toBeCloseTo(2 - Math.sqrt(3), 10);
    expect(position.y).toBeCloseTo(0, 10);
    expect(position.z).toBe(3);
    expect(Math.hypot(velocity.x, velocity.y, velocity.z)).toBeCloseTo(12, 10);
    expect(velocity.x).toBeCloseTo(-6, 10);
    expect(velocity.y).toBeCloseTo(6 * Math.sqrt(3), 10);
  });

  test('does not collide with a missed sphere or a stationary exterior point', () => {
    const colliders = new ParticleColliders3D();
    colliders.addSphere({ x: 0, y: 0, z: 0 }, 1);
    const velocity = { x: 1, y: 0, z: 0 };
    expect(colliders.resolve({ x: -3, y: 2, z: 0 }, { x: 3, y: 2, z: 0 }, velocity)).toBe(0);
    expect(colliders.resolve({ x: -3, y: 0, z: 0 }, { x: -3, y: 0, z: 0 }, velocity)).toBe(0);
  });

  test('handles the sphere center and a particle moving outward from the surface', () => {
    const colliders = new ParticleColliders3D();
    colliders.addSphere({ x: 0, y: 0, z: 0 }, 2);
    const position = { x: 0, y: 0, z: 0 };
    const velocity = { x: 0, y: 0, z: 0 };
    colliders.resolve(position, position, velocity);
    expect(position).toEqual({ x: 0, y: 2, z: 0 });
    expect(colliders.resolve(position, { x: 0, y: 3, z: 0 }, { x: 0, y: 1, z: 0 })).toBe(0);
  });

  test.each([0, 1, 2])('sweeps the box on axis %i including particle radius', axis => {
    const colliders = new ParticleColliders3D();
    colliders.addBox({ x: -1, y: -1, z: -1 }, { x: 1, y: 1, z: 1 }, { restitution: 1 });
    const coordinates = ['x', 'y', 'z'] as const;
    const key = coordinates[axis]!;
    const previous = { x: 0, y: 0, z: 0 };
    const position = { x: 0, y: 0, z: 0 };
    const velocity = { x: 0, y: 0, z: 0 };
    previous[key] = -4;
    position[key] = 4;
    velocity[key] = 8;
    expect(colliders.resolve(previous, position, velocity, 0.25)).toBe(1);
    expect(position[key]).toBe(-1.25);
    expect(velocity[key]).toBe(-8);
  });

  test('depenetrates the nearest box face and rejects disjoint slabs', () => {
    const colliders = new ParticleColliders3D();
    colliders.addBox({ x: -1, y: -2, z: -3 }, { x: 1, y: 2, z: 3 });
    const position = { x: 0.7, y: 0, z: 0 };
    const velocity = { x: 0, y: 0, z: 0 };
    colliders.resolve(position, position, velocity);
    expect(position).toEqual({ x: 1, y: 0, z: 0 });
    expect(colliders.resolve({ x: -5, y: 5, z: 0 }, { x: 5, y: 5, z: 0 }, velocity)).toBe(0);
    expect(colliders.resolve({ x: -5, y: -20, z: 0 }, { x: 5, y: -10, z: 0 }, velocity)).toBe(0);
  });

  test('resolves capsule side and endcap penetration without inventing sweep support', () => {
    const colliders = new ParticleColliders3D();
    colliders.addCapsule({ x: 0, y: -2, z: 0 }, { x: 0, y: 2, z: 0 }, 1);
    const side = { x: 0.5, y: 0, z: 0 };
    const end = { x: 0, y: 2.5, z: 0 };
    colliders.resolve(side, side, { x: -1, y: 0, z: 0 });
    colliders.resolve(end, end, { x: 0, y: -1, z: 0 });
    expect(side).toEqual({ x: 1, y: 0, z: 0 });
    expect(end).toEqual({ x: 0, y: 3, z: 0 });
    expect(colliders.resolve({ x: -5, y: 0, z: 0 }, { x: 5, y: 0, z: 0 }, { x: 10, y: 0, z: 0 })).toBe(0);
  });

  test('capsule on-axis fallback is perpendicular, deterministic and works for a zero-length axis', () => {
    const colliders = new ParticleColliders3D();
    colliders.addCapsule({ x: -2, y: -2, z: 0 }, { x: 2, y: 2, z: 0 }, 1);
    const position = { x: 0, y: 0, z: 0 };
    colliders.resolve(position, position, { x: 0, y: 0, z: 0 });
    expect(position.x + position.y).toBeCloseTo(0, 12);
    expect(Math.hypot(position.x, position.y, position.z)).toBeCloseTo(1, 12);
    colliders.setCapsule(0, { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, 1);
    const point = { x: 0, y: 0, z: 0 };
    colliders.resolve(point, point, { x: 0, y: 0, z: 0 });
    expect(point).toEqual({ x: 1, y: 0, z: 0 });
  });

  test('trigger does not change integrated state, while kill clips and stops further contacts', () => {
    const colliders = new ParticleColliders3D();
    colliders.addPlane({ x: 0, y: 1, z: 0 }, 0, { response: 'trigger' });
    colliders.addPlane({ x: 1, y: 0, z: 0 }, 0, { response: 'kill' });
    colliders.addPlane({ x: 0, y: 0, z: 1 }, 0);
    const position = { x: -1, y: -1, z: -1 };
    const velocity = { x: -2, y: -2, z: -2 };
    const hit = contact();
    expect(colliders.resolve({ x: 1, y: 1, z: 1 }, position, velocity, 0, hit)).toBe(7);
    expect(position).toEqual({ x: 0, y: 0, z: 0 });
    expect(velocity).toEqual({ x: -2, y: -2, z: -2 });
    expect(hit.contacts).toBe(2);
    expect(hit.collider).toBe(1);
    const trigger = new ParticleColliders3D();
    trigger.addSphere({ x: 0, y: 0, z: 0 }, 1, { response: 'trigger' });
    const endpoint = { x: 3, y: 0, z: 0 };
    expect(trigger.resolve({ x: -3, y: 0, z: 0 }, endpoint, velocity)).toBe(5);
    expect(endpoint.x).toBe(3);
  });

  test('stable slots, bounded capacity and rejected edits preserve packed data', () => {
    const colliders = new ParticleColliders3D(2);
    expect(colliders.addSphere({ x: 1, y: 2, z: 3 }, 4)).toBe(0);
    expect(colliders.addBox({ x: -1, y: -2, z: -3 }, { x: 1, y: 2, z: 3 })).toBe(1);
    const version = colliders.version;
    const storage = colliders.data;
    const previous = storage.slice();
    expect(() => colliders.addPlane({ x: 0, y: 1, z: 0 })).toThrow(RangeError);
    expect(() => colliders.setSphere(0, { x: NaN, y: 0, z: 0 }, 1)).toThrow(RangeError);
    expect(colliders.data).toEqual(previous);
    expect(colliders.version).toBe(version);
    colliders.setSphere(0, { x: 4, y: 5, z: 6 }, 2);
    expect(colliders.data).toBe(storage);
    expect(Array.from(storage.subarray(4, 8))).toEqual([4, 5, 6, 2]);
    expect(colliders.count).toBe(2);
    expect(colliders.version).toBeGreaterThan(version);
    colliders.clear();
    expect(colliders.count).toBe(0);
    expect(storage.every(value => value === 0)).toBe(true);
    expect(colliders.addPlane({ x: 0, y: 1, z: 0 })).toBe(0);
  });

  test('rejects invalid bounded geometry and response coefficients', () => {
    expect(() => new ParticleColliders3D(65)).toThrow(RangeError);
    const colliders = new ParticleColliders3D();
    expect(() => colliders.addPlane({ x: 0, y: 0, z: 0 })).toThrow(RangeError);
    expect(() => colliders.addSphere({ x: 0, y: 0, z: 0 }, 0)).toThrow(RangeError);
    expect(() => colliders.addSphere({ x: 0, y: 0, z: 0 }, Number.MIN_VALUE)).toThrow(RangeError);
    expect(() => colliders.addSphere({ x: 0, y: 0, z: 0 }, 1, { restitution: 2 })).toThrow(RangeError);
    expect(() => colliders.addSphere({ x: 0, y: 0, z: 0 }, 1, { friction: NaN })).toThrow(RangeError);
    expect(() => colliders.addBox({ x: 0, y: 0, z: 0 }, { x: 1, y: 1, z: 0 })).toThrow(RangeError);
    expect(() => colliders.addBox({ x: 100_000_000, y: 0, z: 0 }, { x: 100_000_001, y: 1, z: 1 })).toThrow(RangeError);
    expect(() => colliders.setPlane(0, { x: 1, y: 0, z: 0 })).toThrow(RangeError);
    expect(colliders.count).toBe(0);
  });

  test('clones the published configuration with independent storage, mutations and contacts', () => {
    const source = new ParticleColliders3D(4);
    source.addPlane({ x: 0, y: 1, z: 0 }, 2, { restitution: 1 });
    source.addSphere({ x: 10, y: 0, z: 0 }, 1, { response: 'trigger' });
    const copy = source.clone();
    const published = source.data.slice();
    expect(copy.capacity).toBe(4);
    expect(copy.count).toBe(2);
    expect(copy.version).toBe(source.version);
    expect(copy.data).toEqual(published);
    expect(copy.data.buffer).not.toBe(source.data.buffer);

    source.clear();
    expect(copy.count).toBe(2);
    expect(copy.data).toEqual(published);
    const position = { x: 0, y: 0, z: 0 };
    const velocity = { x: 0, y: -4, z: 0 };
    expect(copy.resolve({ x: 0, y: 4, z: 0 }, position, velocity)).toBe(ParticleCollisionFlag3D.Contact);
    expect(position).toEqual({ x: 0, y: 2, z: 0 });
    expect(velocity).toEqual({ x: 0, y: 4, z: 0 });

    const sourceVersion = source.version;
    copy.setSphere(1, { x: 8, y: 0, z: 0 }, 2);
    expect(copy.addBox({ x: 20, y: -1, z: -1 }, { x: 22, y: 1, z: 1 })).toBe(2);
    expect(source.count).toBe(0);
    expect(source.version).toBe(sourceVersion);
    expect(source.data.every(value => value === 0)).toBe(true);
  });
});
