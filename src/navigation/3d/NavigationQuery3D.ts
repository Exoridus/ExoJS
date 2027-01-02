import type { Vector3Like } from '#math/Vector3';
import { runSearch } from '#navigation/core/search';
import { SearchState } from '#navigation/core/SearchState';
import { type NavigationDenial, NavigationPolicy, positive } from '#navigation/NavigationPolicy';

import { type NavigationWaypoint3D, smooth } from './corridor';
import { closest, distance } from './geometry';
import type { NavigationMesh3D } from './NavigationMesh3D';

/** Reports the route status and cost alongside the polygon corridor, waypoints and reasons for rejected transitions. */
export interface NavigationPath3D {
  readonly status: 'found' | 'partial' | 'unreachable' | 'stale';
  readonly invalidEndpoint?: 'start' | 'goal';
  readonly reason: 'budget' | 'disconnected' | 'projection' | 'revision' | 'wrong-floor' | 'area' | null;
  /** Observed filters, not proof of a unique cause of disconnection. */
  readonly denials: readonly NavigationDenial[];
  readonly revision: number;
  readonly corridor: readonly number[];
  readonly points: readonly NavigationWaypoint3D[];
  readonly expandedNodes: number;
  readonly cost: number;
}

/** Bounds the search by expanded nodes and controls endpoint snapping, allowed actions and the expected surface revision. */
export interface NavigationQueryOptions3D {
  readonly maxExpandedNodes?: number;
  /** Maximum endpoint projection distance in meters. Defaults to 0.25. */
  readonly snap?: number;
  readonly revision?: number;
  /** Reject a projection onto another polygon when picking a specific deck. */
  readonly goalPolygon?: number;
  /** Handler availability only. An unbound, unprofiled query can inspect legacy links. */
  readonly actions?: { has(kind: string): boolean };
}

const queryBudget = (options: NavigationQueryOptions3D): number => {
  const budget = options.maxExpandedNodes ?? 2048;

  if (!Number.isSafeInteger(budget) || budget < 1) {
    throw new RangeError('Expected a positive node budget');
  }

  return budget;
};

const defaults = new NavigationPolicy();

/** One reusable search workspace. Returned routes own their point and ID arrays. */
export class NavigationQuery3D {
  private searching = false;
  private readonly state = new SearchState();
  private readonly arcs: { candidates: Int32Array; selected: Int32Array };
  private readonly denials = new Set<NavigationDenial>();
  private actions: NavigationQueryOptions3D['actions'];
  private readonly graph = {
    _consistentHeuristic: true,
    heuristic: (a: number, b: number) => distance(this.mesh.polygons[a]!.center, this.mesh.polygons[b]!.center),
    neighbors: (id: number, _size: number, nodes: Int32Array, costs: Float64Array) => {
      let n = 0;
      const row = this.mesh.portals[id]!;

      for (let i = 0; i < row.length; i++) {
        const arc = row[i]!;

        if (this.mesh.isBlocked(arc.to)) {
          continue;
        }

        const weight = this.policy?.weight(arc.to) ?? 1;

        if (!weight) {
          this.denials.add('area');
          continue;
        }

        let cost = arc.cost;
        const link = arc.link;

        if (link) {
          const handled = this.actions?.has(link.kind) ?? this.policy === undefined;
          const decision = (this.policy ?? defaults).evaluate(link.id, link, link.kind, handled, cost);

          if (typeof decision !== 'number') {
            this.denials.add(decision);
            continue;
          }

          cost = decision;
        }

        nodes[n] = arc.to;
        this.arcs.candidates[n] = i;
        costs[n++] = this.policy ? positive(cost * weight) : cost;
      }

      return n;
    },
  };

  public constructor(
    public readonly mesh: NavigationMesh3D,
    public readonly policy?: NavigationPolicy,
  ) {
    this.state.reserve(mesh.polygons.length, mesh.maxDegree);
    this.arcs = { candidates: new Int32Array(mesh.maxDegree), selected: new Int32Array(mesh.polygons.length) };
  }

  /** Compare revisions within one query binding and fixed handler set. */
  public get revision(): number {
    return this.mesh.revision + (this.policy?.revision ?? 0);
  }

  /** A* over portals followed by string pulling. Partial results end on the best settled polygon. */
  public findPath(from: Vector3Like, to: Vector3Like, options: NavigationQueryOptions3D = {}): NavigationPath3D {
    if (this.searching) {
      return new NavigationQuery3D(this.mesh, this.policy).findPath(from, to, options);
    }

    this.searching = true;

    try {
      return this.route(from, to, options);
    } finally {
      this.searching = false;
    }
  }

  private route(from: Vector3Like, to: Vector3Like, options: NavigationQueryOptions3D): NavigationPath3D {
    const revision = this.revision;
    const empty = { revision, corridor: [], points: [], expandedNodes: 0, denials: [], cost: 0 };

    if (options.revision !== undefined && revision !== options.revision) {
      return { ...empty, status: 'stale', reason: 'revision' };
    }

    const budget = queryBudget(options);
    const start = this.mesh.project(from, options.snap ?? 0.25),
      goal = this.mesh.project(to, options.snap ?? 0.25);

    if (!start || !goal) {
      return { ...empty, status: 'unreachable', reason: 'projection', invalidEndpoint: !start ? 'start' : 'goal' };
    }

    if (options.goalPolygon !== undefined && goal.polygon !== options.goalPolygon) {
      return { ...empty, status: 'unreachable', reason: 'wrong-floor' };
    }

    if (this.policy && (!this.policy.weight(start.polygon) || !this.policy.weight(goal.polygon))) {
      return { ...empty, status: 'unreachable', reason: 'area', denials: ['area'] };
    }

    const { status, endNode, expandedNodes, cost } = this.search(start.polygon, goal.polygon, budget, options);
    const denials = [...this.denials];

    if (status === 'unreachable') {
      return { ...empty, expandedNodes, denials, status: 'unreachable', reason: 'disconnected' };
    }

    const corridor: number[] = [];

    for (let id = endNode; id !== -1; id = this.state.parent[id]!) {
      corridor.push(id);
    }

    corridor.reverse();
    const found = status === 'found';
    const end = found ? goal.position : closest(this.mesh.polygons[endNode]!, goal.position);

    return {
      revision,
      cost,
      denials,
      corridor,
      expandedNodes,
      points: smooth(this.mesh, corridor, this.arcs.selected, start.position, end),
      status: found ? 'found' : 'partial',
      reason: found ? null : 'budget',
    };
  }

  private search(start: number, goal: number, budget: number, options: NavigationQueryOptions3D): ReturnType<typeof runSearch> {
    this.denials.clear();
    this.actions = options.actions;

    // Keep geometric proximity for partial paths even when discounts force Dijkstra ordering.
    try {
      return runSearch(
        this.state,
        this.graph,
        start,
        goal,
        1,
        budget,
        null,
        this.arcs,
        this.policy !== undefined || this.mesh.hasCustomCosts,
      );
    } finally {
      this.actions = undefined;
    }
  }
}
