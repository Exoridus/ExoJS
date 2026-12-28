import { Application, Color, FixedResolutionCanvasSizing, Scene, type Seconds, SystemOrder } from '@codexo/exojs';
import { ActionMap, ButtonAction, Keyboard, VectorAction } from '@codexo/exojs/input';
import { type PointLike, Rectangle } from '@codexo/exojs/math';
import { NavigationAgentComponent, type NavigationSpace, TileNavigationSpace, WaypointGraph } from '@codexo/exojs/navigation/2d';
import { CircleShape, KinematicMovementComponent, PhysicsBodyComponent, PhysicsWorld } from '@codexo/exojs/physics/2d';
import { Container, Graphics, ScaleModes, Sprite, TextureRegion } from '@codexo/exojs/rendering';
import { type ResolvedTile, TILE_TRANSFORM_IDENTITY, TileLayer, TileMap, TileMapNode, TileSet } from '@codexo/exojs/tilemap';
import { TileColliderStreamer } from '@codexo/exojs/tilemap/physics';
import { assets } from '@codexo/exojs-assets';

// Deliver the letter. Tap the lock to send the courier around the long way.
const TILE = 16;
const WIDTH = 23;
const HEIGHT = 13;
const ROAD = 43;
const GATE = 59;
const center = (column: number, row: number) => ({ x: (column + 0.5) * TILE, y: (row + 0.5) * TILE });
const homes = [center(4, 4), center(18, 4)];
const gate = center(11, 6);
const chimneys = [88, 280];
const start = center(4, 6);
const patrol = [center(8, 10), center(14, 10), center(14, 11), center(8, 11)];

const ink = new Color(63, 38, 49);
const parchment = new Color(255, 251, 216);
const brass = new Color(255, 197, 72);
const scarlet = new Color(226, 66, 56);
const mint = new Color(99, 228, 167);
const shade = new Color(55, 39, 50, 0.28);
const smoke = new Color(255, 250, 231, 0.7);

// Tiny Town's packed atlas has twelve 16-pixel tiles per row. Only grass,
// flowers, dirt and paving are passable. All other tiles have solid bounds.
const ground = new Set([0, 1, 2, 12, 13, 14, 24, 25, 26, 36, 37, 38, ROAD]);

const walkCost = (tile: ResolvedTile | null): number => {
  if (!tile || tile.tileset.getTileDefinition(tile.localTileId)?.collision) {
    return 0;
  }

  return tile.localTileId <= 2 ? 3 : 1;
};

const buildVillage = (tileset: TileSet): TileLayer => {
  const size = { width: WIDTH, height: HEIGHT, tileWidth: TILE, tileHeight: TILE };
  const layer = new TileLayer({ ...size, id: 1, name: 'village', tilesets: [tileset] });
  const put = (x: number, y: number, localTileId: number) =>
    layer.setTileAt(x, y, { tileset, localTileId, transform: TILE_TRANSFORM_IDENTITY });

  const stamp = (x: number, y: number, ...rows: number[][]) => {
    rows.forEach((row, j) => row.forEach((tile, i) => put(x + i, y + j, tile)));
  };

  for (let y = 0; y < HEIGHT; y++) {
    for (let x = 0; x < WIDTH; x++) {
      const edge = x === 0 || y === 0 || x === WIDTH - 1 || y === HEIGHT - 1;
      const seed = (x * 7 + y * 13 + x * y) % 17;
      put(x, y, edge ? (seed < 6 ? 5 : 19) : seed < 2 ? 2 : seed < 10 ? 1 : 0);
    }
  }

  // Two inns facing the same road, with an alternate crossing to the south.
  for (let x = 4; x <= 18; x++) {
    put(x, 6, ROAD);
  }

  for (let x = 7; x <= 15; x++) {
    put(x, 10, ROAD);
  }

  for (let y = 7; y <= 9; y++) {
    put(7, y, ROAD);
    put(15, y, ROAD);
  }

  for (const x of [4, 18]) {
    put(x, 4, ROAD);
    stamp(x - 1, 5, [12, 13, 14], [24, 25, 26], [36, 37, 38]);
  }

  stamp(2, 1, [52, 53, 53, 55, 54], [64, 65, 67, 65, 66], [76, 88, 89, 88, 79]);
  stamp(16, 1, [48, 51, 49, 49, 50], [60, 61, 63, 61, 62], [72, 84, 85, 84, 75]);
  stamp(11, 0, [47], [59], [59], [59], [59], [71]);
  stamp(11, 7, [47], [59], [71]);
  stamp(8, 1, [4, 5, 28], [16, 4, 5], [29, 16, 2]);
  stamp(12, 1, [27, 3, 5], [3, 15, 2], [15, 2, 29]);
  stamp(1, 2, [4], [16]);
  stamp(7, 2, [3], [15]);
  stamp(15, 2, [4], [16]);
  stamp(21, 3, [4], [16]);
  stamp(1, 5, [28, 29], [5, 1], [28, 2]);
  stamp(20, 6, [2, 5], [29, 5]);
  stamp(1, 8, [3, 2, 27], [15, 3, 2], [27, 15, 5]);
  stamp(4, 8, [2, 92], [1, 104]);
  stamp(5, 11, [80, 81, 82]);
  stamp(9, 8, [4, 5], [16, 28]);
  stamp(12, 8, [29, 2], [5, 2]);
  stamp(16, 8, [80, 81, 82]);
  stamp(17, 9, [2, 94, 2, 3], [94, 2, 94, 15]);
  stamp(21, 8, [4], [16]);
  stamp(20, 10, [15, 4], [4, 16], [16, 5]);

  return layer;
};

const spawn = (
  scene: Scene,
  world: PhysicsWorld,
  space: NavigationSpace,
  position: PointLike,
  image: TextureRegion,
  speed: number,
  arrivalDistance = 0,
) => {
  const node = new Container().setPosition(position.x, position.y);
  // Couriers, guards and carts can pass each other on a one-tile lane.
  // They still collide with each solid emitted by the tile streamer.
  const physics = node.addComponent(
    new PhysicsBodyComponent(world, { type: 'kinematic', colliders: [{ shape: new CircleShape(4), filter: { group: -1 } }] }),
  );
  const body = physics.body;
  const movement = node.addComponent(new KinematicMovementComponent(physics, { maxSpeed: speed }));
  const agent = node.addComponent(new NavigationAgentComponent({ space, movement, position: body, arrivalDistance }));
  const sprite = new Sprite(image.texture).setTextureFrame(new Rectangle(image.x, image.y, image.width, image.height)).setAnchor(0.5, 0.75);
  node.addChild(sprite);
  scene.addChild(node);

  return { body, movement, agent, sprite };
};

class TilemapNavigationScene extends Scene {
  private layer!: TileLayer;
  private colliders!: TileColliderStreamer;
  private courier!: ReturnType<typeof spawn>;
  private cart!: ReturnType<typeof spawn>;
  private guard!: ReturnType<typeof spawn>;
  private readonly actors: Array<ReturnType<typeof spawn>> = [];
  private readonly trail = new Graphics();
  private readonly signs = new Graphics();
  private readonly actions = new ActionMap({
    move: new VectorAction([
      { up: Keyboard.W, down: Keyboard.S, left: Keyboard.A, right: Keyboard.D },
      { up: Keyboard.Up, down: Keyboard.Down, left: Keyboard.Left, right: Keyboard.Right },
    ]),
    deliver: new ButtonAction([Keyboard.Space, Keyboard.Enter]),
    gate: new ButtonAction(Keyboard.G),
    reset: new ButtonAction(Keyboard.R),
  });
  private stop = 0;
  private address = 1;
  private elapsed = 0;
  private delivered = 0;
  private blocked = 0;
  private preview: readonly PointLike[] | null = null;

  override async load(): Promise<void> {
    const { town, people } = await this.loader.load({ town: assets.textures.tinyTown, people: assets.textures.tinyDungeonTiles });
    town.scaleMode = people.scaleMode = ScaleModes.Nearest;
    const tileset = new TileSet({
      name: 'Tiny Town',
      texture: new TextureRegion(town, { x: 0, y: 0, width: town.width, height: town.height }),
      tileWidth: TILE,
      tileHeight: TILE,
      tileCount: 132,
      columns: 12,
    });
    tileset.setDefinitions(
      Array.from({ length: tileset.tileCount }, (_, id) => id)
        .filter(id => !ground.has(id))
        .map(localTileId => ({
          localTileId,
          collision: [
            {
              id: 1,
              name: '',
              type: 'solid',
              visible: true,
              properties: {},
              kind: 'rectangle',
              x: 0,
              y: 0,
              width: TILE,
              height: TILE,
              rotation: 0,
            },
          ],
        })),
    );
    this.layer = buildVillage(tileset);
    const map = this.track(
      new TileMap({
        name: 'Post road',
        width: WIDTH,
        height: HEIGHT,
        tileWidth: TILE,
        tileHeight: TILE,
        tilesets: [tileset],
        layers: [this.layer],
      }),
    );
    this.addChild(new TileMapNode(map));
    this.addChild(this.trail);

    const world = new PhysicsWorld();
    this.systems.add(world, { order: SystemOrder.Physics });
    this.colliders = new TileColliderStreamer(world, this.layer);
    this.colliders.sync();
    const navigation = new TileNavigationSpace(this.layer, { cost: walkCost, diagonals: 'never' });
    const graph = new WaypointGraph();
    const stops = patrol.map(p => graph.addNode(p.x, p.y));
    stops.forEach((id, index) => graph.connect(id, stops[(index + 1) % stops.length]!));
    this.guard = spawn(this, world, graph, patrol[0]!, new TextureRegion(people, tileset.getTileRect(97)), 25);
    this.cart = spawn(this, world, navigation, center(3, 6), new TextureRegion(town, tileset.getTileRect(57)), 56, 16);
    this.courier = spawn(this, world, navigation, start, new TextureRegion(people, tileset.getTileRect(84)), 52);
    this.actors.push(this.cart, this.guard, this.courier);
    this.addChild(this.signs);
  }

  override init(): void {
    const canvas = this.app.canvas as HTMLCanvasElement;
    canvas.style.imageRendering = 'pixelated';
    canvas.tabIndex = 0;
    canvas.setAttribute(
      'aria-label',
      'Village post. Tap the letter or press Space to deliver. Tap the lock or press G to toggle the gate. Tap a path to travel or walk with WASD or arrows. R resets.',
    );
    this.inputs.attach(this.actions);
    this.app.input.onPointerTap.add(this.onTap);
    this.reset();
  }

  private reset(): void {
    this.courier.agent.stop();
    this.courier.body.setTransform(start);
    this.cart.agent.stop();
    this.cart.body.setTransform(center(3, 6));
    this.cart.agent.follow(this.courier.body);
    this.guard.agent.stop();
    this.guard.body.setTransform(patrol[0]!);
    this.stop = 1;
    this.guard.agent.moveTo(patrol[this.stop]!);
    this.address = 1;
    this.elapsed = this.delivered = this.blocked = 0;
    this.setGate(ROAD);
    this.previewDelivery();
  }

  private get closed(): boolean {
    return this.layer.getTileAt(11, 6)?.localTileId === GATE;
  }

  private setGate(localTileId: number): void {
    // One edit updates the map, the physics fixtures and the next path search.
    this.layer.setTileAt(11, 6, { tileset: this.layer.tilesets[0]!, localTileId, transform: TILE_TRANSFORM_IDENTITY });
    this.colliders.sync();
  }

  private toggleGate(): void {
    if (!this.closed && [this.courier, this.cart].some(({ body }) => Math.abs(body.x - gate.x) < 12 && Math.abs(body.y - gate.y) < 12)) {
      this.blocked = 0.4;

      return;
    }

    this.setGate(this.closed ? ROAD : GATE);

    if (this.preview) {
      this.previewDelivery();
    }
  }

  private previewDelivery(): void {
    const { agent, body } = this.courier;
    const goal = homes[this.address]!;
    this.preview = agent.pathfinder.findPathBetween(agent.space, body.x, body.y, goal.x, goal.y).points;
  }

  private send(target: PointLike): void {
    this.preview = null;
    this.courier.agent.moveTo(target);
  }

  private readonly onTap = ({ x, y }: PointLike): void => {
    if (x < 30 && y < 30) {
      this.reset();
    } else if (Math.abs(x - gate.x) < 16 && Math.abs(y - gate.y + 10) < 21) {
      this.toggleGate();
    } else {
      const door = homes.find(home => Math.abs(x - home.x) < 36 && y > 14 && y < home.y + 8);
      const column = Math.floor(x / TILE);
      const row = Math.floor(y / TILE);

      if (door) {
        this.send(door);
      } else if (walkCost(this.layer.getTileAt(column, row))) {
        this.send(center(column, row));
      }
    }
  };

  override fixedUpdate(): void {
    const direction = this.actions.move.value;

    if (direction.x || direction.y) {
      const { agent, movement } = this.courier;

      if (agent.destination) {
        agent.stop();
      }

      this.preview = null;
      movement.move(direction);
    }

    if (this.guard.agent.status === 'arrived') {
      this.stop = (this.stop + 1) % patrol.length;
      this.guard.agent.moveTo(patrol[this.stop]!);
    }
  }

  override update(delta: Seconds): void {
    this.elapsed += delta;
    this.blocked = Math.max(0, this.blocked - delta);
    this.delivered = Math.max(0, this.delivered - delta);

    if (this.actions.reset.pressed) {
      this.reset();
    }

    if (this.actions.gate.pressed) {
      this.toggleGate();
    }

    if (this.actions.deliver.pressed) {
      this.send(homes[this.address]!);
    }

    const { body, agent } = this.courier;
    const goal = homes[this.address]!;

    if (agent.status !== 'navigating' && Math.hypot(body.x - goal.x, body.y - goal.y) < 4) {
      this.address = 1 - this.address;
      this.delivered = 0.9;
      this.previewDelivery();
    }

    this.trail.clear();
    const points = this.preview ?? (agent.status === 'navigating' ? agent.path?.points : undefined);

    if (points) {
      for (let i = this.preview ? 1 : agent.waypointIndex; i < points.length; i++) {
        const { x, y } = points[i]!;
        this.trail.fillColor = ink;
        this.trail.drawRectangle(x - 2, y - 3, 4, 6);
        this.trail.drawRectangle(x - 3, y - 2, 6, 4);
        this.trail.fillColor = brass;
        this.trail.drawRectangle(x - 2, y - 1, 4, 2);
        this.trail.drawRectangle(x - 1, y - 2, 2, 4);
        this.trail.fillColor = parchment;
        this.trail.drawRectangle(x - 1, y - 1, 2, 2);
      }
    }

    for (const { body: actor, sprite } of this.actors) {
      const walking = actor.linearVelocityX || actor.linearVelocityY;
      sprite.y = walking ? -Math.round(Math.abs(Math.sin(this.elapsed * 14)) * 2) : 0;
      this.trail.fillColor = shade;
      this.trail.drawEllipse(Math.round(actor.x), Math.round(actor.y) + 3, 7, 2);
    }

    this.drawSigns();
  }

  private readonly rect = (color: Color, x: number, y: number, w: number, h: number) => {
    this.signs.fillColor = color;
    this.signs.drawRectangle(x, y, w, h);
  };

  private drawSigns(): void {
    const rect = this.rect;
    this.signs.clear();

    for (const x of chimneys) {
      for (let i = 0; i < 3; i++) {
        const t = (this.elapsed * 8 + i * 6) % 18;
        rect(smoke, x + Math.round(t * t * 0.02), 16 - Math.round(t), 4, 3);
      }
    }

    const bob = Math.round(Math.sin(this.elapsed * 4) * 2);
    const { x, y } = homes[this.address]!;
    // A letter with a wax seal above the next doorstep.
    const top = y - 26 + bob;
    rect(ink, x - 11, top, 22, 15);
    rect(parchment, x - 9, top + 2, 18, 11);

    for (let i = 0; i < 4; i++) {
      rect(ink, x - 9 + i * 2, top + 3 + i, 2, 2);
      rect(ink, x + 7 - i * 2, top + 3 + i, 2, 2);
    }

    rect(scarlet, x - 2, top + 6, 4, 4);
    rect(ink, x - 3, top + 15, 6, 2);
    rect(ink, x - 1, top + 17, 2, 2);

    if (this.delivered) {
      const last = homes[1 - this.address]!;
      const rise = Math.round(12 * this.delivered);
      rect(scarlet, last.x - 5, last.y - 32 + rise, 10, 5);
      rect(scarlet, last.x - 3, last.y - 27 + rise, 6, 2);
      rect(scarlet, last.x - 1, last.y - 25 + rise, 2, 2);
      rect(scarlet, last.x - 4, last.y - 33 + rise, 3, 1);
      rect(scarlet, last.x + 1, last.y - 33 + rise, 3, 1);
    }

    const lockX = gate.x + (this.blocked ? Math.round(Math.sin(this.elapsed * 45) * 2) : 0);
    const lockY = gate.y - 24;
    const closed = this.closed;
    const shackle = closed ? lockX : lockX + 8;
    rect(ink, shackle - 5, lockY - 7, 10, 3);
    rect(ink, shackle - 5, lockY - 4, 3, 5);
    rect(ink, shackle + 2, lockY - 4, 3, closed ? 5 : 2);
    rect(parchment, shackle - 4, lockY - 6, 8, 1);
    rect(ink, lockX - 8, lockY, 16, 12);
    rect(closed ? scarlet : mint, lockX - 6, lockY + 2, 12, 8);
    rect(ink, lockX - 2, lockY + 4, 4, 3);
    rect(ink, lockX - 1, lockY + 7, 2, 2);

    if (!this.delivered) {
      const player = this.courier.body;
      const px = Math.round(player.x);
      const py = Math.round(player.y) - 21 + bob;
      rect(ink, px - 5, py, 10, 4);
      rect(ink, px - 3, py + 4, 6, 2);
      rect(ink, px - 1, py + 6, 2, 1);
      rect(this.courier.movement.blocked ? scarlet : brass, px - 3, py + 1, 6, 2);
      rect(brass, px - 1, py + 3, 2, 2);
    }

    // Reset sign.
    rect(ink, 5, 6, 20, 17);
    rect(ink, 7, 4, 16, 21);
    rect(brass, 7, 7, 16, 15);
    rect(parchment, 8, 6, 14, 1);
    rect(ink, 11, 9, 8, 2);
    rect(ink, 18, 10, 2, 8);
    rect(ink, 12, 18, 7, 2);
    rect(ink, 10, 10, 2, 4);
    rect(ink, 8, 13, 6, 1);
    rect(ink, 9, 14, 4, 1);
    rect(ink, 10, 15, 2, 1);
  }

  override destroy(): void {
    this.app.input.onPointerTap.remove(this.onTap);
    this.colliders?.destroy();
    super.destroy();
  }
}

const app = new Application({
  scenes: { TilemapNavigationScene },
  canvas: { width: WIDTH * TILE, height: HEIGHT * TILE, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
  clearColor: new Color(132, 198, 105),
});
await app.start(TilemapNavigationScene);
