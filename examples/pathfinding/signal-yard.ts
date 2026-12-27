import {
  Application,
  Color,
  Container,
  FixedResolutionCanvasSizing,
  Graphics,
  type PointLike,
  type RenderingContext,
  Scene,
  type Seconds,
  Vector,
} from '@codexo/exojs';
import { type CrowdAgent, FlowFieldCache, GridSpace, NavigationCrowd, Pathfinder, type PathResult } from '@codexo/exojs/pathfinding';
import { choice, demoPanel, startExample } from '@examples/runtime';

// Signal Yard. Three fleets share a freight terminal. Switch the central lock
// while they are moving, or replay the same launch with individual A* routes.
const CELL = 16;
const WIDTH = 80;
const HEIGHT = 36;
const GATE = 39;
const DOCKS = [5, 18, 30];
const SIGNALS = [0x58fbe1, 0xffbc53, 0xff759b];
const BLOCKS = [
  [20, 0, 3, 10],
  [20, 15, 3, 6],
  [20, 26, 3, 10],
  [29, 8, 4, 4],
  [29, 24, 4, 4],
  [39, 4, 2, 11],
  [39, 21, 2, 11],
  [49, 0, 3, 8],
  [49, 13, 3, 10],
  [49, 28, 3, 8],
  [59, 7, 5, 6],
  [59, 23, 5, 6],
] as const;
const center = (n: number): number => (n + 0.5) * CELL;

class Courier {
  public readonly agent: CrowdAgent;
  public route: PathResult | undefined;
  public cursor = 0;
  public angle = 0;

  public constructor(
    crowd: NavigationCrowd,
    public x: number,
    public y: number,
    public readonly fleet: number,
    public readonly maxSpeed: number,
  ) {
    this.agent = crowd.add(this, this, { radius: 3.3, separation: 0.6, avoidance: 0.12 });
  }

  public move(direction: Readonly<PointLike>, distance: number): void {
    this.x += direction.x * distance;
    this.y += direction.y * distance;
    this.angle = (Math.atan2(direction.y, direction.x) * 180) / Math.PI;
  }

  public stop(): void {
    // Direct displacement has no velocity to cancel.
  }
}

class Yard {
  public readonly grid = GridSpace.from(
    WIDTH,
    HEIGHT,
    (x, y) => (BLOCKS.some(([left, top, w, h]) => x >= left && x < left + w && y >= top && y < top + h) ? 0 : 1),
    { cellSize: CELL },
  );
  public readonly crowd = new NavigationCrowd(this.grid);
  public readonly couriers: Courier[] = [];
  public closed = false;
  public delivered = 0;
  public searches = 0;
  private readonly cache = new FlowFieldCache(this.grid);
  private readonly goals = DOCKS.map(y => this.grid.nodeAt(76, y));
  private readonly fields;
  private readonly finder = new Pathfinder();
  private readonly target = new Vector();
  private launch = 0;

  public constructor(
    count: number,
    public readonly shared: boolean,
  ) {
    this.fields = shared ? this.goals.map(goal => this.cache.get(goal)) : [];
    // A repeatable permutation spreads the same starts across both planners.
    const cells: number[] = [];

    for (let i = 0; i < 72 * 34; i++) {
      const n = (i * 977) % (72 * 34);
      const node = this.grid.nodeAt(n % 72, 1 + Math.floor(n / 72));

      if (this.grid.costAt(this.grid.nodeX(node), this.grid.nodeY(node)) && Math.abs((n % 72) - GATE) > 2) {
        cells.push(node);
      }
    }

    for (let i = 0; i < count; i++) {
      const n = cells[i]!;
      this.couriers.push(new Courier(this.crowd, center(this.grid.nodeX(n)), center(this.grid.nodeY(n)), i % 3, 86 + ((i * 17) % 27)));
    }
  }

  public switchGate(): void {
    this.closed = !this.closed;

    // Drain occupied tiles at high cost before making the lock solid.
    for (let y = 15; y < 21; y++) {
      for (let x = GATE; x < GATE + 2; x++) {
        this.grid.setCost(x, y, this.closed ? 40 : 1);
      }
    }
  }

  public tick(step: Seconds): void {
    if (this.closed && this.grid.costAt(GATE, 15) > 0 && !this.couriers.some(inGate)) {
      for (let y = 15; y < 21; y++) {
        for (let x = GATE; x < GATE + 2; x++) {
          this.grid.setCost(x, y, 0);
        }
      }
    }

    if (this.shared) {
      for (const field of this.fields) {
        field.advance(1024);
      }
    }

    let allowance = 16;

    for (const c of this.couriers) {
      if (Math.hypot(c.x - center(76), c.y - center(DOCKS[c.fleet]!)) < CELL * 1.6) {
        this.delivered++;
        this.launch = (this.launch + 13) % 34;
        c.x = center(0);
        c.y = center(1 + this.launch);
        c.cursor = 0;
        c.route = undefined;
      }

      if (this.shared) {
        if (this.fields[c.fleet]!.targetAt(c.x, c.y, this.target)) {
          c.agent.seek(this.target.x, this.target.y);
        } else {
          c.agent.stop();
        }

        continue;
      }

      // Same crowd, speed, guard and waypoint rule. Only global planning changes.
      const here = this.grid.pointToNode(c.x, c.y);

      if (c.route?.revision !== this.grid.revision) {
        if (allowance === 0) {
          c.agent.stop();
          continue;
        }

        allowance--;
        this.searches++;
        c.route = this.finder.findPath(this.grid, here, this.goals[c.fleet]!);
        c.cursor = 1;
      }

      const route = c.route.nodes;

      if (route[c.cursor] === here) {
        c.cursor++;
      }

      const next = route[c.cursor];

      if (next === undefined) {
        c.agent.stop();
      } else {
        this.grid.nodeToPoint(next, this.target);
        c.agent.seek(this.target.x, this.target.y);
      }
    }

    this.crowd.fixedUpdate(step);
  }
}

const inGate = (c: Courier): boolean => Math.abs(c.x - center(39.5)) < CELL + 4 && Math.abs(c.y - center(17.5)) < 3 * CELL + 4;

// Build the static floor and the drone meshes only once per launch.
const floor = (): Graphics => {
  const g = new Graphics();
  g.fillColor = new Color(0x0d1b2b);
  g.drawRectangle(0, 0, 1280, 576);
  g.lineColor = new Color(0x1b2e43);
  g.lineWidth = 1;

  for (let i = 0; i < 1280; i += 32) {
    g.drawLine(i, 0, i, 576);
  }

  for (let i = 0; i <= 576; i += 32) {
    g.drawLine(0, i, 1280, i);
  }

  // Launch rail and recessed hazard markings around each lock.
  for (let i = 0; i < HEIGHT; i++) {
    g.fillColor = new Color(SIGNALS[i % 3]!, 0.6);
    g.drawRectangle(0, i * CELL + 2, 4, 12);
  }

  g.lineColor = new Color(0x2d455f);

  for (const x of [18, 25, 37, 43, 47, 54]) {
    for (let y = 8; y < 576; y += 24) {
      g.drawLine(x * CELL, y, x * CELL, y + 10);
    }
  }

  for (const [x, y, w, h] of BLOCKS) {
    const l = x * CELL,
      t = y * CELL,
      width = w * CELL,
      height = h * CELL;
    g.fillColor = new Color(0x060e1a);
    g.drawRoundedRectangle(l - 2, t + 3, width + 4, height + 3, 6);
    g.fillColor = new Color(0x405775);
    g.drawRoundedRectangle(l, t, width, height, 5);
    g.fillColor = new Color(0x263c56);
    g.drawRoundedRectangle(l + 2, t + 3, width - 4, height - 8, 4);
    g.fillColor = new Color(0x172b43);

    for (let k = 12; k < height - 10; k += 8) {
      g.drawRectangle(l + 9, t + k, width - 18, 3);
    }

    g.fillColor = new Color(0x89a6c2);
    g.drawRectangle(l + 6, t + 3, width - 12, 2);
  }

  for (let i = 0; i < 3; i++) {
    const y = center(DOCKS[i]!);
    g.fillColor = new Color(SIGNALS[i]!, 0.13);
    g.drawCircle(center(76), y, 46);
    g.fillColor = new Color(SIGNALS[i]!);
    g.drawCircle(center(76), y, 9);

    for (let j = 0; j <= i; j++) {
      g.drawRectangle(1263, y - 3 - i * 5 + j * 10, 12, 5);
    }

    g.lineColor = new Color(SIGNALS[i]!, 0.32);
    g.lineWidth = 3;

    for (let x = 1090; x < 1170; x += 23) {
      g.drawLine(x, y - 8, x + 8, y).drawLine(x + 8, y, x, y + 8);
    }
  }

  return g;
};

class SignalYard extends Scene {
  private readonly world = new Container();
  private readonly fleet = new Container();
  private readonly locks = new Graphics();
  private readonly markers: Graphics[] = [];
  private readonly drones: Graphics[] = [];
  private yard!: Yard;
  private panel?: ReturnType<typeof demoPanel>;
  private clock = 0;
  private elapsed = 0;
  private samples = 0;
  private readonly openGate = new Color(0x55ffcb);
  private readonly shutGate = new Color(0xff8261);
  private readonly openFill = new Color(0x34eaba, 0.14);
  private readonly shutFill = new Color(0xff6147, 0.55);
  private reset = true;

  public override init(): void {
    this.world.addChild(floor(), this.locks, this.fleet);
    DOCKS.forEach((y, i) => {
      const ring = new Graphics();
      ring.setPosition(center(76), center(y));
      ring.lineColor = new Color(SIGNALS[i]!);
      ring.lineWidth = 3;

      for (let k = 0; k < 3; k++) {
        ring.drawArc(0, 0, 31, k * 2.094, k * 2.094 + 1.6);
      }

      this.markers.push(ring);
      this.world.addChild(ring);
    });
    this.panel = demoPanel({
      scene: this,
      layout: 'bar',
      controls: {
        planner: choice('Planner', ['Shared fields', 'Individual A*']),
        count: choice('Couriers', ['100', '500', '1000'], '500'),
      },
      actions: {
        'Switch gate': () => this.yard.switchGate(),
        Replay: () => {
          this.reset = true;
        },
      },
      onChange: () => {
        this.reset = true;
      },
    });
    this.restart();
  }

  private restart(): void {
    const values = this.panel!.values;
    this.yard?.crowd.destroy();
    this.yard = new Yard(Number(values['count']), values['planner'] === 'Shared fields');
    this.fleet.removeChildren();

    for (const drone of this.drones) {
      drone.destroy();
    }

    this.drones.length = 0;

    for (const c of this.yard.couriers) {
      const drone = new Graphics();
      const signal = SIGNALS[c.fleet]!;
      drone.fillColor = new Color(signal, 0.2);
      drone.drawPolygon([-17, 0, -1, -3, -1, 3]);
      drone.fillColor = new Color(signal);
      drone.drawPolygon([5, 0, -3, 3.8, -1.5, 0, -3, -3.8]);
      drone.fillColor = new Color(0xffffff);
      drone.drawRectangle(0, -1, 2, 2);
      this.drones.push(drone);
      this.fleet.addChild(drone);
    }

    this.samples = 0;
    this.elapsed = 0;
    this.panel!.status('Launching couriers');
    this.reset = false;
    this.clock = 0;
  }

  public override fixedUpdate(step: Seconds): void {
    if (this.reset) {
      this.restart();
    }

    const start = performance.now();
    this.yard.tick(step);
    this.elapsed += performance.now() - start;

    if (++this.samples === 30) {
      const yard = this.yard;
      const planner = yard.shared ? '3 fields' : `${yard.searches} A* queries`;
      let gate = 'open';

      if (yard.closed) {
        gate = yard.grid.costAt(GATE, 15) > 0 ? 'draining' : 'shut';
      }

      this.panel!.status(
        `${planner}  ·  ${yard.delivered} delivered  ·  Gate ${gate}  ·  ${(this.elapsed / this.samples).toFixed(2)} ms/step`,
      );
      this.samples = 0;
      this.elapsed = 0;
    }

    this.clock += step;
  }

  public override update(): void {
    const fit = this.panel!.fit(this.app, this.app.canvas as HTMLCanvasElement);
    const height = fit.contentHeight * fit.scale;
    const scale = Math.min(1, height / 576);
    this.world.setScale(scale).setPosition((1280 - 1280 * scale) / 2, (height - 576 * scale) / 2);
    const yard = this.yard;

    for (let i = 0; i < this.drones.length; i++) {
      const c = yard.couriers[i]!;
      const drone = this.drones[i]!;
      drone.setPosition(c.x, c.y);
      drone.rotation = c.angle;
    }

    for (const ring of this.markers) {
      ring.rotation = this.clock * 75;
    }

    this.locks.clear();
    this.locks.fillColor = yard.closed ? this.shutFill : this.openFill;
    this.locks.drawRectangle(GATE * CELL, 240, 32, 96);
    this.locks.lineColor = yard.closed ? this.shutGate : this.openGate;
    this.locks.lineWidth = 2;

    for (let i = 0; i < 6; i++) {
      this.locks.drawLine(626, 254 + i * 16, 654, 242 + i * 16);
    }
  }

  public override draw(context: RenderingContext): void {
    context.render(this.world);
  }

  public override destroy(): void {
    this.panel?.dispose();
    this.yard?.crowd.destroy();
    this.world.destroy();
    super.destroy();
  }
}

const app = new Application({
  scenes: { SignalYard },
  canvas: { width: 1280, height: 720, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
  clearColor: new Color(0x08121e),
});
await startExample(app, () => app.start(SignalYard));
