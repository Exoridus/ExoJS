import { Application, BehaviorComponent, Color, Scene, type Seconds, SystemOrder, Time } from '@codexo/exojs';
import { ActionMap, Keyboard, VectorAction } from '@codexo/exojs/input';
import { type PointLike } from '@codexo/exojs/math';
import {
  GridSpace,
  NavigationAgentComponent,
  type NavigationMovement,
  NavigationScheduler,
  type NavigationSchedulerOptions,
  TileNavigationSpace,
  WaypointGraph,
} from '@codexo/exojs/navigation';
import {
  BoxShape,
  CircleShape,
  KinematicMovementComponent,
  PhysicsBody,
  PhysicsBodyComponent,
  PhysicsWorld,
} from '@codexo/exojs/physics/2d';
import { Container, Graphics, Sprite } from '@codexo/exojs/rendering';
import { type ResolvedTile, type TileLayer } from '@codexo/exojs/tilemap';
import { Label } from '@codexo/exojs/ui';
import { blueFish, redFish, reefFish } from '@codexo/exojs-assets/textures';

const world = new PhysicsWorld({ gravity: { x: 0, y: 0 } });
const navigation = new GridSpace(25, 14, { cellSize: 32 });
const hero = new Container().setPosition(120, 120);
const hunter = new Container().setPosition(320, 120);
const courier = new Container().setPosition(80, 80);
const statusLabel = new Label('Waiting', { fontSize: 28 });
let target: PointLike | undefined;
const moveAction = new VectorAction({ left: Keyboard.A, right: Keyboard.D, up: Keyboard.W, down: Keyboard.S });

// #region guide:kinematic-movement
const heroPhysics = hero.addComponent(new PhysicsBodyComponent(world, { type: 'kinematic', colliders: [{ shape: new CircleShape(16) }] }));
const heroMovement = hero.addComponent(new KinematicMovementComponent(heroPhysics, { maxSpeed: 240 }));

// A command covers one world step, so issue it every fixed step. Fixed
// updates run before a scene's systems, which is where the world steps.
class PlayerControl extends BehaviorComponent {
  public override fixedUpdate(): void {
    const input = moveAction.value;

    if (input.x || input.y) {
      target = undefined;
    }

    if (target) {
      const x = target.x - heroPhysics.body.x;
      const y = target.y - heroPhysics.body.y;
      const distance = Math.hypot(x, y);

      if (distance > 4) {
        heroMovement.move({ x: x / distance, y: y / distance });

        return;
      }

      target = undefined;
    }

    heroMovement.move(input);
  }
}

hero.addComponent(new PlayerControl());
// #endregion guide:kinematic-movement

// #region guide:tile-navigation
export const doorNavigation = (ground: TileLayer) => {
  const tiles = new TileNavigationSpace(ground, {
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

  return { tiles, closeDoor };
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
  statusLabel.text = `Hunter: ${status}`;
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

class ChaseScene extends Scene {
  override init(): void {
    this.systems.add(world, { order: SystemOrder.Physics });
    this.inputs.attach(new ActionMap({ move: moveAction }));
    statusLabel.anchorIn(this.ui, 'top-left', 18, 8);
    this.ui.addChild(statusLabel);
    this.track(
      this.app.input.onPointerDown.subscribe(({ x, y }) => {
        target = { x, y };
      }),
    );

    // Keep both the target and its route inside the navigation grid.
    for (const [x, y, width, height] of [
      [-8, 224, 16, 448],
      [808, 224, 16, 448],
      [400, -8, 800, 16],
      [400, 456, 800, 16],
    ]) {
      world.add(new PhysicsBody({ type: 'static', position: { x, y }, colliders: [{ shape: new BoxShape(width, height) }] }));
    }

    for (const [column, start] of [
      [6, 3],
      [15, 6],
    ] as const) {
      const wall = new Graphics();
      wall.fillColor = new Color(56, 121, 145);
      wall.drawRectangle(-16, -80, 32, 160);
      this.root.addChild(wall);
      world.attach(wall, { type: 'static', position: { x: (column + 0.5) * 32, y: (start + 2.5) * 32 }, shape: new BoxShape(32, 160) });

      for (let i = 0; i < 5; i++) {
        navigation.setCost(column, start + i, 0);
      }
    }

    for (const [node, fish] of [
      [hero, blueFish],
      [hunter, redFish],
      [courier, reefFish],
    ] as const) {
      node.addChild(new Sprite(this.loader.get(fish)).setAnchor(0.5).setScale(0.38));
      this.addChild(node);
    }
  }
}
const app = new Application({
  scenes: { ChaseScene },
  clearColor: new Color(13, 46, 67),
  canvas: { mount: document.body, width: 800, height: 450, tabIndex: 0 },
});
await app.start(ChaseScene);

export { CrowdScene };
