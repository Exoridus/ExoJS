import { Vector } from '#math/Vector';
import { runFlood, runSearch } from '#navigation/core/search';
import { SearchState } from '#navigation/core/SearchState';
import type { NavigationDenial } from '#navigation/NavigationPolicy';
import type { FindPathOptions, FloodOptions, FloodRegion, NavigationSpace, PathEdge, PathResult, PrunedExpansion } from '#navigation/types';

const validEndpoint = (space: NavigationSpace, node: number, size: number): boolean =>
  Number.isInteger(node) && node >= 0 && node < space.nodeCapacity && (space.validNode?.(node, size) ?? true);

const EMPTY_NODES: readonly number[] = Object.freeze([]);
const EMPTY_POINTS: readonly Vector[] = Object.freeze([]);
const EMPTY_EDGES: ReadonlyArray<PathEdge<never>> = Object.freeze([]);

/**
 * Runs path queries against any {@link NavigationSpace}.
 *
 * One pathfinder owns the search buffers and reuses them across every query,
 * including queries against different spaces of different sizes, so a search
 * itself allocates nothing once the buffers have reached their size. The result
 * objects are freshly allocated by design: callers hold on to a path, and
 * pooling something a caller retains trades a little garbage for use-after-reuse
 * bugs.
 *
 * A pathfinder holds no world state and no lifecycle - construct one per system
 * that needs paths, or share one, as long as queries do not interleave with a
 * mutation of the space being searched.
 */
export class Pathfinder {
  private readonly state = new SearchState();
  private readonly denials = new Set<NavigationDenial>();
  private readonly reversed: number[] = [];
  private searching = false;

  /**
   * Finds a cost-optimal path between two node ids.
   *
   * `unreachable` yields an empty path unless {@link FindPathOptions.snapToNearest}
   * is set; `budget-exceeded` always carries the best partial path found, which
   * is a real, traversable prefix and not a guess at the rest.
   */
  public findPath<Payload>(
    space: NavigationSpace<Payload>,
    start: number,
    goal: number,
    options: FindPathOptions = {},
  ): PathResult<Payload> {
    // A space callback may synchronously issue another query on this finder.
    if (this.searching) {
      return new Pathfinder().findPath(space, start, goal, options);
    }

    this.searching = true;

    try {
      return this.search(space, start, goal, options);
    } finally {
      this.searching = false;
    }
  }

  private search<Payload>(space: NavigationSpace<Payload>, start: number, goal: number, options: FindPathOptions): PathResult<Payload> {
    const agentSize = options.agentSize ?? 1;
    const budget = options.maxExpandedNodes ?? 0;
    const snapToNearest = options.snapToNearest === true;

    this.state.reserve(space.nodeCapacity, space.maxDegree);

    this.denials.clear();

    const invalid = this.checkEndpoints(space, start, goal, agentSize);

    if (invalid) {
      return invalid;
    }

    let expansion = options.pruning === false ? null : (space.pruning?.(agentSize) ?? null);
    let outcome = runSearch(
      this.state,
      space,
      start,
      goal,
      agentSize,
      budget,
      expansion,
      undefined,
      space.discounts === true,
      this.denials,
    );
    let expandedNodes = outcome.expandedNodes;

    // A pruned expansion only ever settles jump points, so the closest node it
    // can name is a jump point and not the nearest reachable one. Re-running
    // unpruned costs a second search, but only on the path where the first one
    // already failed to reach the goal.
    if (outcome.status === 'unreachable' && snapToNearest && expansion !== null) {
      expansion = null;
      outcome = runSearch(this.state, space, start, goal, agentSize, budget, null, undefined, space.discounts === true, this.denials);
      expandedNodes += outcome.expandedNodes;
    }

    const snapped = outcome.status === 'unreachable' && snapToNearest;

    if (outcome.status === 'unreachable' && !snapped) {
      return {
        status: 'unreachable',
        ...(space.validNode && { reason: 'disconnected' as const, denials: [...this.denials] }),
        nodes: EMPTY_NODES,
        points: EMPTY_POINTS,
        edges: EMPTY_EDGES,
        cost: 0,
        revision: space.revision,
        expandedNodes,
      };
    }

    const nodes: number[] = [];

    this.reconstruct(outcome.endNode, expansion, nodes);

    let path = nodes;
    let smoothed = false;

    if (options.smooth === true && space.smoothPath !== undefined) {
      path = space.smoothPath(nodes, agentSize);
      smoothed = true;
    }

    return {
      status: snapped ? 'found' : outcome.status,
      ...this.diagnostics(space, snapped, outcome.status === 'budget-exceeded'),
      nodes: path,
      points: this.toPoints(space, path),
      // A smoothed path no longer steps along space edges, so there is nothing
      // truthful to report for it.
      edges: smoothed ? EMPTY_EDGES : this.toEdges(space, path),
      cost: outcome.cost,
      revision: space.revision,
      expandedNodes,
    };
  }

  /**
   * {@link findPath} between two points instead of node ids. A point outside the
   * space makes the query `unreachable` unless
   * {@link FindPathOptions.snapToNearest} is set and the space can resolve a
   * nearest node.
   */
  public findPathBetween<Payload>(
    space: NavigationSpace<Payload>,
    startX: number,
    startY: number,
    goalX: number,
    goalY: number,
    options: FindPathOptions = {},
  ): PathResult<Payload> {
    const snap = options.snapToNearest === true;
    const start = this.resolve(space, startX, startY, snap);
    const goal = this.resolve(space, goalX, goalY, snap);

    if (start < 0 || goal < 0) {
      const reason = start < 0 ? 'invalid-start' : 'invalid-goal';

      return this.invalid(space.revision, space.validNode ? reason : undefined);
    }

    const result = this.findPath(space, start, goal, options);

    if (snap && space.validNode && result.status === 'found' && space.pointToNode(goalX, goalY) < 0) {
      return { ...result, reason: 'substitute' };
    }

    return result;
  }

  /**
   * Every node reachable from `origin` within {@link FloodOptions.maxCost}, with
   * its cost - the "tiles I can still move to this turn" query, and the input a
   * flow field for many agents heading to one goal is built from.
   */
  public floodFrom(space: NavigationSpace, origin: number, options: FloodOptions = {}): FloodRegion {
    if (this.searching) {
      return new Pathfinder().floodFrom(space, origin, options);
    }

    this.searching = true;

    try {
      return this.flood(space, origin, options);
    } finally {
      this.searching = false;
    }
  }

  private flood(space: NavigationSpace, origin: number, options: FloodOptions): FloodRegion {
    const nodes: number[] = [];
    const costs: number[] = [];

    this.state.reserve(space.nodeCapacity, space.maxDegree);

    if (!validEndpoint(space, origin, options.agentSize ?? 1)) {
      return { nodes, costs, revision: space.revision, expandedNodes: 0 };
    }

    const expandedNodes = runFlood(
      this.state,
      space,
      origin,
      options.agentSize ?? 1,
      options.maxCost ?? Infinity,
      options.maxExpandedNodes ?? 0,
      nodes,
      costs,
    );

    return { nodes, costs, revision: space.revision, expandedNodes };
  }

  private diagnostics(space: NavigationSpace, snapped: boolean, partial: boolean): Pick<PathResult, 'denials' | 'reason'> | undefined {
    if (!space.validNode) {
      return undefined;
    }

    const denials = [...this.denials];

    if (snapped) {
      return { denials, reason: 'substitute' };
    }

    return partial ? { denials, reason: 'budget' } : { denials };
  }

  private checkEndpoints(space: NavigationSpace, start: number, goal: number, size: number): PathResult<never> | null {
    if (!validEndpoint(space, start, size)) {
      return this.invalid(space.revision, 'invalid-start');
    }

    if (!validEndpoint(space, goal, size)) {
      return this.invalid(space.revision, 'invalid-goal');
    }

    return null;
  }

  private invalid(revision: number, reason?: 'invalid-start' | 'invalid-goal'): PathResult<never> {
    return {
      status: 'unreachable',
      ...(reason && { reason }),
      nodes: EMPTY_NODES,
      points: EMPTY_POINTS,
      edges: EMPTY_EDGES,
      cost: 0,
      revision,
      expandedNodes: 0,
    };
  }

  private resolve(space: NavigationSpace, x: number, y: number, snap: boolean): number {
    const node = space.pointToNode(x, y);

    if (node >= 0 || !snap || space.nearestNode === undefined) {
      return node;
    }

    return space.nearestNode(x, y);
  }

  /**
   * Walks the parent chain back from `end` and writes it forwards into `out`.
   * With a pruned expansion the chain holds jump points only, so each hop is
   * handed back to the expansion to fill in the run it skipped.
   */
  private reconstruct(end: number, expansion: PrunedExpansion | null, out: number[]): void {
    const { reversed } = this;
    const { parent } = this.state;

    reversed.length = 0;

    for (let node = end; node >= 0; node = parent[node]!) {
      reversed.push(node);
    }

    out.push(reversed[reversed.length - 1]!);

    for (let index = reversed.length - 2; index >= 0; index--) {
      if (expansion === null) {
        out.push(reversed[index]!);
      } else {
        expansion.expand(reversed[index + 1]!, reversed[index]!, out);
      }
    }
  }

  private toPoints(space: NavigationSpace, nodes: readonly number[]): Vector[] {
    const points: Vector[] = [];

    for (let index = 0; index < nodes.length; index++) {
      const point = new Vector();

      space.nodeToPoint(nodes[index]!, point);
      points.push(point);
    }

    return points;
  }

  private toEdges<Payload>(space: NavigationSpace<Payload>, nodes: readonly number[]): ReadonlyArray<PathEdge<Payload>> {
    if (space.describeEdge === undefined) {
      return EMPTY_EDGES;
    }

    const edges: Array<PathEdge<Payload>> = [];

    for (let index = 1; index < nodes.length; index++) {
      const edge = space.describeEdge(nodes[index - 1]!, nodes[index]!);

      if (edge !== null) {
        edges.push(edge);
      }
    }

    return edges;
  }
}
