import { Random } from '@codexo/exojs/math';
import { describe, expect, it } from 'vitest';

import { aabbOverlap } from '../../../src/physics/2d/Aabb';
import { AabbTreeBroadPhase } from '../../../src/physics/2d/broadphase/AabbTreeBroadPhase';
import type { CandidatePair } from '../../../src/physics/2d/broadphase/BroadPhase';
import type { Collider } from '../../../src/physics/2d/Collider';
import { BoxShape, CircleShape, PhysicsBody, PhysicsWorld } from '../../../src/physics/2d/index';
import { colliderAt } from './support';

const key = (pair: CandidatePair): string => `${pair.a.id}:${pair.b.id}`;

const grid = (cols: number, rows: number, spacing: number): Collider[] => {
  const world = new PhysicsWorld();
  const colliders: Collider[] = [];

  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      colliders.push(colliderAt(world, new BoxShape(10, 10), { x: x * spacing, y: y * spacing }));
    }
  }

  return colliders;
};

/** Brute-force O(n^2) reference: every true AABB-overlapping pair, as `"loId:hiId"` strings. */
const bruteForcePairs = (colliders: readonly Collider[]): Set<string> => {
  const out = new Set<string>();

  for (let i = 0; i < colliders.length; i++) {
    for (let j = i + 1; j < colliders.length; j++) {
      const a = colliders[i]!;
      const b = colliders[j]!;

      // Colliders of the same body are a compound shape, never a pair.
      if (a.body !== b.body && aabbOverlap(a.aabb, b.aabb)) {
        out.add(a.id < b.id ? `${a.id}:${b.id}` : `${b.id}:${a.id}`);
      }
    }
  }

  return out;
};

describe('AabbTreeBroadPhase', () => {
  it('reports every true AABB overlap (zero false negatives) and no false positives', () => {
    const colliders = grid(8, 5, 8); // 10px boxes 8px apart → neighbours overlap
    const broadPhase = new AabbTreeBroadPhase();
    const out: CandidatePair[] = [];

    broadPhase.computePairs(colliders, out);

    expect(new Set(out.map(key))).toEqual(bruteForcePairs(colliders));
  });

  it('produces a deterministic, id-sorted candidate order regardless of input array order', () => {
    // Two independent collider sets with identical geometry and matching id
    // sequences (each grid() builds its own PhysicsWorld, assigning ids from 1
    // in the same row-major order). Feeding one broad phase the forward set and
    // another the reversed set exercises different tree-build/insertion orders
    // without any single collider being tracked by two broad phases at once
    // (which would violate AabbTreeBroadPhase's single-owner _treeProxy contract).
    const forward = grid(6, 4, 7);
    const reversed = grid(6, 4, 7).reverse();
    const first: CandidatePair[] = [];
    const second: CandidatePair[] = [];

    new AabbTreeBroadPhase().computePairs(forward, first);
    new AabbTreeBroadPhase().computePairs(reversed, second);

    expect(first.map(key)).toEqual(second.map(key));

    const sorted = [...first].sort((p, q) => p.a.id - q.a.id || p.b.id - q.b.id).map(key);
    expect(first.map(key)).toEqual(sorted);
  });

  it('each pair is ordered a.id < b.id', () => {
    const colliders = grid(5, 5, 8);
    const broadPhase = new AabbTreeBroadPhase();
    const out: CandidatePair[] = [];

    broadPhase.computePairs(colliders, out);

    for (const pair of out) {
      expect(pair.a.id).toBeLessThan(pair.b.id);
    }
  });

  it('is stateful: candidate pairs update as colliders move across steps', () => {
    const world = new PhysicsWorld();
    const a = colliderAt(world, new BoxShape(10, 10), { x: 0, y: 0 });
    const b = colliderAt(world, new BoxShape(10, 10), { x: 100, y: 0 });
    const broadPhase = new AabbTreeBroadPhase();
    const out: CandidatePair[] = [];
    const pairId = a.id < b.id ? `${a.id}:${b.id}` : `${b.id}:${a.id}`;

    broadPhase.computePairs(world.colliders, out);
    expect(out.map(key)).toEqual([]);

    b.body.setTransform({ x: 5, y: 0 });
    broadPhase.computePairs(world.colliders, out);
    expect(out.map(key)).toEqual([pairId]);

    b.body.setTransform({ x: 100, y: 0 });
    broadPhase.computePairs(world.colliders, out);
    expect(out.map(key)).toEqual([]);
  });

  it('drops pairs referencing a collider once removeCollider is called', () => {
    const world = new PhysicsWorld();
    const a = colliderAt(world, new BoxShape(10, 10), { x: 0, y: 0 });
    const b = colliderAt(world, new BoxShape(10, 10), { x: 5, y: 0 });
    const broadPhase = new AabbTreeBroadPhase();
    const out: CandidatePair[] = [];

    broadPhase.computePairs([a, b], out);
    expect(out.length).toBe(1);

    broadPhase.removeCollider(a);
    broadPhase.computePairs([b], out);
    expect(out.length).toBe(0);
  });

  it('resets _treeProxy to -1 on every tracked collider when destroyed, so a later broad phase over the same colliders starts clean', () => {
    const colliders = grid(4, 4, 8);
    const broadPhase = new AabbTreeBroadPhase();
    const out: CandidatePair[] = [];

    broadPhase.computePairs(colliders, out);
    expect(colliders.every(c => c._treeProxy !== -1)).toBe(true);

    broadPhase.destroy();

    expect(colliders.every(c => c._treeProxy === -1)).toBe(true);
  });

  it('matches the brute-force oracle across many randomized, evolving configurations', () => {
    const rng = new Random(20260714);
    const world = new PhysicsWorld();
    const colliders: Collider[] = [];
    const shapeSizes = [4, 8, 16, 40]; // mixes dense clusters and sparse fields

    for (let i = 0; i < 60; i++) {
      const size = shapeSizes[Math.floor(rng.next(0, shapeSizes.length))]!;
      const shape = rng.next() < 0.3 ? new CircleShape(size / 2) : new BoxShape(size, size);
      colliders.push(colliderAt(world, shape, { x: rng.next(0, 200), y: rng.next(0, 200) }, 0, 'dynamic'));
    }

    const broadPhase = new AabbTreeBroadPhase();
    const out: CandidatePair[] = [];

    for (let step = 0; step < 40; step++) {
      // Move a random subset each step - exercises both the sync phase's
      // no-op fast path (colliders that stay put) and real reinsertions.
      for (const collider of colliders) {
        if (rng.next() < 0.4) {
          collider.body.setTransform({ x: rng.next(0, 200), y: rng.next(0, 200) });
        }
      }

      broadPhase.computePairs(world.colliders, out);

      expect(new Set(out.map(key))).toEqual(bruteForcePairs(world.colliders));
    }
  });

  it('never pairs two colliders of the same body', () => {
    const world = new PhysicsWorld();

    world.add(
      new PhysicsBody({
        type: 'dynamic',
        position: { x: 0, y: 0 },
        colliders: [
          { shape: new BoxShape(10, 10) },
          { shape: new BoxShape(10, 10), offset: { x: 4, y: 0 } },
          { shape: new CircleShape(6), offset: { x: -4, y: 0 } },
        ],
      }),
    );
    const other = colliderAt(world, new BoxShape(10, 10), { x: 6, y: 0 });

    const broadPhase = new AabbTreeBroadPhase();
    const out: CandidatePair[] = [];

    broadPhase.computePairs(world.colliders, out);

    expect(out.length).toBeGreaterThan(0);

    for (const pair of out) {
      expect(pair.a.body).not.toBe(pair.b.body);
    }

    // The separate body is still discovered against every collider it overlaps.
    expect(out.every(pair => pair.a === other || pair.b === other)).toBe(true);
  });
});

describe('sync early-out', () => {
  const boxesAt = (world: PhysicsWorld, count: number): Collider[] => {
    const colliders: Collider[] = [];

    for (let i = 0; i < count; i++) {
      colliders.push(colliderAt(world, new BoxShape(10, 10), { x: i * 40, y: 0 }));
    }

    return colliders;
  };

  const spyOnAabbReads = (collider: Collider) => vi.spyOn(Object.getPrototypeOf(collider) as { readonly aabb: unknown }, 'aabb', 'get');

  it('does not re-read any AABB when nothing has moved since the last sync', () => {
    const world = new PhysicsWorld();
    const colliders = boxesAt(world, 8);
    const broadPhase = new AabbTreeBroadPhase();

    broadPhase.sync(colliders);

    const reads = spyOnAabbReads(colliders[0]!);

    try {
      for (let i = 0; i < 10; i++) {
        broadPhase.sync(colliders);
      }

      expect(reads).not.toHaveBeenCalled();
    } finally {
      reads.mockRestore();
    }
  });

  it('visits a different same-length collider list without any new AABB writes', () => {
    const world = new PhysicsWorld();
    const [first, second] = boxesAt(world, 2);
    const broadPhase = new AabbTreeBroadPhase();

    broadPhase.sync([first!]);
    const reads = spyOnAabbReads(second!);

    try {
      broadPhase.sync([second!]);

      expect(reads).toHaveBeenCalled();
      expect(second!._treeProxy).not.toBe(-1);
    } finally {
      reads.mockRestore();
      broadPhase.destroy();
    }
  });

  it('re-walks after a collider is moved', () => {
    const world = new PhysicsWorld();
    const colliders = boxesAt(world, 4);
    const broadPhase = new AabbTreeBroadPhase();

    broadPhase.sync(colliders);
    colliders[0]!.body!.setTransform({ x: 500, y: 500 });

    const reads = spyOnAabbReads(colliders[0]!);

    try {
      broadPhase.sync(colliders);

      expect(reads).toHaveBeenCalled();
    } finally {
      reads.mockRestore();
    }
  });

  it('re-walks after the collider set grows', () => {
    const world = new PhysicsWorld();
    const colliders = boxesAt(world, 2);
    const broadPhase = new AabbTreeBroadPhase();

    broadPhase.sync(colliders);
    colliders.push(colliderAt(world, new BoxShape(10, 10), { x: 80, y: 0 }));

    const reads = spyOnAabbReads(colliders[0]!);

    try {
      broadPhase.sync(colliders);

      expect(reads).toHaveBeenCalled();
    } finally {
      reads.mockRestore();
    }
  });
  it('retries an interrupted sync instead of treating it as complete', () => {
    const world = new PhysicsWorld();
    const colliders = boxesAt(world, 3);
    const broadPhase = new AabbTreeBroadPhase();
    const reads = spyOnAabbReads(colliders[0]!);

    reads.mockImplementationOnce(() => {
      throw new Error('aabb read failed');
    });

    try {
      expect(() => broadPhase.sync(colliders)).toThrow('aabb read failed');
      reads.mockRestore();

      broadPhase.sync(colliders);

      expect(colliders.map(collider => collider._treeProxy)).not.toContain(-1);
    } finally {
      reads.mockRestore();
      broadPhase.destroy();
    }
  });
  it('reaches the complete, duplicate-free state when a sync is interrupted midway and retried', () => {
    const world = new PhysicsWorld();
    const colliders: Collider[] = [];

    for (let i = 0; i < 5; i++) {
      colliders.push(colliderAt(world, new BoxShape(10, 10), { x: i * 8, y: 0 }));
    }

    const broadPhase = new AabbTreeBroadPhase();
    const out: CandidatePair[] = [];

    // The third collider fails after two were inserted and before two were seen.
    Object.defineProperty(colliders[2]!, 'aabb', {
      configurable: true,
      get: () => {
        throw new Error('aabb read failed');
      },
    });

    try {
      expect(() => broadPhase.computePairs(colliders, out)).toThrow('aabb read failed');
    } finally {
      delete (colliders[2] as { aabb?: unknown }).aabb;
    }

    broadPhase.computePairs(colliders, out);

    const proxies = colliders.map(collider => collider._treeProxy);
    const visited: Collider[] = [];

    broadPhase.queryAabb({ minX: -1e6, minY: -1e6, maxX: 1e6, maxY: 1e6 }, visited);

    expect(new Set(proxies).size).toBe(colliders.length);
    expect(proxies).not.toContain(-1);
    expect(visited).toHaveLength(colliders.length);
    expect(new Set(visited).size).toBe(colliders.length);
    expect(out.map(key)).toEqual([...new Set(out.map(key))]);
    expect(new Set(out.map(key))).toEqual(bruteForcePairs(colliders));

    broadPhase.destroy();
  });
});
