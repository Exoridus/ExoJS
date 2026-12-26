import type { Vector3Like } from '@codexo/exojs/spatial';

import { runSearch } from '../core/search';
import { SearchState } from '../core/SearchState';
import { type NavigationWaypoint3D, smooth } from './corridor';
import { closest, distance } from './geometry';
import type { NavigationMesh3D } from './NavigationMesh3D';

export interface NavigationPath3D {
  readonly status: 'found' | 'partial' | 'unreachable' | 'stale';
  readonly reason: 'budget' | 'disconnected' | 'projection' | 'revision' | null;
  readonly revision: number;
  readonly corridor: readonly number[];
  readonly points: readonly NavigationWaypoint3D[];
  readonly expandedNodes: number;
}

export interface NavigationQueryOptions3D {
  readonly maxExpandedNodes?: number;
  /** Maximum endpoint projection distance in meters. Defaults to 0.25. */
  readonly snap?: number;
  readonly revision?: number;
}

/** One reusable search workspace. Returned routes own their point and ID arrays. */
export class NavigationQuery3D {
  private readonly state = new SearchState();
  private readonly graph = {
    heuristic: (a: number, b: number) => distance(this.mesh.polygons[a]!.center, this.mesh.polygons[b]!.center),
    neighbors: (id: number, _size: number, nodes: Int32Array, costs: Float64Array) => {
      let n = 0;

      for (const arc of this.mesh.portals[id]!) {
        if (!this.mesh.isBlocked(arc.to)) {
          nodes[n] = arc.to;
          costs[n++] = arc.cost;
        }
      }

      return n;
    },
  };

  public constructor(public readonly mesh: NavigationMesh3D) {
    this.state.reserve(mesh.polygons.length, mesh.maxDegree);
  }

  /** A* over portals followed by string pulling. Partial results end on the best settled polygon. */
  public findPath(from: Vector3Like, to: Vector3Like, options: NavigationQueryOptions3D = {}): NavigationPath3D {
    const revision = this.mesh.revision;
    const empty = { revision, corridor: [], points: [], expandedNodes: 0 };

    if (options.revision !== undefined && revision !== options.revision) {
      return { ...empty, status: 'stale', reason: 'revision' };
    }

    const budget = options.maxExpandedNodes ?? 2048;

    if (!Number.isSafeInteger(budget) || budget < 1) {
      throw new RangeError('Expected a positive node budget');
    }

    const start = this.mesh.project(from, options.snap ?? 0.25),
      goal = this.mesh.project(to, options.snap ?? 0.25);

    if (!start || !goal) {
      return { ...empty, status: 'unreachable', reason: 'projection' };
    }

    const { status, endNode, expandedNodes } = runSearch(this.state, this.graph, start.polygon, goal.polygon, 1, budget, null);

    if (status === 'unreachable') {
      return { ...empty, expandedNodes, status, reason: 'disconnected' };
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
      corridor,
      expandedNodes,
      points: smooth(this.mesh, corridor, start.position, end),
      status: found ? 'found' : 'partial',
      reason: found ? null : 'budget',
    };
  }
}
