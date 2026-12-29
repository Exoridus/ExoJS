import { Application, FixedResolutionCanvasSizing, Scene, type Seconds } from '@codexo/exojs';
import {
  NavigationActions,
  NavigationAgentComponent,
  NavigationConditions,
  NavigationPolicy,
  type PathEdge,
  WaypointGraph,
} from '@codexo/exojs/navigation/2d';
import { Container, Sprite, Texture } from '@codexo/exojs/rendering';
import { startExample } from '@examples/runtime';

// One graph and one timetable. Each courier owns a pass policy and its own crossing.
const route = [
  [196, 395],
  [375, 395],
  [480, 395],
  [800, 395],
  [905, 395],
  [1084, 395],
  [375, 196],
  [905, 196],
  [640, 196], // Keep the bridge closer than either jetty during a replan.
] as const;

const makeTrail = () => {
  const graph = new WaypointGraph();

  for (const [x, y] of route) {
    graph.addNode(x, y);
  }

  for (const [a, b] of [
    [0, 1],
    [1, 2],
    [3, 4],
    [4, 5],
    [1, 6],
    [6, 8],
    [8, 7],
    [7, 4],
  ] as const) {
    graph.connect(a, b);
  }

  graph.connect(2, 3, { cost: 250, traversal: { id: 'river', action: 'sail', requires: ['ticket'] } });

  return graph;
};

class OtterPost extends Scene {
  private readonly trail = makeTrail();
  private readonly river = new NavigationConditions();
  private readonly policies = [new NavigationPolicy({}, this.river), new NavigationPolicy({}, this.river)];

  private readonly runners: Sprite[] = [];
  private readonly agents: NavigationAgentComponent[] = [];
  private readonly goals = [5, 0];

  private readonly cards: Sprite[] = [];
  private readonly gate: Sprite[] = [];
  private readonly barriers: Sprite[] = [];
  private ticket = 0;
  private sailing = true;
  private expensive = false;
  private elapsed = 0;

  public override init(): void {
    this.addChild(new Sprite(this.track(paint(1280, 720, landscape))));
    const raft = this.track(paint(100, 58, boat));

    for (let index = 0; index < 2; index++) {
      const hull = new Sprite(raft).setAnchor(0.5);
      hull.visible = false;

      this.addChild(hull);
      const [x, y] = route[index === 0 ? 0 : 5];
      const node = new Container().setPosition(x, y);
      this.addChild(node);
      const runner = new Sprite(this.track(paint(76, 84, c => courier(c, colors[index]!)))).setAnchor(0.5, 0.84);
      node.addChild(runner);
      this.runners.push(runner);
      const actions = new NavigationActions<PathEdge>({
        sail(edge) {
          const [end] = route[edge.to]!;
          const origin = node.x;
          let travel = 0;
          hull.visible = true;

          return {
            step(dt) {
              travel = Math.min(1, travel + dt / 2.2);
              node.x = origin + (end - origin) * travel * travel * (3 - 2 * travel);
              hull.setPosition(node.x, node.y + 3);
              hull.visible = travel < 1;

              return travel >= 1 ? 'complete' : 'running';
            },
            cancel() {
              hull.visible = false;
            },
          };
        },
      });
      const speed = 138;
      const agent = node.addComponent(
        new NavigationAgentComponent({
          space: this.trail.withPolicy(this.policies[index]!, actions),
          movement: {
            maxSpeed: speed,
            move(direction, limit, dt) {
              const distance = Math.min(speed * dt, limit);
              node.x += direction.x * distance;
              node.y += direction.y * distance;
            },
            stop() {
              /* No persistent velocity. */
            },
          },
        }),
      );
      this.agents.push(agent);
    }

    for (const open of [false, true]) {
      for (let i = 0; i < 3; i++) {
        const card = new Sprite(this.track(paint(428, 110, c => controls(c, i, open)))).setPosition(i * 427, 610);
        this.addChild(card);
        this.cards.push(card);
      }

      this.gate.push(
        new Sprite(
          this.track(paint(214, 46, c => sign(c, open ? 'FERRY  •  OPEN' : 'FERRY  •  CLOSED', open ? '#103f4b' : '#9e4439'))),
        ).setPosition(533, 461),
      );
    }

    const chain = this.track(
      paint(44, 88, c => {
        box(c, 15, 2, 14, 84, 5, '#873a35');

        for (let i = 0; i < 5; i++) {
          box(c, 15, 6 + i * 16, 14, 8, 1, paper);
        }

        oval(c, 22, 44, 21, 21, paper);
        oval(c, 22, 44, 18, 18, '#d64c39');
        box(c, 10, 40, 24, 8, 3, paper);
      }),
    );

    for (const x of [485, 751]) {
      const barrier = new Sprite(chain).setPosition(x, 350);
      this.addChild(barrier);
      this.barriers.push(barrier);
    }

    for (const s of this.gate) {
      this.addChild(s);
    }

    this.updatePass();
    this.refresh();
    this.app.input.onPointerTap.add(this.tap);
  }

  private readonly tap = ({ x, y }: { x: number; y: number }): void => {
    if (y > 610 && x < 427) {
      this.ticket = 1 - this.ticket;
      this.updatePass();
    } else if ((y > 610 && x < 854) || (x > 464 && x < 816 && y > 326 && y < 520)) {
      this.sailing = !this.sailing;
    } else if (y > 610) {
      this.expensive = !this.expensive;
    } else {
      return;
    }

    this.refresh();
  };

  private updatePass(): void {
    this.policies.forEach((policy, i) => policy.configure({ capabilities: i === this.ticket ? ['ticket'] : [] }));
  }

  private refresh(): void {
    this.river.setAvailable('river', this.sailing);
    this.river.setCost('river', this.expensive ? 950 : 250);
    this.gate.forEach((s, i) => {
      s.visible = i === Number(this.sailing);
    });

    for (const barrier of this.barriers) {
      barrier.visible = !this.sailing;
    }

    const selection = [this.ticket === 1, this.sailing, this.expensive];
    this.cards.forEach((s, i) => {
      s.visible = selection[i % 3] === i >= 3;
    });
  }

  public override update(delta: Seconds): void {
    this.elapsed += delta;
    this.agents.forEach((agent, i) => {
      if (agent.status === 'idle' || agent.status === 'arrived') {
        if (agent.status === 'arrived') {
          this.goals[i] = 5 - this.goals[i]!;
        }

        const [x, y] = route[this.goals[i]!]!;
        agent.moveTo({ x, y });
      }

      const runner = this.runners[i]!;
      runner.y = Math.sin(this.elapsed * (agent.traversing ? 5 : 15) + i) * 3 - (agent.traversing ? 9 : 0);
      runner.rotation = Math.sin(this.elapsed * 11 + i) * 0.06;
    });
  }

  public override destroy(): void {
    this.app.input.onPointerTap.remove(this.tap);
    super.destroy();
  }
}

const colors = ['#ffad32', '#bc9aff'];
const ink = '#173b40';
const paper = '#fff1ca';
type Brush = CanvasRenderingContext2D;

// Paint static scenery once. The scene and its sprites own all movement.
const paint = (width: number, height: number, draw: (c: Brush) => void): Texture => {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  draw(canvas.getContext('2d')!);

  return new Texture(canvas, { generateMipMap: false });
};

const box = (c: Brush, x: number, y: number, w: number, h: number, r: number, color: string): void => {
  c.fillStyle = color;
  c.beginPath();
  c.roundRect(x, y, w, h, r);
  c.fill();
};

const oval = (c: Brush, x: number, y: number, w: number, h: number, color: string): void => {
  c.fillStyle = color;
  c.beginPath();
  c.ellipse(x, y, w, h, 0, 0, Math.PI * 2);
  c.fill();
};

const label = (c: Brush, text: string, x: number, y: number, size: number, color = paper): void => {
  c.textAlign = 'center';
  c.font = `bold ${size}px sans-serif`;
  c.fillStyle = color;
  c.fillText(text, x, y);
};

const sign = (c: Brush, text: string, color: string): void => {
  box(c, 0, 3, 214, 43, 22, '#18373e55');
  box(c, 0, 0, 214, 41, 21, color);
  label(c, text, 107, 27, 17);
};

const pine = (c: Brush, x: number, y: number, s: number): void => {
  c.save();
  c.translate(x, y);
  c.scale(s, s);
  oval(c, 6, 0, 29, 10, '#234c413d');
  box(c, -5, -22, 10, 26, 2, '#77483a');

  for (let i = 0; i < 3; i++) {
    const w = 35 - i * 6,
      base = -12 - i * 18;
    c.fillStyle = ['#23564d', '#2b7763', '#40926a'][i]!;
    c.beginPath();
    c.moveTo(-w, base);
    c.lineTo(0, base - 51);
    c.lineTo(w, base);
    c.quadraticCurveTo(0, base + 14, -w, base);
    c.fill();
    c.fillStyle = '#b9da7a66';
    c.beginPath();
    c.moveTo(-w, base);
    c.lineTo(0, base - 51);
    c.lineTo(-8, base - 6);
    c.fill();
  }

  c.restore();
};

const house = (c: Brush, x: number, y: number, color: string): void => {
  c.save();
  c.translate(x, y);
  oval(c, 10, 0, 106, 22, '#31453642');
  box(c, -80, -91, 160, 91, 5, '#995039');
  box(c, -76, -85, 152, 79, 6, '#ffe2a8');
  box(c, 34, -163, 26, 70, 3, '#994632');

  for (let i = 0; i < 6; i++) {
    box(c, -60 - i * 7, -149 + i * 13, 120 + i * 14, 22, 6, i === 5 ? '#673935' : color);
  }

  for (const j of [-52, 52]) {
    box(c, j - 15, -56, 30, 35, 3, ink);
    box(c, j - 11, -52, 22, 26, 1, '#ffb24d');
    box(c, j - 2, -52, 4, 26, 0, ink);
    box(c, j - 11, -42, 22, 4, 0, ink);
  }

  box(c, -21, -58, 42, 58, 8, ink);
  box(c, -15, -50, 30, 49, 5, '#985336');
  box(c, -8, -38, 16, 5, 1, ink);
  box(c, -41, -117, 82, 35, 7, ink);
  label(c, 'POST', 0, -93, 19);
  c.restore();
};

const landscape = (c: Brush): void => {
  let seed = 127;

  const random = () => {
    seed = (seed * 16807) % 2147483647;

    return seed / 2147483647;
  };

  box(c, 0, 0, 1280, 720, 0, '#239fa8');

  for (let i = 0; i < 230; i++) {
    box(c, 320 + random() * 620, random() * 614, 6 + random() * 40, 2 + random() * 4, 3, i % 3 ? '#7fe4cf77' : '#217f9688');
  }

  for (let side = 0; side < 2; side++) {
    c.save();

    if (side) {
      c.translate(1280, 0);
      c.scale(-1, 1);
    }

    for (const [i, color] of ['#66d6ba', '#b87244', '#f4c578', '#94c56b'].entries()) {
      c.fillStyle = color;
      c.beginPath();
      c.moveTo(0, 0);

      for (let y = 0; y <= 640; y += 4) {
        c.lineTo(501 - i * 18 + Math.sin(y * 0.026) * 17 + Math.sin(y * 0.054) * 9, y);
      }

      c.lineTo(0, 640);
      c.fill();
    }

    for (let i = 0; i < 540; i++) {
      const x = random() * 420,
        y = random() * 615;
      oval(c, x, y, 1 + random() * 5, 2, i % 8 ? '#66a76288' : '#fff4a8');
    }

    for (const [i, color] of ['#c19b57', '#f2d594'].entries()) {
      c.strokeStyle = color;
      c.lineWidth = 69 - i * 8;
      c.lineJoin = 'round';
      c.lineCap = 'round';
      c.beginPath();
      c.moveTo(196, 395);
      c.lineTo(375, 395);
      c.lineTo(375, 196);
      c.lineTo(460, 196);
      c.moveTo(375, 395);
      c.lineTo(442, 395);
      c.stroke();
    }

    for (const y of [65, 132, 180, 560, 632]) {
      for (let x = 0; x < (y === 180 ? 316 : 430); x += 45 + random() * 28) {
        pine(c, x, y + random() * 20, 0.68 + random() * 0.7);
      }
    }

    for (const [x, y] of [
      [30, 274],
      [66, 325],
      [15, 420],
      [90, 455],
      [316, 336],
      [324, 278],
      [290, 484],
    ] as const) {
      pine(c, x, y, 1);
    }

    c.restore();
  }

  house(c, 196, 354, '#da5939');
  house(c, 1084, 354, '#6263a4');

  // Plank bridge with a solid shadow and two short jetties.
  for (const [x, y, n] of [
    [433, 196, 23],
    [422, 395, 5],
    [768, 395, 5],
  ] as const) {
    box(c, x - 4, y - 31, 18 * n + 8, 78, 6, '#16394177');

    for (let i = 0; i < n; i++) {
      box(c, x + i * 18, y - 34, 17, 68, 2, i % 2 ? '#bb6941' : '#d2844c');
      box(c, x + i * 18, y - 34, 17, 6, 2, '#ffa961');
    }

    for (const d of [-33, 31]) {
      box(c, x - 6, y + d, 18 * n + 12, 6, 3, '#783e2f');

      for (let i = 0; i <= n; i += n === 5 ? 5 : 1) {
        if (n > 5 && i % 4 && i !== n) {
          continue;
        }

        oval(c, x + i * 18, y + d, 8, 9, '#7c3e30');
        oval(c, x + i * 18, y + d - 5, 8, 6, '#ffd181');
      }
    }
  }

  box(c, 480, 252, 320, 36, 18, '#143f46');
  label(c, 'NORTH BRIDGE   /   FREE', 640, 276, 16);
  box(c, 456, 18, 368, 73, 28, ink);
  label(c, 'Otter Post', 640, 65, 37);

  for (let i = 0; i < 7; i++) {
    const x = i % 2 ? 730 + random() * 35 : 515 + random() * 48;
    const y = 520 + random() * 65;
    oval(c, x, y, 14, 7, '#336e6577');
    oval(c, x - 2, y - 3, 12, 6, '#afdb62');
  }
};

const boat = (c: Brush): void => {
  oval(c, 50, 37, 48, 16, '#14546e88');
  box(c, 2, 9, 96, 35, 17, '#7a3928');
  box(c, 2, 5, 96, 32, 16, '#fdf1c4');
  box(c, 8, 8, 84, 20, 10, '#b7794c');
  box(c, 6, 26, 88, 7, 4, '#e57432');
};

const courier = (c: Brush, color: string): void => {
  oval(c, 38, 72, 29, 8, '#39332d50');
  oval(c, 38, 54, 22, 21, '#5f372c');
  box(c, 22, 49, 32, 20, 4, color);

  for (const x of [19, 57]) {
    oval(c, x, 25, 11, 11, '#693932');
  }

  oval(c, 38, 34, 29, 23, '#703e2e');
  oval(c, 38, 33, 25, 20, '#b96636');

  for (const x of [27, 49]) {
    oval(c, x, 31, 4, 5, ink);
    oval(c, x - 1, 29, 1.5, 1.5, 'white');
    oval(c, x === 27 ? 32 : 44, 42, 9, 7, '#ffe6aa');
  }

  oval(c, 38, 38, 5, 4, ink);
  box(c, 21, 5, 34, 16, 7, color);
  box(c, 15, 14, 46, 6, 3, color);
  box(c, 26, 52, 24, 14, 2, '#fff5cd');
  c.strokeStyle = '#ba623d';
  c.lineWidth = 2;
  c.beginPath();
  c.moveTo(27, 53);
  c.lineTo(38, 60);
  c.lineTo(49, 53);
  c.stroke();
};

const controls = (c: Brush, index: number, on: boolean): void => {
  box(c, 0, 0, 428, 110, 0, ink);
  box(c, 14, 15, 398, 80, 20, '#285359');
  const accent = index === 0 ? colors[Number(on)]! : '#91dec5';
  const action = ['SWAP PASS', 'TOGGLE FERRY', 'CHANGE FARE'][index]!;
  const value = [
    on ? 'Violet has the pass' : 'Gold has the pass',
    on ? 'Boarding open' : 'Boarding closed',
    on ? 'High fare  /  950' : 'Low fare  /  250',
  ][index]!;
  label(c, action, 195, 46, 16, accent);
  label(c, value, 195, 76, 23);
  oval(c, 367, 55, 18, 18, accent);
  label(c, '↔', 367, 61, 20, ink);
};

const app = new Application({
  scenes: { OtterPost },
  canvas: { width: 1280, height: 720, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
});
await startExample(app, () => app.start(OtterPost));
