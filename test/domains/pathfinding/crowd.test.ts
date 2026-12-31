import { Time } from '@codexo/exojs';
import { type PointLike, Vector } from '@codexo/exojs/math';
import { describe, expect, it } from 'vitest';

import { FlowField, FlowFieldCache, GridSpace, NavigationCrowd, Pathfinder, TileNavigationSpace } from '../../../src/navigation/2d/public';
import { gridFrom } from './helpers';

const step = Time.seconds(1 / 60);

class Walker {
  public stops = 0;

  public constructor(
    public x: number,
    public y: number,
    public maxSpeed = 3,
  ) {}

  public move(direction: Readonly<PointLike>, distance: number): void {
    this.x += direction.x * distance;
    this.y += direction.y * distance;
  }

  public stop(): void {
    this.stops++;
  }
}

describe('shared field', () => {
  it.each(['never', 'no-corner-cutting', 'always'] as const)('matches weighted paths including destination costs with %s', policy => {
    const grid = gridFrom(['..#..', '..8#.', '.#...', '...#7'], policy);
    grid.setCost(1, 1, 0.25);
    const field = new FlowField(grid, 19);
    const planner = new Pathfinder();
    expect(field.advance(1)).toBe(1);
    expect(field.next(18)).toBe(-1);

    while (!field.complete) {
      expect(field.advance(3)).toBeLessThanOrEqual(3);
    }

    for (let node = 0; node < 20; node++) {
      if (!grid.isWalkable(grid.nodeX(node), grid.nodeY(node))) {
        expect(field.next(node)).toBe(-1);
        continue;
      }

      const path = planner.findPath(grid, node, 19);

      if (path.status === 'unreachable') {
        expect(field.cost(node)).toBe(Infinity);
      } else {
        expect(field.cost(node)).toBeCloseTo(path.cost, 10);

        if (node !== 19) {
          expect(field.cost(field.next(node))).toBeLessThan(field.cost(node));
        }
      }
    }
  });

  it('shares by footprint, invalidates a partial build and checks goal clearance', () => {
    const grid = gridFrom(['..#..', '.....', '..#..']);
    const cache = new FlowFieldCache(grid, 2);
    const small = cache.get(3);

    for (let i = 0; i < 100; i++) {
      expect(cache.get(3)).toBe(small);
    }

    const large = cache.get(3, 2);
    large.advance();
    expect(large.cost(0)).toBe(Infinity);
    small.advance(2);
    expect(small.next(3)).toBe(3);
    grid.setCost(2, 0, 1);
    expect(small.next(3)).toBe(-1);
    expect(large.complete).toBe(false);
    small.advance();
    large.advance();
    expect(large.cost(0)).toBe(3);
    expect(small.cost(0)).toBe(3);
    grid.setCost(4, 1, 0);
    large.advance();
    expect(large.next(3)).toBe(-1);
    grid.setCost(3, 0, 0);
    small.advance();
    expect(small.cost(3)).toBe(Infinity);
    expect(cache.get(0)).not.toBe(small);
    expect(cache.get(3)).not.toBe(small);
    expect(() => cache.get(-1)).toThrow(RangeError);
    expect(() => large.advance(0)).toThrow(RangeError);
  });

  it('uses logical tile offsets and ignores unrelated source revisions', () => {
    let terrain = 1;
    const source = {
      revision: 0,
      width: 3,
      height: 1,
      tileWidth: 16,
      tileHeight: 16,
      logicalOffset: { x: -10, y: 12 },
      getTileAt(x: number) {
        return x === 1 ? terrain : 1;
      },
    };
    const space = new TileNavigationSpace(source, { cost: tile => tile ?? 0 });
    const field = new FlowField(space, 2);
    field.advance();
    const out = new Vector();
    expect(field.targetAt(-2, 20, out)).toBe(true);
    expect([out.x, out.y]).toEqual([14, 20]);
    source.revision++;
    expect(field.advance()).toBe(0);
    terrain = 5;
    source.revision++;
    expect(field.targetAt(-2, 20, out)).toBe(false);
    field.advance();
    expect(field.cost(0)).toBe(6);
    terrain = 0;
    source.revision++;
    field.advance();
    expect(field.next(0)).toBe(-1);
  });
});

describe('local crowd steering', () => {
  it('crosses a tight diagonal passage without treating the entire step bounds as occupied', () => {
    const grid = gridFrom(['..#', '...', '#..']);
    const field = new FlowField(grid, grid.nodeAt(2, 2));
    const crowd = new NavigationCrowd(grid);
    const body = new Walker(0.5, 0.5, 15);
    const agent = crowd.add(body, body, { radius: 0.45 });
    const point = new Vector();
    field.advance();

    for (let i = 0; i < 16; i++) {
      expect(field.targetAt(body.x, body.y, point)).toBe(true);
      agent.seek(point.x, point.y);
      crowd.fixedUpdate(step);
    }

    expect(body.x).toBeCloseTo(2.5);
    expect(body.y).toBeCloseTo(2.5);
  });

  it('rejects a diagonal sweep through a blocked corner even when both endpoints fit', () => {
    const grid = gridFrom(['.#', '..'], 'always');
    const crowd = new NavigationCrowd(grid);
    const body = new Walker(0.8, 0.9, 60);
    crowd.add(body, body, { radius: 0.15 }).seek(1.1, 1.2);
    crowd.fixedUpdate(step);
    expect(body.x).toBeCloseTo(0.8);
    expect(body.y).toBeCloseTo(1.2);
  });

  it('passes head-on reproducibly without clipping or oscillating', () => {
    const pass = () => {
      const crowd = new NavigationCrowd();
      const a = new Walker(-3, 0);
      const b = new Walker(3, 0);
      crowd.add(a, a, { radius: 0.4 }).seek(3, 0);
      crowd.add(b, b, { radius: 0.4 }).seek(-3, 0);
      let closest = Infinity;

      for (let i = 0; i < 180; i++) {
        crowd.fixedUpdate(step);
        closest = Math.min(closest, Math.hypot(a.x - b.x, a.y - b.y));
      }

      expect(closest).toBeGreaterThanOrEqual(0.8);
      expect(a.x).toBeCloseTo(3);
      expect(b.x).toBeCloseTo(-3);

      return closest;
    };

    expect(pass()).toBe(pass());
  });

  it('queues through a narrow offset door and never enters a wall', () => {
    const grid = gridFrom(['....#.....', '....#.....', '..........', '....#.....', '....#.....']);
    const crowd = new NavigationCrowd(grid);
    const field = new FlowField(grid, grid.nodeAt(9, 4));
    field.advance();
    const point = new Vector();
    const walkers = [0.5, 1.5, 2.5, 3.5].map(x => {
      const body = new Walker(x, 0.5);

      return { body, agent: crowd.add(body, body, { radius: 0.22 }), done: false };
    });
    let closest = Infinity;

    for (let i = 0; i < 480; i++) {
      for (const w of walkers) {
        if (w.done) {
          continue;
        }

        const { x, y } = w.body;

        if (x > 9 && y > 4) {
          w.done = true;
          crowd.remove(w.agent);
          continue;
        }

        for (const other of walkers) {
          if (other !== w && !other.done) {
            closest = Math.min(closest, Math.hypot(x - other.body.x, y - other.body.y));
          }
        }

        if (Math.abs(x - 4.5) < 0.72) {
          expect(Math.abs(y - 2.5)).toBeLessThanOrEqual(0.28);
        }

        expect(field.targetAt(x, y, point)).toBe(true);
        w.agent.seek(point.x, point.y);
      }

      crowd.fixedUpdate(step);
    }

    expect(walkers.filter(w => w.done)).toHaveLength(4);
    expect(closest).toBeGreaterThanOrEqual(0.44);
  });

  it('separates coincident starts, clamps steps and stops adapters on disable and removal', () => {
    const crowd = new NavigationCrowd(new GridSpace(8, 3));
    const a = new Walker(2, 1.5, 1000);
    const b = new Walker(2, 1.5);
    const handle = crowd.add(a, a, { radius: 0.3 });
    crowd.add(b, b, { radius: 0.3 });
    handle.seek(2, 1.5);
    crowd.fixedUpdate(step);
    expect(a.x).toBeLessThan(b.x);
    handle.seek(0, 1.5);
    const before = a.x;
    crowd.fixedUpdate(step);
    expect(before - a.x).toBeCloseTo(0.5);
    crowd.onDisable();
    expect(a.stops).toBe(1);
    crowd.fixedUpdate(step);
    expect(crowd.remove(handle)).toBe(true);
    expect(crowd.remove(handle)).toBe(false);
    expect(a.stops).toBe(2);
  });
});
