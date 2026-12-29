import {
  GridSpace,
  NavigationActions,
  NavigationConditions,
  NavigationGrid,
  NavigationPolicy,
  type PathEdge,
  Pathfinder,
  TileNavigationSpace,
  WaypointGraph,
} from '@codexo/exojs/navigation/2d';
import {
  bakeNavigation3D,
  NavigationAgent3D,
  type NavigationLink3D,
  NavigationMesh3D,
  NavigationQuery3D,
} from '@codexo/exojs/navigation/3d';
import { describe, expect, it, vi } from 'vitest';

const p = (x: number, y = 0, z = 1) => ({ x, y, z });
const deck = (y: number) => ({ vertices: [p(0, y, 0), p(4, y, 0), p(4, y, 2), p(0, y, 2)] });
const body = { radius: 0.2, height: 1.6, maxSlope: 0.6, stepHeight: 0.2 };
const lift = { id: 'A', kind: 'lift', from: p(1), to: p(1, 3) };
const mesh = new NavigationMesh3D(bakeNavigation3D([deck(0), deck(3)], body, [lift]));

describe('Traversal ownership', () => {
  it('excludes the unowned lift before movement', () => {
    const q = new NavigationQuery3D(mesh);
    const agent = new NavigationAgent3D(
      q,
      {
        feet: p(1),
        move() {
          throw Error('walk');
        },
      },
      { speed: 1 },
    );
    agent.setDestination(p(1, 3));
    agent.plan();
    expect(agent.status).toBe('unreachable');
  });
});

import { createNavigationHarness } from './navigationHarness';

const busy = () => ({ step: () => 'running' as const, cancel: vi.fn() });
const ladder = { ...lift, from: p(3), to: p(3, 3), id: 'B', kind: 'ladder', requires: ['grip'], climb: 3, domain: 'deck', cost: 2 };
const stacked = new NavigationMesh3D(
  JSON.parse(JSON.stringify(bakeNavigation3D([deck(0), deck(3)], body, [{ ...lift, cost: 1 }, ladder]))),
);

describe('Filtered polygon search', () => {
  it('reconstructs the selected parallel link and invalidates paths on price, rights and availability changes', () => {
    const policy = new NavigationPolicy({ domains: ['deck'], capabilities: ['grip'], maxClimb: 3 });
    const query = new NavigationQuery3D(stacked, policy);
    const actions = new NavigationActions<NavigationLink3D>({ lift: busy, ladder: busy });
    const plan = () => query.findPath(p(1), p(1, 3), { actions });
    const first = plan();
    expect(first.points[1]?.link?.id).toBe('A');
    policy.conditions.setCost('A', 8);
    expect(query.findPath(p(1), p(1, 3), { revision: first.revision }).status).toBe('stale');
    expect(plan().points.find(w => w.link)?.link?.id).toBe('B');
    expect(plan().cost).toBe(2);
    policy.conditions.setAvailable('B', false);
    expect(plan().cost).toBe(8);
    policy.conditions.setAvailable('A', false);
    expect(plan()).toMatchObject({ status: 'unreachable', denials: ['unavailable'] });
    policy.conditions.setAvailable('B', true);

    for (const [rules, reason] of [
      [{}, 'domain'],
      [{ domains: ['deck'] }, 'climb'],
      [{ domains: ['deck'], maxClimb: 3 }, 'capability'],
    ] as const) {
      policy.configure(rules);
      expect(plan().denials).toContain(reason);
    }

    expect(query.findPath(p(1), p(1, 3), { actions, maxExpandedNodes: 1 }).status).toBe('partial');
  });

  it('plans only for registered actions, validates the exit and never integrates a walk during a link', () => {
    const policy = new NavigationPolicy({ domains: ['deck'], capabilities: ['grip'], maxClimb: 3 });
    const feet = p(3),
      move = vi.fn(),
      start = vi.fn((link: NavigationLink3D) => ({
        step: () => {
          Object.assign(feet, link.to);

          return 'complete' as const;
        },
        cancel: vi.fn(),
      }));
    const agent = new NavigationAgent3D(
      new NavigationQuery3D(stacked, policy),
      { feet, move },
      { speed: 1, body, actions: new NavigationActions<NavigationLink3D>({ ladder: start }) },
    );
    agent.setDestination(p(3, 3));
    agent.plan();
    expect(start).not.toHaveBeenCalled();
    expect(agent.path?.denials).toContain('missing-handler');
    agent.step(0.1);
    agent.step(0.1);
    expect(agent.status).toBe('arrived');
    expect(start.mock.calls[0]?.[0].id).toBe('B');
    expect(move).not.toHaveBeenCalled();
  });

  it('separates invalid endpoints, unexpected decks, one-way isolation and incompatible bakes', () => {
    const query = new NavigationQuery3D(mesh);
    expect(query.findPath(p(1), p(1, 10)).invalidEndpoint).toBe('goal');
    expect(query.findPath(p(1), p(1), { goalPolygon: 1 }).reason).toBe('wrong-floor');
    expect(query.findPath(p(1, 3), p(1)).reason).toBe('disconnected');
    expect(() => new NavigationAgent3D(query, { feet: p(1), move: vi.fn() }, { speed: 1, body: { ...body, radius: 1 } })).toThrow(
      RangeError,
    );
  });

  it('cancels exactly once on replacement and times out independent operations', () => {
    const sessions = [busy(), busy()];
    const operations = [...sessions];
    const actions = new NavigationActions<NavigationLink3D>({ lift: () => operations.shift()! }, 0.15);
    const query = new NavigationQuery3D(mesh);

    const spawn = () => {
      const actor = new NavigationAgent3D(query, { feet: p(1), move: vi.fn() }, { speed: 1, actions });
      actor.setDestination(p(1, 3));
      actor.plan();
      actor.step(0.1);

      return actor;
    };

    const a = spawn(),
      b = spawn();
    a.setDestination(null);
    a.setDestination(null);
    expect(sessions[0]!.cancel).toHaveBeenCalledTimes(1);
    expect(b.status).toBe('traversing');
    b.step(0.1);
    expect(b.failure).toBe('timeout');
    expect(sessions[1]!.cancel).toHaveBeenCalledTimes(1);
  });

  it.each(['failed', 'complete'] as const)('reports an unsuccessful %s action', outcome => {
    const agent = new NavigationAgent3D(
      new NavigationQuery3D(mesh),
      { feet: p(1), move: vi.fn() },
      { speed: 1, actions: new NavigationActions<NavigationLink3D>({ lift: () => ({ step: () => outcome, cancel: vi.fn() }) }) },
    );
    agent.setDestination(p(1, 3));
    agent.plan();
    agent.step(0.1);
    expect(agent.failure).toBe(outcome === 'failed' ? 'failed' : 'wrong-exit');
  });
});

describe('2D policy bindings', () => {
  const finder = new Pathfinder();
  it('protects the full footprint and reweights the same fence without changing the source', () => {
    const base = GridSpace.from(9, 7, (x, y) => (x === 4 && y >= 2 && y !== 4 ? 0 : 1), { diagonals: 'never' });
    const policy = new NavigationPolicy();
    const narrow = new NavigationGrid(base, policy),
      wide = new NavigationGrid(base, policy, 2);
    const path = (space: NavigationGrid) => finder.findPath(space, base.nodeAt(1, 4), base.nodeAt(7, 4), { smooth: true });
    const first = path(narrow);
    expect(first.cost).toBe(6);
    expect(path(wide).cost).toBe(14);
    policy.conditions.setArea(base.nodeAt(4, 4), 'gate');
    policy.configure({ areaCosts: { gate: 12 } });
    expect(narrow.revision).not.toBe(first.revision);
    expect(path(narrow).cost).toBe(12);
    policy.configure({ areaCosts: { gate: 0 } });
    base.setCost(4, 0, 0);
    base.setCost(4, 1, 0);
    expect(path(narrow).reason).toBe('disconnected');
    expect(base.costAt(4, 4)).toBe(1);
    expect(finder.findPath(narrow, 0, 4).reason).toBe('invalid-goal');
    expect(finder.findPath(wide, 8, 8).reason).toBe('invalid-start');
  });

  it('resamples isometric tile revisions with logical offsets and shared area weights', () => {
    const tiles = {
      width: 3,
      height: 2,
      tileWidth: 64,
      tileHeight: 32,
      projection: { orientation: 'isometric', logicalTileWidth: 32, logicalTileHeight: 32 },
      revision: 0,
      logicalOffset: { x: 10, y: 20 },
      getTileAt(x: number, y: number) {
        return x === 1 && y === 0 && this.revision ? 0 : 1;
      },
    };
    const source = new TileNavigationSpace(tiles, { diagonals: 'never', cost: t => t ?? 0 });
    const group = new NavigationGrid(source, new NavigationPolicy());
    const plan = () => finder.findPathBetween(group, 26, 36, 90, 36);
    expect(plan().cost).toBe(2);
    tiles.revision++;
    expect(plan().cost).toBe(4);
    expect(plan().points.at(-1)).toMatchObject({ x: 90, y: 36 });
  });

  it('filters a hex hub while retaining a valid detour and the authored graph', () => {
    const g = new WaypointGraph();
    const center = g.addNode(0, 0);
    const ring = Array.from({ length: 6 }, (_, i) => g.addNode(Math.cos((i * Math.PI) / 3), Math.sin((i * Math.PI) / 3)));
    ring.forEach((id, i) => {
      g.connect(id, ring[(i + 1) % 6]!, { cost: 1 });
      g.connect(id, center, { cost: 1, traversal: { id: 'hub', requires: ['key'] } });
    });
    const policy = new NavigationPolicy();
    const view = g.withPolicy(policy);
    const plan = () => finder.findPath(view, 1, 4);
    expect(plan().cost).toBe(3);
    policy.configure({ capabilities: ['key'] });
    expect(plan().cost).toBe(2);
    policy.conditions.setCost('hub', 0.1);
    expect(plan().cost).toBeCloseTo(0.2);
    policy.conditions.setAvailable('hub', false);
    expect(plan().cost).toBe(3);
  });

  it('starts on the entry anchor, suspends steering and finishes even when the link closes mid-action', async () => {
    const h = await createNavigationHarness();
    const graph = new WaypointGraph();
    const a = graph.addNode(0, 0),
      b = graph.addNode(2, 0),
      c = graph.addNode(4, 0);
    graph.connect(a, b);
    graph.addEdge(b, c, { traversal: { id: 'boat', action: 'board' } });
    const world = new NavigationConditions();
    const policy = new NavigationPolicy({}, world);
    expect(finder.findPath(graph.withPolicy(policy), a, c).denials).toContain('missing-handler');
    let land = false;
    const start = vi.fn(() => ({
      step() {
        if (!land) {
          return 'running' as const;
        }

        node.x = 4;

        return 'complete' as const;
      },
      cancel: vi.fn(),
    }));
    const actions = new NavigationActions<PathEdge>({ board: start });
    const { node, agent, movement } = h.addAgent({ x: 0, y: 0 }, { space: graph.withPolicy(policy, actions) });
    movement.maxSpeed = 60;
    agent.moveTo({ x: 4, y: 0 });
    h.frame(8);
    expect(agent.traversing).toBe(true);
    expect(node.x).toBeCloseTo(2);
    const moves = movement.moves;
    world.setAvailable('boat', false);
    h.frame(2);
    land = true;
    h.frame(48);
    expect(agent.status).toBe('arrived');
    expect(start).toHaveBeenCalledTimes(1);
    expect(movement.moves).toBe(moves);
  });

  it('cancels the owned action on stop without moving and isolates separate profiles', async () => {
    const h = await createNavigationHarness();
    const graph = new WaypointGraph();
    const a = graph.addNode(0, 0),
      b = graph.addNode(5, 0);
    graph.addEdge(a, b, { traversal: { id: 'rope', action: 'use', requires: ['rope'] } });
    const action = busy();
    const actions = new NavigationActions<PathEdge>({ use: () => action });
    const policy = new NavigationPolicy({ capabilities: ['rope'] });
    const { agent, movement } = h.addAgent({ x: 0, y: 0 }, { space: graph.withPolicy(policy, actions) });
    agent.moveTo({ x: 5, y: 0 });
    h.frame(5);
    expect(agent.traversing).toBe(true);
    expect(finder.findPath(graph.withPolicy(new NavigationPolicy(), actions), a, b).status).toBe('unreachable');
    agent.stop();
    agent.stop();
    expect(action.cancel).toHaveBeenCalledTimes(1);
    expect(movement.moves).toBe(0);
  });

  it('rejects invalid costs without publishing a partial update', () => {
    const policy = new NavigationPolicy({ areaCosts: { ice: 2 } });
    const before = policy.revision;
    expect(() => policy.configure({ areaCosts: { ice: -1 } })).toThrow(RangeError);
    expect(() => policy.conditions.setCost('bad', NaN)).toThrow(RangeError);
    expect(policy.revision).toBe(before);
  });
});

describe('Lifecycle and cache boundaries', () => {
  it('excludes undersized anchors even for a default-size flow query and reports snapped external targets', () => {
    const source = new GridSpace(3, 2);
    const large = new NavigationGrid(source, new NavigationPolicy(), 2);
    expect(large.costAt(2, 0)).toBe(0);
    expect(large.costAt(1, 0)).toBe(1);
    const single = new NavigationGrid(source, new NavigationPolicy());
    expect(new Pathfinder().findPathBetween(single, 0, 0, 5, 0, { snapToNearest: true }).reason).toBe('substitute');
  });

  it.each(['remove', 'replace', 'inside'] as const)('does not restart a cancelled 2D operation on %s', async mode => {
    const h = await createNavigationHarness();
    const graph = new WaypointGraph();
    const a = graph.addNode(0, 0),
      b = graph.addNode(10, 0),
      c = graph.addNode(-10, 0);
    graph.addEdge(a, b, { traversal: { id: 'boat', action: 'board' } });
    graph.addEdge(a, c);
    const action = busy();
    const start = vi.fn(() => {
      if (mode === 'inside') {
        agent.stop();
      }

      return action;
    });
    const actions = new NavigationActions<PathEdge>({ board: start });
    const { agent } = h.addAgent({ x: 0, y: 0 }, { space: graph.withPolicy(new NavigationPolicy(), actions) });
    agent.moveTo({ x: 10, y: 0 });
    h.frame(4);

    if (mode === 'remove') {
      h.scene.systems.remove(h.scheduler);
    }

    if (mode === 'replace') {
      agent.moveTo({ x: -10, y: 0 });
    }

    h.frame(5);
    expect(start).toHaveBeenCalledTimes(1);
    expect(action.cancel).toHaveBeenCalledTimes(1);
    expect(agent.traversing).toBe(false);
    expect(h.errors).toEqual([]);
  });

  it('handles cancellation during creation and exceptions without resurrecting traversal', () => {
    const operation = {
      step: vi.fn(() => {
        throw Error('interrupted');
      }),
      cancel: vi.fn(),
    };
    let stop = true;
    const actions = new NavigationActions<NavigationLink3D>({
      lift() {
        if (stop) {
          agent.setDestination(null);
        }

        return operation;
      },
    });
    const agent = new NavigationAgent3D(new NavigationQuery3D(mesh), { feet: p(1), move: vi.fn() }, { speed: 1, actions });
    agent.setDestination(p(1, 3));
    agent.plan();
    agent.step(0.1);
    expect(agent.status).toBe('idle');
    expect(operation.step).not.toHaveBeenCalled();
    expect(operation.cancel).toHaveBeenCalledTimes(1);
    stop = false;
    agent.setDestination(p(1, 3));
    agent.plan();
    expect(() => agent.step(0.1)).toThrow('interrupted');
    expect(agent.failure).toBe('failed');
    agent.step(0.1);
    expect(operation.step).toHaveBeenCalledTimes(1);
    expect(operation.cancel).toHaveBeenCalledTimes(2);
  });
});

it.each(['stop', 'close'] as const)('checks ownership after the stop callback can %s', async mode => {
  const h = await createNavigationHarness();
  const graph = new WaypointGraph();
  const a = graph.addNode(0.01, 0),
    b = graph.addNode(10, 0);
  graph.addEdge(a, b, { traversal: { id: 'boat', action: 'board' } });
  const start = vi.fn(busy);
  const policy = new NavigationPolicy();
  const actions = new NavigationActions<PathEdge>({ board: start });
  const { agent, movement } = h.addAgent({ x: 0, y: 0 }, { space: graph.withPolicy(policy, actions) });

  movement.stop = () => {
    if (mode === 'stop') {
      agent.stop();
    } else {
      policy.conditions.setAvailable('boat', false);
    }
  };

  agent.moveTo({ x: 10, y: 0 });
  h.frame(60);
  expect(start).not.toHaveBeenCalled();
  expect(agent.status).toBe(mode === 'stop' ? 'idle' : 'unreachable');
  expect(h.errors).toEqual([]);
});

it('rejoins a bridge before turning after a mid-edge revision', async () => {
  const h = await createNavigationHarness();
  const graph = new WaypointGraph();
  const a = graph.addNode(0, 0),
    b = graph.addNode(10, 0),
    c = graph.addNode(10, 10);
  graph.connect(a, b);
  graph.connect(b, c);
  const policy = new NavigationPolicy();
  const { node, agent, movement } = h.addAgent({ x: 0, y: 0 }, { space: graph.withPolicy(policy), scheduler: null });
  movement.maxSpeed = 60;
  agent.moveTo({ x: 10, y: 10 });
  h.frame(6);
  policy.configure({});
  agent.repath();
  h.frame();
  expect(node.y).toBe(0);
  expect(node.x).toBe(7);
});

it('changes area access for one group without leaking into other profiles', () => {
  const source = new GridSpace(3, 1);
  const conditions = new NavigationConditions();
  conditions.setArea(1, 'dock');
  conditions.requireArea('dock', 'permit');
  const policy = new NavigationPolicy({}, conditions);
  const view = new NavigationGrid(source, policy);
  const other = new NavigationGrid(source, new NavigationPolicy({}, conditions));
  const finder = new Pathfinder();
  expect(finder.findPath(view, 0, 2).status).toBe('unreachable');
  const version = view.revision;
  const rights = ['permit'];
  policy.configure({ capabilities: rights });
  rights.length = 0;
  expect(view.revision).not.toBe(version);
  expect(finder.findPath(view, 0, 2).cost).toBe(2);
  expect(finder.findPath(other, 0, 2).status).toBe('unreachable');
  conditions.requireArea('dock', null);
  expect(finder.findPath(other, 0, 2).cost).toBe(2);
});

it('multiplies action and area prices and excludes a forbidden destination in 3D', () => {
  const policy = new NavigationPolicy({
    domains: ['deck'],
    capabilities: ['grip'],
    maxClimb: 3,
    actionCosts: { lift: 4 },
    areaCosts: { landing: 1.5 },
  });
  policy.conditions.setArea(1, 'landing');
  const query = new NavigationQuery3D(stacked, policy);
  const actions = new Set(['lift', 'ladder']);
  const route = query.findPath(p(1), p(1, 3), { actions });
  expect(route.cost).toBe(3);
  expect(route.points.find(w => w.link)?.link?.id).toBe('B');
  policy.configure({ areaCosts: { landing: 0 } });
  expect(query.findPath(p(1), p(1, 3), { actions }).reason).toBe('area');
});

it('an action availability check can query the same mesh without replacing the outer route', () => {
  const policy = new NavigationPolicy({ domains: ['deck'], capabilities: ['grip'], maxClimb: 3 });
  const query = new NavigationQuery3D(stacked, policy);
  const actions = {
    has(kind: string): boolean {
      expect(query.findPath(p(1, 3), p(1, 3)).status).toBe('found');

      return kind === 'ladder';
    },
  };
  const route = query.findPath(p(1), p(1, 3), { actions });
  expect(route.status).toBe('found');
  expect(route.points.find(w => w.link)?.link?.id).toBe('B');
});
