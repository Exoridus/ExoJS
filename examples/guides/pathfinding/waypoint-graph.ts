import { Pathfinder, WaypointGraph } from '@codexo/exojs/navigation';

const controller = {
  walkTo: (x: number, y: number) => console.log('Walk to', x, y),
  jump: (impulse: number) => console.log('Jump with impulse', impulse),
};

// #region guide:waypoint-graph
interface Move {
  readonly impulse: number;
}

const graph = new WaypointGraph<Move>();

const ledge = graph.addNode(120, 400);
const gap = graph.addNode(240, 400);
const platform = graph.addNode(420, 260);

graph.connect(ledge, gap); // cost defaults to the straight-line distance
graph.addEdge(gap, platform, { kind: 'jump', cost: 90, data: { impulse: 520 } });
graph.addEdge(platform, gap, { kind: 'fall', cost: 30 });
// #endregion guide:waypoint-graph

// #region guide:waypoint-follow
const route = new Pathfinder().findPath(graph, ledge, platform);

let nextEdge = 0;

// Call at the starting ledge, then on each confirmed arrival.
const beginNextEdge = (): void => {
  const step = route.edges[nextEdge];
  const arrival = route.points[nextEdge + 1];

  if (route.revision !== graph.revision || !step || !arrival) {
    return;
  }

  nextEdge++;

  if (step.kind === 'jump' && step.data !== null) {
    controller.jump(step.data.impulse);
  } else {
    controller.walkTo(arrival.x, arrival.y);
  }
};

beginNextEdge();
// #endregion guide:waypoint-follow

// #region guide:dijkstra-mode
// No positions: the heuristic is zero and the same search is plain Dijkstra
// over an abstract graph.
const routing = new WaypointGraph();
const cache = routing.addNode();
const origin = routing.addNode();

routing.connect(origin, cache, { cost: 12 });
// #endregion guide:dijkstra-mode
