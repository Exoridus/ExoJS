import {
  GridSpace,
  NavigationActions,
  NavigationConditions,
  type NavigationExecution,
  NavigationGrid,
  NavigationPolicy,
  type PathEdge,
  Pathfinder,
  WaypointGraph,
} from '@codexo/exojs/navigation/2d';
import {
  NavigationAgent3D,
  type NavigationLink3D,
  type NavigationMesh3D,
  type NavigationMotion3D,
  NavigationQuery3D,
} from '@codexo/exojs/navigation/3d';

// #region guide:profile-grid
const map = GridSpace.from(9, 7, (x, y) => (x === 4 && y >= 2 && y !== 4 ? 0 : 1), { diagonals: 'never' });
const world = new NavigationConditions();
world.setArea(map.nodeAt(4, 4), 'gate');
const rules = new NavigationPolicy({ areaCosts: { gate: 1 } }, world);
const grid = new NavigationGrid(map, rules, 1);
const planner = new Pathfinder();
const route = () => planner.findPath(grid, grid.nodeAt(1, 4), grid.nodeAt(7, 4));
const direct = route();
rules.configure({ areaCosts: { gate: 0 } });
const detour = route();

if (direct.cost !== 6 || detour.cost !== 12 || direct.revision === grid.revision) {
  throw new Error('Expected the northern detour');
}
// #endregion guide:profile-grid

// #region guide:profile-graph
const makeCrossing = (sail: (edge: PathEdge) => NavigationExecution) => {
  const graph = new WaypointGraph();
  const a = graph.addNode(0, 0);
  const b = graph.addNode(10, 0);
  const via = graph.addNode(5, 6);
  graph.connect(a, via);
  graph.connect(via, b);
  graph.connect(a, b, { cost: 3, traversal: { id: 'pier', action: 'sail', requires: ['ticket'] } });

  const policy = new NavigationPolicy({ capabilities: ['ticket'] });
  const actions = new NavigationActions<PathEdge>({ sail });
  const space = graph.withPolicy(policy, actions);
  // Give this space to NavigationAgentComponent, or query it manually.
  const path = new Pathfinder().findPath(space, a, b);
  policy.conditions.setAvailable('pier', false);

  return { space, policy, path };
};
// #endregion guide:profile-graph

// #region guide:profile-mesh
const makeRider = (
  mesh: NavigationMesh3D,
  motor: NavigationMotion3D,
  conditions: NavigationConditions,
  ride: (link: NavigationLink3D) => NavigationExecution,
) => {
  const policy = new NavigationPolicy({ capabilities: ['ticket'], domains: ['deck'] }, conditions);
  const query = new NavigationQuery3D(mesh, policy);
  const actions = new NavigationActions<NavigationLink3D>({ lift: ride }, 15);
  const agent = new NavigationAgent3D(query, motor, { speed: 2, actions });
  agent.setDestination({ x: 2, y: 3, z: 2 });

  return agent;
};
// #endregion guide:profile-mesh

export { makeCrossing, makeRider };
