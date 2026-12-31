import type { FindPathOptions, NavigationSpace, PathResult } from '#navigation/types';

/** Edge data supplied by a particular navigation space. */
export type RoutePayload<S> = S extends NavigationSpace<infer P> ? P : never;

/**
 * A synchronous route provider for one kind of space. Results must retain their
 * nodes, points and edge data across later calls. Report the searched revision,
 * actual expanded node count, costs and partial paths just as Pathfinder does.
 */
export interface RouteQuery<S extends NavigationSpace> {
  readonly findPathBetween: (
    space: S,
    x: number,
    y: number,
    goalX: number,
    goalY: number,
    options?: FindPathOptions,
  ) => PathResult<RoutePayload<S>>;
}

/** Route previews and planning restricted to an agent's own space. */
export interface BoundRoutes<Payload> {
  readonly findPathBetween: (
    x: number,
    y: number,
    goalX: number,
    goalY: number,
    options?: FindPathOptions,
  ) => PathResult<Payload>;
}
