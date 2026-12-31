import { Time } from '@codexo/exojs';
import { type PointLike, Vector } from '@codexo/exojs/math';
import { describe, expect, it } from 'vitest';

import { FlowField, GridSpace, NavigationCrowd, NavigationPolicy } from '../../../src/navigation/2d/public';
import { gridFrom } from './helpers';

const step = Time.seconds(1 / 60);

class Body {
  public maxSpeed = 3;
  public stops = 0;

  public constructor(
    public x: number,
    public y: number,
  ) {}

  public move(direction: Readonly<PointLike>, distance: number): void {
    this.x += direction.x * distance;
    this.y += direction.y * distance;
  }

  public stop(): void {
    this.stops++;
  }
}

const run = (crowd: NavigationCrowd, frames = 1): void => {
  for (let i = 0; i < frames; i++) {
    crowd.fixedUpdate(step);
  }
};

describe('crowd commands', () => {
  it('keeps solo steering identical through removal, stopping, and re-registration of a distant neighbour', () => {
    const grid = new GridSpace(24, 5);
    const solo = new NavigationCrowd(grid);
    const paired = new NavigationCrowd(grid);
    const target = { x: 10.5, y: 1.5 };
    const a = new Body(0.5, 1.5);
    const b = new Body(0.5, 1.5);
    const fleet = solo.createGroup();
    const reference = paired.createGroup();
    fleet.add(a, a, { radius: 0.3 });
    reference.add(b, b, { radius: 0.3 });
    fleet.follow(target);
    reference.follow(target);
    const far = new Body(23.5, 4.5);
    paired.add(far, far, { radius: 0.3 });
    const extra = solo.add(far, far, { radius: 0.3 });

    for (let frame = 0; frame < 360; frame++) {
      if (frame === 5) {
        expect(solo.remove(extra)).toBe(true);
      }

      if (frame === 12) {
        grid.setCost(4, 1, 0);
      }

      if (frame === 40) {
        a.maxSpeed = b.maxSpeed = 0;
      }

      if (frame === 45) {
        a.maxSpeed = b.maxSpeed = 3;
        target.y = 3.5;
      }

      if (frame === 180) {
        solo.add(far, far, { radius: 0.3 });
      }

      run(solo);
      run(paired);
      expect([a.x, a.y, a.stops, solo.planningWork]).toEqual([b.x, b.y, b.stops, paired.planningWork]);
    }

    expect(a.x).toBeCloseTo(target.x);
    expect(a.y).toBeCloseTo(target.y);
    fleet.destroy();
    run(solo);
    expect([solo.fieldCount, solo.planningWork]).toEqual([0, 0]);
  });

  it('pins shared builds, splits and rejoins, bounds total work and reads one live target', () => {
    const grid = new GridSpace(10, 4);
    const crowd = new NavigationCrowd(grid, 8, { planningBudget: 3 });
    const a = crowd.createGroup(),
      b = crowd.createGroup();
    const target = { x: 9.5, y: 1.5 };
    a.follow(target);
    b.seek(9.5, 1.5);
    const first = new Body(0.5, 1.5),
      second = new Body(0.5, 2.5);
    a.add(first, first, { radius: 0.2 });
    b.add(second, second, { radius: 0.2 });
    run(crowd);
    expect(crowd.fieldCount).toBe(1);
    expect(crowd.planningWork).toBe(3);
    expect(first.x).toBe(0.5);
    run(crowd, 16);
    expect(first.x).toBeGreaterThan(0.5);
    target.y = 3.5;
    run(crowd);
    expect(crowd.fieldCount).toBe(2);
    b.seek(9.5, 3.5);
    run(crowd);
    expect(crowd.fieldCount).toBe(1);
    grid.setCost(9, 3, 0);
    run(crowd);
    expect(crowd.planningWork).toBe(0);
    grid.setCost(9, 3, 1);
    run(crowd, 20);
    expect(first.x).toBeGreaterThan(1);
    target.x = NaN;
    run(crowd);
    const before = first.x;
    run(crowd, 5);
    expect(first.x).toBe(before);
  });

  it('tracks a new target on the same step as grid or policy invalidation', () => {
    const grid = new GridSpace(10, 3);
    const policy = new NavigationPolicy();
    const crowd = new NavigationCrowd(grid);
    const group = crowd.createGroup({ policy, goalRadius: 1 });
    const body = new Body(5.5, 1.5);
    const beacon = { x: 9.5, y: 1.5 };
    group.add(body, body, { radius: 0.2 });
    group.follow(beacon);
    run(crowd);
    expect(body.x).toBeGreaterThan(5.5);
    beacon.x = 0.5;

    for (let i = 0; i < 5; i++) {
      grid.setCost(1, 0, 2 + i);
      const before = body.x;
      run(crowd);
      expect(body.x).toBeLessThan(before);
    }

    beacon.x = 9.5;
    policy.configure({ areaCosts: { mud: 3 } });
    const before = body.x;
    run(crowd);
    expect(body.x).toBeGreaterThan(before);
    beacon.x = NaN;
    run(crowd);
    beacon.x = 0.5;
    run(crowd, 3);
    expect(body.x).toBeLessThan(before);
  });

  it('prices entering anchors and abandons partial builds after a policy change', () => {
    const grid = new GridSpace(5, 3);
    const policy = new NavigationPolicy({ areaCosts: { mud: 15 } });
    policy.conditions.setArea(grid.nodeAt(2, 1), 'mud');
    const field = new FlowField(grid, grid.nodeAt(4, 1), 1, policy);
    const start = grid.nodeAt(0, 1);
    field.advance(1);
    expect(field.building).toBe(true);
    policy.configure({ areaCosts: { mud: 8 } });
    expect(field.building).toBe(false);
    expect(field.complete).toBe(false);
    field.advance();
    expect(field.cost(start)).toBeCloseTo(2 + 2 * Math.SQRT2);
    policy.configure({});
    expect(field.next(start)).toBe(-1);
    field.advance();
    expect(field.cost(start)).toBe(4);
  });

  it('shares compatible widths and respects policy identity, weights and revision', () => {
    const grid = new GridSpace(8, 3);
    const policy = new NavigationPolicy();
    const crowd = new NavigationCrowd(grid);
    const a = crowd.createGroup({ policy }),
      b = crowd.createGroup({ policy }),
      c = crowd.createGroup();

    for (const g of [a, b, c]) {
      g.seek(7.5, 1.5);
    }

    const body = new Body(0.5, 1.5),
      other = new Body(0.5, 0.5),
      third = new Body(0.5, 2.5);
    a.add(body, body, { radius: 0.25 });
    b.add(other, other, { radius: 0.15 });
    c.add(third, third, { radius: 0.2 });

    for (let i = 0; i < 3; i++) {
      policy.conditions.setArea(grid.nodeAt(3, i), 'gate');
    }

    policy.conditions.requireArea('gate', 'key');
    run(crowd, 10);
    expect(crowd.fieldCount).toBe(2);
    expect(body.x).toBe(0.5);
    expect(third.x).toBeGreaterThan(0.5);
    policy.configure({ capabilities: ['key'], areaCosts: { gate: 3 } });
    run(crowd, 10);
    expect(body.x).toBeGreaterThan(0.5);
    policy.conditions.requireArea('gate', 'hidden');
    const before = body.x;
    run(crowd);
    expect(body.x).toBe(before);
    expect(body.stops).toBe(1);
  });

  it('uses the entire square at side anchors and prevents forbidden manual motion', () => {
    const grid = new GridSpace(6, 2);
    const policy = new NavigationPolicy({ areaCosts: { water: 0 } });
    policy.conditions.setArea(grid.nodeAt(3, 1), 'water');
    const crowd = new NavigationCrowd(grid);
    const g = crowd.createGroup({ policy });
    const b = new Body(1, 1);
    const agent = g.add(b, b, { radius: 0.7 });
    g.seek(5, 1);
    run(crowd, 20);
    expect(b.x).toBe(1);
    agent.seek(5, 1);
    run(crowd, 80);
    expect(b.x).toBeLessThanOrEqual(2.300001);
  });

  it('denies a point-only diagonal even on a permissive grid', () => {
    const grid = gridFrom(['.#', '#.'], 'always');
    const crowd = new NavigationCrowd(grid);
    const g = crowd.createGroup();
    const b = new Body(0.5, 0.5);
    g.add(b, b, { radius: 0.15 });
    g.seek(1.5, 1.5);
    run(crowd, 10);
    expect([b.x, b.y]).toEqual([0.5, 0.5]);
  });

  it('centres even footprints and opens a second lane only when the body fits', () => {
    const grid = gridFrom(['...#....', '........', '...#....', '...#....']);
    const crowd = new NavigationCrowd(grid);
    const group = crowd.createGroup();
    const wide = new Body(1, 2),
      small = new Body(2.5, 1.5);
    group.add(wide, wide, { radius: 0.8 });
    const handle = group.add(small, small, { radius: 0.2 });
    group.seek(7, 2);
    run(crowd, 120);
    expect(crowd.fieldCount).toBe(2);
    expect(wide.x).toBe(1);
    expect(small.x).toBeGreaterThan(5);
    crowd.remove(handle);
    grid.setCost(3, 2, 1);
    const field = new FlowField(grid, grid.nodeAt(6, 1), 2);
    field.advance();
    const out = new Vector();
    expect(field.targetAt(1, 2, out)).toBe(true);
    expect([out.x, out.y]).toEqual([2, 2]);
    run(crowd, 160);
    expect(wide.x).toBeCloseTo(7);
  });

  it('allocates distinct slots, handles individual override and releases membership', () => {
    const crowd = new NavigationCrowd(new GridSpace(15, 9), 8, { maxGroups: 1 });
    const group = crowd.createGroup({ goalRadius: 2 });
    expect(() => crowd.createGroup()).toThrow();
    const a = new Body(0.5, 3.5),
      b = new Body(0.5, 5.5);
    const agent = group.add(a, a, { radius: 0.2 });
    group.add(b, b, { radius: 0.2 });
    group.seek(10, 4);
    agent.stop();
    run(crowd, 20);
    expect(a.x).toBe(0.5);
    group.seek(10, 4);
    run(crowd, 300);
    expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThan(1);

    for (const p of [a, b]) {
      expect(Math.hypot(p.x - 10, p.y - 4)).toBeLessThan(2);
    }

    group.stop();
    expect(crowd.remove(agent)).toBe(true);
    expect(group.size).toBe(1);
    group.destroy();
    expect(group.size).toBe(0);
    expect(() => group.seek(0, 0)).toThrow();
    const next = crowd.createGroup();
    crowd.destroy();
    expect(() => next.add(a, a, { radius: 0.2 })).toThrow();
  });

  it('shares arrival space across two commands and rotates a one-pop budget', () => {
    const crowd = new NavigationCrowd(new GridSpace(8, 8), 8, { planningBudget: 1 });
    const first = crowd.createGroup({ goalRadius: 2 });
    const second = crowd.createGroup({ goalRadius: 2 });
    const a = new Body(0.5, 0.5);
    const b = new Body(0.5, 7.5);
    first.add(a, a, { radius: 0.2 });
    second.add(b, b, { radius: 0.2 });
    first.seek(7.5, 0.5);
    second.seek(7.5, 7.5);

    for (let i = 0; i < 140; i++) {
      run(crowd);
      expect(crowd.planningWork).toBeLessThanOrEqual(1);
    }

    expect(a.x).toBeGreaterThan(1);
    expect(b.x).toBeGreaterThan(1);
    first.seek(4, 4);
    second.seek(4, 4);
    run(crowd, 240);
    expect(crowd.fieldCount).toBe(1);
    expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThan(1);
  });

  it('keeps pressure bounded while a dense queue turns into a narrow opening', () => {
    const grid = GridSpace.from(14, 8, (x, y) => (x === 6 && y !== 5 ? 0 : 1));
    const crowd = new NavigationCrowd(grid);
    const group = crowd.createGroup({ goalRadius: 2 });
    const bodies = Array.from({ length: 24 }, (_, i) => new Body(1 + (i % 6) * 0.65, 1 + Math.floor(i / 6) * 0.65));

    for (const body of bodies) {
      group.add(body, body, { radius: 0.23, avoidance: 0.12 });
    }

    group.seek(11, 4);
    let depth = 0;

    for (let i = 0; i < 540; i++) {
      run(crowd);

      for (const a of bodies) {
        if (a.x > 5.77 && a.x < 7.23) {
          expect(Math.abs(a.y - 5.5)).toBeLessThanOrEqual(0.270001);
        }

        for (const b of bodies) {
          if (b !== a) {
            depth = Math.max(depth, 0.46 - Math.hypot(a.x - b.x, a.y - b.y));
          }
        }
      }
    }

    expect(bodies.filter(a => a.x > 7.23).length).toBeGreaterThanOrEqual(20);
    expect(depth).toBeLessThan(0.1);
  });

  it('validates work limits and rejects groups without a grid', () => {
    expect(() => new NavigationCrowd().createGroup()).toThrow();

    for (const options of [{ iterations: 0 }, { iterations: 17 }, { planningBudget: 0 }, { maxGroups: 0 }]) {
      expect(() => new NavigationCrowd(undefined, 8, options)).toThrow();
    }
  });
});
