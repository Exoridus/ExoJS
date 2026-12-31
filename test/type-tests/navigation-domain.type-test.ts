import {
  type BoundRoutes,
  GridSpace,
  NavigationAgentComponent,
  NavigationDomain,
  type NavigationMovement,
  NavigationScheduler,
  Pathfinder,
  type PathResult,
  type RouteQuery,
  WaypointGraph,
} from '@codexo/exojs/navigation';

declare const movement: NavigationMovement;
const grid = new GridSpace(8, 1);
const planner = new Pathfinder();
const query: RouteQuery<GridSpace> = {
  findPathBetween: (space, x, y, gx, gy, settings) => {
    space.costAt(0, 0);

    return planner.findPathBetween(space, x, y, gx, gy, settings);
  },
};

const scheduler = new NavigationScheduler({ maxQueriesPerStep: 2 });
const ground = new NavigationDomain(grid, { query, scheduler });
const stock = new NavigationAgentComponent({ space: grid, movement });
const actor = ground.createAgent(movement, { query: planner });
const graph = new WaypointGraph<{ jump: number }>();
const platforms = new NavigationDomain(graph, { scheduler, query: planner });
const jumper = platforms.createAgent(movement);
const routes: BoundRoutes<{ jump: number }> = jumper.routes;
const path: PathResult<{ jump: number }> = routes.findPathBetween(0, 0, 4, 0);
const agents: NavigationAgentComponent[] = [stock, actor, jumper];
void agents;
void path;

// @ts-expect-error a grid query cannot handle a waypoint graph
new NavigationDomain(graph, { query });
// @ts-expect-error an override must accept the domain's space
platforms.createAgent(movement, { query });
// @ts-expect-error a bound preview takes coordinates, never a foreign space
actor.routes.findPathBetween(graph, 0, 0, 4, 0);
// @ts-expect-error the bound provider has no flood operation
actor.routes.floodFrom(1);
// @ts-expect-error the query belongs on the domain
new NavigationAgentComponent({ space: grid, movement, pathfinder: planner });
// @ts-expect-error agents expose bound routes
void actor.pathfinder;
