import {
  type FindPathOptions,
  GridSpace,
  NavigationDomain,
  Pathfinder,
  type RouteQuery,
  WaypointGraph,
} from '@codexo/exojs/navigation';
import { describe, expect, it } from 'vitest';

import { createNavigationHarness } from './navigationHarness';

class GridPlanner implements RouteQuery<GridSpace> {
  public calls = 0;
  private readonly _finder = new Pathfinder();

  public readonly findPathBetween = (grid: GridSpace, x: number, y: number, gx: number, gy: number, options?: FindPathOptions) => {
    this.calls++;

    return this._finder.findPathBetween(grid, x, y, gx, gy, options);
  };
}

describe('NavigationDomain', () => {
  it('shares one binding, isolates overrides and preserves partial results on the same grid', async () => {
    const { attachAgent, frame, scheduler } = await createNavigationHarness();
    const grid = new GridSpace(16, 1);
    const shared = new GridPlanner();
    const other = new GridPlanner();
    const town = new NavigationDomain(grid, { query: shared, scheduler: null });
    const settings = { maxExpandedNodes: 3, pruning: false };
    const guards = new NavigationDomain(grid, { scheduler: null, search: settings });
    settings.maxExpandedNodes = 100;
    const start = { x: 0.5, y: 0.5 };
    const goal = { x: 15.5, y: 0.5 };
    const a = attachAgent(start, movement => town.createAgent(movement)).agent;
    const b = attachAgent(start, movement => town.createAgent(movement)).agent;
    const guard = attachAgent(start, movement => guards.createAgent(movement)).agent;
    const boss = attachAgent(start, movement => town.createAgent(movement, { query: other })).agent;
    const scout = attachAgent(start, movement => guards.createAgent(movement, { search: { maxExpandedNodes: 64 } })).agent;
    expect(a.routes).toBe(b.routes);
    expect(a.routes).not.toBe(boss.routes);
    expect(guard.routes).toBe(scout.routes);

    for (const agent of [a, guard, boss, b, scout]) {
      agent.moveTo(goal);
    }

    frame();
    expect(shared.calls).toBe(2);
    expect(other.calls).toBe(1);
    expect(scheduler.stats.queriesThisStep).toBe(0);
    expect(guard.path).toMatchObject({ status: 'budget-exceeded', expandedNodes: 3, revision: grid.revision });
    expect(scout.path?.status).toBe('found');
    expect(guard.status).toBe('navigating');
    const preview = a.routes.findPathBetween(start.x, start.y, 3.5, 0.5);
    expect(preview.points.at(-1)?.x).toBe(3.5);
    expect(shared.calls).toBe(3);
    expect(a.path?.points.at(-1)?.x).toBe(goal.x);
    expect(a.destination?.x).toBe(goal.x);
  });

  it('charges the same scheduler for a grid specialist and a graph with a typed jump edge', async () => {
    const { attachAgent, scheduler, frame } = await createNavigationHarness(2);
    const graph = new WaypointGraph<{ impulse: number }>();
    graph.addEdge(graph.addNode(0, 0), graph.addNode(4, 0), { kind: 'jump', data: { impulse: 7 } });
    const grid = new GridSpace(8, 1);
    const ground = new NavigationDomain(grid, { query: new GridPlanner() });
    const air = new NavigationDomain(graph, { scheduler });
    const walker = attachAgent({ x: 0.5, y: 0.5 }, movement => ground.createAgent(movement)).agent;
    const jumper = attachAgent({ x: 0, y: 0 }, movement => air.createAgent(movement)).agent;
    walker.moveTo({ x: 7.5, y: 0.5 });
    jumper.moveTo({ x: 4, y: 0 });
    frame();
    expect(walker.scheduler).toBe(scheduler);
    expect(scheduler.stats.queriesThisStep).toBe(2);
    const charge = scheduler.stats.expandedNodesThisStep;
    expect(jumper.path).toBeNull();
    frame();
    expect(jumper.path?.edges[0]?.kind).toBe('jump');
    expect(jumper.path?.edges[0]?.data?.impulse).toBe(7);
    expect(charge).toBe(jumper.path!.expandedNodes + walker.path!.expandedNodes);
  });
});
