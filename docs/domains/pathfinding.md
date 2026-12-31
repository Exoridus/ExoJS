# Navigation and pathfinding

Use `@codexo/exojs/navigation` for weighted grids, waypoint graphs and agents. The pathfinder chooses a route. Your movement code handles collisions, animation and special traversal. See [grid pathfinding](https://exoridus.github.io/ExoJS/guide/pathfinding/grid-pathfinding/) for a complete scene.

## Install

Both navigation models ship in [Core](../README.md#packages).

```sh
npm install --save-exact @codexo/exojs
```

This is a directly used library. It has no application extension descriptor or global registration step.

## Navigate in 3D

Import from `@codexo/exojs/navigation`. Use `bakeNavigation3D`, `NavigationMesh3D`, `NavigationQuery3D` and `NavigationAgent3D` for Y-up walking surfaces. The [3D guide](../../site/src/content/guide/pathfinding/navigation-agents.mdx#navigate-stacked-3d-surfaces) covers baking, projection, revision handling, traversal ownership and the capsule controller adapter. [Harbor Mail](../../examples/spatial/harbor-mail.ts) is a runnable multi-level example.

## Find a route on a grid

```ts
import { GridSpace, Pathfinder } from '@codexo/exojs/navigation';

const grid = GridSpace.from(12, 8, (x, y) => (x === 5 && y !== 4 ? 0 : 1), {
  cellSize: 32,
});
const pathfinder = new Pathfinder();
const route = pathfinder.findPathBetween(grid, 16, 16, 336, 208);

if (route.status === 'found') {
  console.log(route.points);
}
```

Zero-cost cells are blocked; positive costs describe traversal weight. `findPathBetween` takes the navigation space followed by the start and goal world coordinates, whereas node-oriented queries use navigation-node identifiers. Handle an unreachable or budget-limited result explicitly instead of moving along an assumed route.

## Navigate an agent

`NavigationAgentComponent` plans a route through any navigation space, progresses along it and replans when the route goes stale. It never moves its node itself: a `NavigationMovement` - anything with `maxSpeed`, `move` and `stop` - performs the motion, such as `KinematicMovementComponent` from `@codexo/exojs/physics/2d` or a few lines that write a node position.

```ts
import { Container } from '@codexo/exojs/rendering';
import { type PointLike } from '@codexo/exojs/math';
import { type Seconds } from '@codexo/exojs';
import { GridSpace, NavigationAgentComponent, type NavigationMovement } from '@codexo/exojs/navigation';

class NodeMovement implements NavigationMovement {
  public constructor(
    private readonly node: Container,
    public readonly maxSpeed: number,
  ) {}

  public move(direction: Readonly<PointLike>, distance: number, step: Seconds): void {
    const travel = Math.min(this.maxSpeed * step, distance);

    this.node.x += direction.x * travel;
    this.node.y += direction.y * travel;
  }

  public stop(): void {}
}

const grid = GridSpace.from(12, 8, (x, y) => (x === 5 && y !== 4 ? 0 : 1), { cellSize: 32 });
const actor = new Container();
const agent = actor.addComponent(new NavigationAgentComponent({ space: grid, movement: new NodeMovement(actor, 120) }));

agent.moveTo({ x: 336, y: 208 });
agent.onStatusChange.add(status => console.log(status));
```

`follow(target)` tracks a moving target instead. The agent searches on a new command and otherwise only when the route went stale, at most once per `repathInterval`; positions, targets and directions are all in the navigation space's coordinates.

## Share a route query

A `NavigationDomain` binds a synchronous query to a specific space. Give a group of agents one planner, then override it for an individual agent when its search strategy differs. Keep a direct reference to the planner for operations such as `floodFrom`.

```ts
import { GridSpace, NavigationDomain, type NavigationMovement, Pathfinder, type RouteQuery } from '@codexo/exojs/navigation';

declare const movement: NavigationMovement;
const grid = new GridSpace(8, 1, { cellSize: 16 });
const finder = new Pathfinder();
const patrol: RouteQuery<GridSpace> = {
  findPathBetween(space, x, y, gx, gy, options) {
    return finder.findPathBetween(space, x, y, gx, gy, options);
  },
};

const town = new NavigationDomain(grid, { query: patrol, search: { maxExpandedNodes: 64 } });
const guard = town.createAgent(movement);
const preview = guard.routes.findPathBetween(8, 8, 104, 8);
console.log(preview.status);
```

A preview reads the bound space and leaves the agent's route unchanged. Pass preview search options as the fifth argument. Agent searches merge per-agent options over domain defaults. Providers must return stable results with the correct revision, edge data, costs, partial status and expanded-node count. Detach agents before disposing resources owned by your query.

## Share a scene-wide query allowance

Register a `NavigationScheduler` in the scene so its agents share one query allowance:

```ts
import { Container } from '@codexo/exojs/rendering';
import { type Scene, SystemOrder } from '@codexo/exojs';
import { GridSpace, NavigationAgentComponent, NavigationScheduler, type NavigationSchedulerOptions } from '@codexo/exojs/navigation';

declare const scene: Scene;

const planningOptions: NavigationSchedulerOptions = { maxQueriesPerStep: 14 };
const planning = scene.systems.add(new NavigationScheduler(planningOptions), { order: SystemOrder.Physics - 1 });
const grid = GridSpace.from(12, 8, (x, y) => (x === 5 && y !== 4 ? 0 : 1), { cellSize: 32 });
const crowdActor = new Container();
scene.addChild(crowdActor);
const crowdAgent = crowdActor.addComponent(
  new NavigationAgentComponent({
    space: grid,
    movement: {
      maxSpeed: 120,
      move(direction, distance, step) {
        const travel = Math.min(this.maxSpeed * step, distance);
        crowdActor.x += direction.x * travel;
        crowdActor.y += direction.y * travel;
      },
      stop() {},
    },
    search: { maxExpandedNodes: 1400 },
  }),
);

crowdAgent.moveTo({ x: 336, y: 208 });
```

Manual requests and every automatic replan use the same FIFO queue. A newer goal keeps the agent's queue position. Agents queue in their component fixed phase; the scheduler computes at most `maxQueriesPerStep` routes in its system fixed phase; the next component phase consumes results. `agent.planning` reports queued or unconsumed work. Current valid routes may continue while waiting, but an observed revision change stops the old route until a current result arrives.

Agents discover the scene scheduler automatically. Pass a scheduler instance to select it explicitly when several are registered, or `scheduler: null` to keep an agent synchronous. An agent that has never discovered a scheduler also plans synchronously.

Disable, removal, stop and teardown cancel pending work. If the selected scheduler becomes unavailable, its agents stop and wait for it to return. Automatically configured agents can also resume through a replacement in the same scene. Retention cancels work and restore requests fresh routes. Pause preserves the queue.

`planning.stats` exposes a readonly `NavigationSchedulerStats` live view of queue depth, cumulative completions and cancellations, and the most recent step's query and expansion counts. Copy its fields to retain a snapshot. The allowance bounds whole path-query calls, not elapsed time. `search.maxExpandedNodes` applies per search pass; `snapToNearest` can require a second pass, and expansion counters include both. JPS scanning, nearest-node lookup, reconstruction and smoothing are additional work. There is no hard aggregate expansion or millisecond bound. See the [navigation guide](https://exoridus.github.io/ExoJS/guide/pathfinding/navigation-agents/) for lifecycle, latency and complete native physics setup.

## Navigate a tile layer

`TileNavigationSpace` turns a tile layer into a navigation space with a cost callback and keeps itself in step with tile edits and chunk streaming, resampling only the chunks that changed. It reads the layer through a structural contract, so the package has no dependency on `@codexo/exojs/tilemap`.

```ts
import { TileNavigationSpace } from '@codexo/exojs/navigation';
import type { TileLayer } from '@codexo/exojs/tilemap';

declare const ground: TileLayer;

const navigation = new TileNavigationSpace(ground, {
  cost: tile => {
    if (tile === null) return 0;

    const definition = tile.tileset.getTileDefinition(tile.localTileId);

    return definition?.collision ? 0 : 1;
  },
});
```

Routes are in the layer's logical space, the same space tilemap physics colliders use. Orthogonal maps need square tiles; unsupported orientations are rejected.

## Profiles and actions

Share a `NavigationPolicy` across actors with the same permissions and prices. Use `NavigationGrid`, `WaypointGraph.withPolicy` or `NavigationQuery3D(mesh, policy)` to bind it to native geometry. Register each supported action in `NavigationActions`. Agents check handlers before choosing an action and hand off motion at its entry. See the [guide](../../site/src/content/guide/pathfinding/waypoint-graphs.mdx#profiles-and-traversal), [typed examples](../../examples/guides/pathfinding/navigation-profiles.ts) and [Otter Post](../../examples/pathfinding/otter-post.ts).

## Choose the navigation model

A grid is useful when occupancy and costs follow regular cells. A waypoint graph is useful for authored connections, directed travel, or sparse routes. An edge tagged as a ladder or teleport is metadata: the pathfinder does not animate climbing or execute the teleport.

A path is valid for the navigation revision it was computed from. Update or rebuild the appropriate navigation data when obstacles or costs change, then invalidate stale results and in-flight searches. Repeated deterministic inputs in one controlled environment are useful for testing; do not infer cross-build or cross-machine lockstep guarantees from a fixed traversal order.

Query budgets bound search work, not a guaranteed number of milliseconds. Keep planning separate from the controller that follows a path, and include the agent's clearance and collision policy in the navigation model rather than treating a line through walkable cells as a complete movement solution.

## Documentation

[Grid pathfinding](https://exoridus.github.io/ExoJS/guide/pathfinding/grid-pathfinding/) · [Waypoint graphs](https://exoridus.github.io/ExoJS/guide/pathfinding/waypoint-graphs/) · [Navigation agents](https://exoridus.github.io/ExoJS/guide/pathfinding/navigation-agents/) · [Pathfinder API](https://exoridus.github.io/ExoJS/api/pathfinder/)

## Share a goal and steer a crowd

Use one crowd per interacting population. [Signal Yard](../../examples/pathfinding/signal-yard.ts) uses the same fixed-step loop for moving beacons, shared delivery routes and individual waypoints.

```ts
import { type PointLike } from '@codexo/exojs/math';
import { type Scene, SystemOrder } from '@codexo/exojs';
import { GridSpace, NavigationCrowd, type NavigationMovement, NavigationPolicy } from '@codexo/exojs/navigation';

type Actor = { body: Readonly<PointLike>; movement: NavigationMovement; radius: number };
declare const scene: Scene, runner: Actor, team: Actor[], beacon: PointLike;
const grid = new GridSpace(80, 36, { cellSize: 16 });
const crowd = new NavigationCrowd(grid, 8, { planningBudget: 4096, iterations: 4 });
const scout = crowd.add(runner.body, runner.movement, { radius: runner.radius });
scout.seek(72, 88); // Direct waypoint. The application owns this route.

const policy = new NavigationPolicy({ capabilities: ['staff'] });
policy.conditions.setArea(grid.nodeAt(14, 8), 'service');
policy.conditions.requireArea('service', 'staff');
const fleet = crowd.createGroup({ policy, goalRadius: 64 });
for (const actor of team) {
  fleet.add(actor.body, actor.movement, { radius: actor.radius });
}
fleet.seek(920, 160); // Fixed destination. To switch to a live target later, call fleet.follow(beacon).
scene.systems.add(crowd, { order: SystemOrder.Physics - 1 });
```

Call `follow(beacon)` once and update the beacon before each simulation step. An explicit `seek` replaces a pending destination. Further cell changes from a live target coalesce until the current build finishes, so distant agents can get a turn. An invalid target or an unavailable sample stops the member. Grid and policy revisions invalidate samples immediately. Each step samples the target, advances planning, snapshots bodies, solves local motion and issues requests. The caller schedules physics independently. For a manual loop, call `crowd.fixedUpdate(step)` once before advancing the world and omit system registration. Keep render interpolation out of the position source.

Matching goal anchors, footprint widths and policy identities share one tree. Share the actual policy object. The group checks every footprint cell for permission and charges the entering anchor's weighted cost. Use the underlying grid or tile space with this option. Avoid applying the same weights twice through a preweighted view. Named traversal actions remain with the navigation agents. The grid crowd handles walking only.

A positive `goalRadius` distributes stable slots on a disc. Groups with identical live centres and radii share the disc. Size it for the population and keep it open. The local approach checks a swept segment up to 16 cells long. Like avoidance, it enforces blocked cells and permissions but may cross expensive walkable cells. Use zero weight for hard exclusions. If a slot is obstructed the member continues toward the common goal. These are steering targets, without capacity reservations. An individual `seek` or `stop` overrides group commands until the next group order. Use `crowd.remove(handle)` for a single departure or `fleet.destroy()` to release the entire group.

By default up to 16 registered groups share 4096 heap removals per fixed step. Change `maxGroups` and `planningBudget` at construction. Each group can use one tree per distinct body width in cells. Allow 16 bytes per grid cell per active tree plus its heap. Unused compatible buffers can be redirected in the same step. Remaining unused trees drop out of the pool. Read `fieldCount` and `planningWork` after the step. The budget excludes tree allocation, tile sync, lazy clearance, slot assignment, group matching and steering. The default four contact passes can be tuned from 1 to 16. More passes trade CPU time for pressure propagation through longer queues.

### Manual flow fields

Use a `FlowFieldCache` per grid or tile space for many actors with the same destination. A field stores the cheapest next step to a goal, paying the cost of entering each cell. Its key is the goal node and square `agentSize` in cells. The space fixes the terrain and diagonal policy. The cache keeps four fields by default. Eviction leaves existing handles usable. Reuse a handle across edits.

```ts
import { type PointLike, Vector } from '@codexo/exojs/math';
import { type Scene, SystemOrder } from '@codexo/exojs';
import { FlowFieldCache, GridSpace, NavigationCrowd, type NavigationMovement } from '@codexo/exojs/navigation';

declare const scene: Scene;
declare const actors: readonly { body: Readonly<PointLike>; movement: NavigationMovement }[];

const grid = GridSpace.from(12, 8, (x, y) => (x === 5 && y !== 4 ? 0 : 1), { cellSize: 32, diagonals: 'no-corner-cutting' });
const fields = new FlowFieldCache(grid);
const field = fields.get(grid.nodeAt(10, 6));
const crowd = new NavigationCrowd(grid);
const walkers = actors.map(({ body, movement }) => ({
  body,
  agent: crowd.add(body, movement, { radius: 8, separation: 1, avoidance: 0.2 }),
}));
const target = new Vector();

scene.systems.add(
  {
    fixedUpdate() {
      field.advance(512);
      for (const { body, agent } of walkers) {
        if (field.targetAt(body.x, body.y, target)) agent.seek(target.x, target.y);
        else agent.stop();
      }
    },
  },
  { order: SystemOrder.Physics - 2 },
);
scene.systems.add(crowd, { order: SystemOrder.Physics - 1 });
```

Advance each active field once per planning slice. A real cost revision invalidates old samples immediately. Each call spends at most the specified number of heap removals, including obsolete entries, with up to eight neighbours per removal. Initial buffer allocation, tile synchronisation and the grid's lazy clearance pass for larger footprints are separate costs. Settled cells are usable during a build. After `complete`, a missing sample means unreachable. A goal sample points at its centre. Choose an arrival radius or distribute slots for a gathering crowd.

For authored routes or individual `Pathfinder` results, feed the current waypoint to `seek` instead. Own waypoint advancement and replanning in the scene. Only one controller should command each `NavigationMovement`. Use a live position and the adapter's `maxSpeed`. A `KinematicMovementComponent` can apply the request in the next physics phase. Remove an agent before disposing its body. A stopped agent remains a stationary neighbour.

The grid guard checks a swept square with the body's actual radius and caps travel at half a cell per step. Automatic groups plan with `ceil(2 * radius / cellSize)` cells per side (up to 16) and require both side anchors on diagonals, even on an `always` grid. Avoid closing tiles on occupied cells. Manual fields retain the grid's diagonal rules by default. Choose `no-corner-cutting` for physical actors. Node IDs denote top-left anchors. For multi-cell fields, `targetAt` now reads and writes body centres. Subtract `(agentSize - 1) * cellSize / 2` from both goal coordinates before calling `pointToNode`. Remove any old manual offset around `targetAt`.

Each steering query visits at most `12 * maxNeighbors + 9` candidate links and selects up to `maxNeighbors` nearby discs (default 8). Other agents can also apply reciprocal braking. Separation is extra space per body. Avoidance is the prediction horizon in seconds. Dense queues, opposing traffic, highly unequal radii, and external forces can still cause overlaps or stalls. Keep collision response in physics. Fixed steps and stable insertion order give repeatable results within a build. Cross-platform lockstep is not guaranteed.

## License

MIT © Codexo
