import type { NavigationDenial } from '#navigation/NavigationPolicy';
import type { NavigationSpace, PathStatus, PrunedExpansion } from '#navigation/types';

import type { SearchState } from './SearchState';

/** What a completed search leaves behind for path reconstruction. @internal */
export interface SearchOutcome {
  status: PathStatus;
  /** Goal node when the goal was reached, otherwise the best node seen. */
  endNode: number;
  cost: number;
  expandedNodes: number;
}

// A reopened ancestor can have a cheaper parent before that improvement has
// propagated to the best partial endpoint's g-score.
const partialCost = (state: SearchState, end: number, start: number, reopened: boolean, edges: Float64Array | null): number => {
  if (!reopened || edges === null) {
    return state.gScore[end]!;
  }

  let cost = 0;

  for (let id = end; id !== start; id = state.parent[id]!) {
    cost += edges[id]!;
  }

  return cost;
};

/**
 * A* over a {@link NavigationSpace}, with an optional pruned expansion.
 *
 * Successors come either from `space.neighbors` or, when `expansion` is given,
 * from a parent-dependent pruned generator. Both feed the same relaxation, so
 * jump-point search is not a second solver: it is the same A* over a smaller
 * successor set.
 *
 * `endNode` is the goal on success and otherwise the reachable node with the
 * lowest heuristic, which is what makes both a budget-exceeded result and a
 * snapped result a real path rather than an empty one.
 *
 * @internal
 */
export const runSearch = (
  state: SearchState,
  space: Pick<NavigationSpace, 'neighbors' | 'heuristic'> & { readonly _consistentHeuristic?: boolean },
  start: number,
  goal: number,
  agentSize: number,
  maxExpandedNodes: number,
  expansion: PrunedExpansion | null,
  arcs?: { candidates: Int32Array; selected: Int32Array },
  uniformPriority = false,
  denials?: Set<NavigationDenial>,
): SearchOutcome => {
  const { gScore, parent, closed, neighborNodes, neighborCosts, heap } = state;

  state.begin();
  state.touch(start);
  gScore[start] = 0;

  // Grid metrics are consistent by construction. Keep their settled-node
  // ordering stable even when different sums of diagonal steps round differently.
  const reopen = !uniformPriority && space._consistentHeuristic !== true;
  const edgeCosts = reopen && maxExpandedNodes > 0 ? state.parentCosts() : null;
  let reopened = false;
  let bestNode = start;
  let bestHeuristic = space.heuristic(start, goal);
  let expandedNodes = 0;

  heap.push(start, uniformPriority ? 0 : bestHeuristic);

  while (heap.size > 0) {
    const node = heap.pop();

    if (closed[node] === 1) {
      continue;
    }

    closed[node] = 1;
    expandedNodes++;

    if (node === goal) {
      return { status: 'found', endNode: goal, cost: gScore[goal]!, expandedNodes };
    }

    const heuristic = space.heuristic(node, goal);

    if (heuristic < bestHeuristic) {
      bestHeuristic = heuristic;
      bestNode = node;
    }

    if (maxExpandedNodes > 0 && expandedNodes >= maxExpandedNodes) {
      const cost = partialCost(state, bestNode, start, reopened, edgeCosts);

      return { status: 'budget-exceeded', endNode: bestNode, cost, expandedNodes };
    }

    const count =
      expansion === null
        ? space.neighbors(node, agentSize, neighborNodes, neighborCosts, denials)
        : expansion.successors(node, parent[node]!, goal, neighborNodes, neighborCosts);
    const nodeCost = gScore[node]!;

    for (let i = 0; i < count; i++) {
      const next = neighborNodes[i]!;

      state.touch(next);

      const tentative = nodeCost + neighborCosts[i]!;

      if (tentative >= gScore[next]!) {
        continue;
      }

      if (closed[next] === 1) {
        if (!reopen) {
          continue;
        }

        closed[next] = 0;
        reopened = true;
      }

      if (edgeCosts !== null) {
        edgeCosts[next] = neighborCosts[i]!;
      }

      gScore[next] = tentative;
      parent[next] = node;

      if (arcs) {
        arcs.selected[next] = arcs.candidates[i]!;
      }

      heap.push(next, uniformPriority ? tentative : tentative + space.heuristic(next, goal));
    }
  }

  return { status: 'unreachable', endNode: bestNode, cost: gScore[bestNode]!, expandedNodes };
};

/**
 * Dijkstra flood from `origin`, appending every settled node and its cost to
 * the output arrays in settle order.
 *
 * @internal
 */
export const runFlood = (
  state: SearchState,
  space: NavigationSpace,
  origin: number,
  agentSize: number,
  maxCost: number,
  maxExpandedNodes: number,
  outNodes: number[],
  outCosts: number[],
): number => {
  const { gScore, closed, neighborNodes, neighborCosts, heap } = state;

  state.begin();
  state.touch(origin);
  gScore[origin] = 0;
  heap.push(origin, 0);

  let expandedNodes = 0;

  while (heap.size > 0) {
    const node = heap.pop();

    if (closed[node] === 1) {
      continue;
    }

    const cost = gScore[node]!;

    if (cost > maxCost) {
      break;
    }

    closed[node] = 1;
    expandedNodes++;
    outNodes.push(node);
    outCosts.push(cost);

    if (maxExpandedNodes > 0 && expandedNodes >= maxExpandedNodes) {
      break;
    }

    const count = space.neighbors(node, agentSize, neighborNodes, neighborCosts);

    for (let i = 0; i < count; i++) {
      const next = neighborNodes[i]!;

      state.touch(next);

      if (closed[next] === 1) {
        continue;
      }

      const tentative = cost + neighborCosts[i]!;

      if (tentative >= gScore[next]! || tentative > maxCost) {
        continue;
      }

      gScore[next] = tentative;
      heap.push(next, tentative);
    }
  }

  return expandedNodes;
};
