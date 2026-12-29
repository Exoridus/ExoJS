import { BehaviorComponent, Scene, type Seconds, SystemOrder, Time } from '@codexo/exojs';
import { type VectorAction } from '@codexo/exojs/input';
import { type PointLike } from '@codexo/exojs/math';
import {
  GridSpace,
  NavigationAgentComponent,
  type NavigationMovement,
  NavigationScheduler,
  type NavigationSchedulerOptions,
  TileNavigationSpace,
  WaypointGraph,
} from '@codexo/exojs/navigation/2d';
import { CircleShape, KinematicMovementComponent, PhysicsBodyComponent, PhysicsWorld } from '@codexo/exojs/physics/2d';
import { Container } from '@codexo/exojs/rendering';
import type { ResolvedTile, TileLayer } from '@codexo/exojs/tilemap';
import { type Label } from '@codexo/exojs/ui';

declare const world: PhysicsWorld;
declare const ground: TileLayer;
declare const hero: Container;
declare const hunter: Container;
declare const courier: Container;
declare const statusLabel: Label;
declare const moveAction: VectorAction;

// #region guide:kinematic-movement
const heroPhysics = hero.addComponent(new PhysicsBodyComponent(world, { type: 'kinematic', colliders: [{ shape: new CircleShape(16) }] }));
const heroMovement = hero.addComponent(new KinematicMovementComponent(heroPhysics, { maxSpeed: 240 }));

// A command covers one world step, so issue it every fixed step. Fixed
// updates run before a scene's systems, which is where the world steps.
class PlayerControl extends BehaviorComponent {
  public override fixedUpdate(): void {
    heroMovement.move(moveAction.value);
  }
}

hero.addComponent(new PlayerControl());
// #endregion guide:kinematic-movement

// #region guide:tile-navigation
const navigation = new TileNavigationSpace(ground, {
  cost: tile => {
    if (tile === null) {
      return 0;
    }

    const definition = tile.tileset.getTileDefinition(tile.localTileId);

    return definition?.collision ? 0 : 1;
  },
});

// Edit the layer as usual. The navigation space notices the new revision on
// its next read and resamples only the chunk that changed.
const closeDoor = (x: number, y: number, door: ResolvedTile): void => {
  ground.setTileAt(x, y, door);
};
// #endregion guide:tile-navigation

// #region guide:navigation-agent
const hunterPhysics = hunter.addComponent(
  new PhysicsBodyComponent(world, { type: 'kinematic', colliders: [{ shape: new CircleShape(14) }] }),
);
const hunterMovement = hunter.addComponent(new KinematicMovementComponent(hunterPhysics, { maxSpeed: 160 }));
const agent = hunter.addComponent(
  new NavigationAgentComponent({
    space: navigation,
    movement: hunterMovement,
    // Read where the body is, not where the node was last drawn.
    position: hunterPhysics.body,
    search: { smooth: true },
    // Two bodies cannot overlap; touching is close enough.
    arrivalDistance: 16 + 14 + 2,
  }),
);

agent.onStatusChange.add(status => {
  statusLabel.text = status;
});
agent.follow(heroPhysics.body);
// #endregion guide:navigation-agent

// #region guide:navigation-scheduling
class CrowdScene extends Scene {
  public override init(): void {
    const planningOptions: NavigationSchedulerOptions = { maxQueriesPerStep: 14 };
    this.systems.add(new NavigationScheduler(planningOptions), { order: SystemOrder.Physics - 1 });
    const world = this.systems.add(new PhysicsWorld({ gravity: { x: 0, y: 0 } }), {
      order: SystemOrder.Physics,
    });
    const grid = new GridSpace(64, 48, { cellSize: 16 });

    for (let index = 0; index < 100; index++) {
      const actor = new Container();

      actor.setPosition(((index % 10) + 0.5) * 16, (Math.floor(index / 10) + 0.5) * 16);

      const body = actor.addComponent(new PhysicsBodyComponent(world, { type: 'kinematic', colliders: [{ shape: new CircleShape(3) }] }));
      const movement = actor.addComponent(new KinematicMovementComponent(body, { maxSpeed: 80 }));
      const agent = actor.addComponent(
        new NavigationAgentComponent({
          space: grid,
          position: body.body,
          movement,
          search: { smooth: true, maxExpandedNodes: 1400 },
          repathInterval: Time.seconds(0.45),
        }),
      );

      this.addChild(actor);
      agent.moveTo({ x: (50.5 + (index % 10)) * 16, y: (28.5 + Math.floor(index / 10)) * 16 });
    }
  }
}
// #endregion guide:navigation-scheduling

// #region guide:custom-movement
/** Moves a node directly - no physics, no collision. */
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

  public stop(): void {
    // Nothing keeps moving here between steps, so there is nothing to stop.
  }
}

const roads = new WaypointGraph();
const depot = roads.addNode(80, 80);
const market = roads.addNode(640, 80);

roads.connect(depot, market);
courier.addComponent(new NavigationAgentComponent({ space: roads, movement: new NodeMovement(courier, 120) })).moveTo({ x: 640, y: 80 });
// #endregion guide:custom-movement

void closeDoor;
void CrowdScene;
