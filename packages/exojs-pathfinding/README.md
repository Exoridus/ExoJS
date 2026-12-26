# @codexo/exojs/pathfinding

Weighted-grid and waypoint-graph path queries for ExoJS, plus navigation agents that follow the routes. Use it to find a route through your navigation model and to move an actor along it through a movement you choose; collision response, animation, and special traversal remain the movement's and the game's responsibilities.

The former `@codexo/exojs-pathfinding` package name remains a 0.20 compatibility shim that forwards to this subpath. Prefer the subpath for new code.

## Install

```sh
npm install --save-exact @codexo/exojs
```

This is a directly used library. It has no application extension descriptor or global registration step.

## Navigate in 3D

Use `bakeNavigation3D`, `NavigationMesh3D`, `NavigationQuery3D` and `NavigationAgent3D` for Y-up walking surfaces. The [3D guide](../../site/src/content/guide/pathfinding/navigation-agents.mdx#navigate-stacked-3d-surfaces) covers baking, projection, revision handling, traversal ownership and the capsule controller adapter. [Harbor Mail](../../examples/spatial/harbor-mail.ts) is a runnable multi-level example.

## Find a route on a grid

```ts
import { GridSpace, Pathfinder } from '@codexo/exojs/pathfinding';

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

`NavigationAgentComponent` plans a route through any navigation space, progresses along it and replans when the route goes stale. It never moves its node itself: a `NavigationMovement` - anything with `maxSpeed`, `move` and `stop` - performs the motion, such as `KinematicMovementComponent` from `@codexo/exojs/physics` or a few lines that write a node position.

```ts
import { Container, type PointLike, type Seconds } from '@codexo/exojs';
import { GridSpace, NavigationAgentComponent, type NavigationMovement } from '@codexo/exojs/pathfinding';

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

## Share a scene-wide query allowance

Register a `NavigationScheduler` in the scene so its agents share one query allowance:

```ts
import { Container, type Scene, SystemOrder } from '@codexo/exojs';
import { GridSpace, NavigationAgentComponent, NavigationScheduler, type NavigationSchedulerOptions } from '@codexo/exojs/pathfinding';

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

`planning.stats` exposes a readonly `NavigationSchedulerStats` live view of queue depth, cumulative completions and cancellations, and the most recent step's query and expansion counts. Copy its fields to retain a snapshot. The allowance bounds whole path-query calls, not elapsed time. `search.maxExpandedNodes` applies per search pass; `snapToNearest` can require a second pass, and expansion counters include both. JPS scanning, nearest-node lookup, reconstruction and smoothing are additional work. There is no hard aggregate expansion or millisecond bound. See the [navigation guide](https://exoridus.github.io/ExoJS/en/guide/pathfinding/navigation-agents/) for lifecycle, latency and complete native physics setup.

## Navigate a tile layer

`TileNavigationSpace` turns a tile layer into a navigation space with a cost callback and keeps itself in step with tile edits and chunk streaming, resampling only the chunks that changed. It reads the layer through a structural contract, so the package has no dependency on `@codexo/exojs/tilemap`.

```ts
import { TileNavigationSpace } from '@codexo/exojs/pathfinding';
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

[Grid pathfinding](https://exoridus.github.io/ExoJS/en/guide/pathfinding/grid-pathfinding/) · [Waypoint graphs](https://exoridus.github.io/ExoJS/en/guide/pathfinding/waypoint-graphs/) · [Navigation agents](https://exoridus.github.io/ExoJS/en/guide/pathfinding/navigation-agents/) · [Pathfinder API](https://exoridus.github.io/ExoJS/en/api/pathfinder/)

## License

MIT © Codexo
