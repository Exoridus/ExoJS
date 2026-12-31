import { Application, Color, FixedResolutionCanvasSizing, type Seconds } from '@codexo/exojs';
import { Vector3, type Vector3Like } from '@codexo/exojs/math';
import {
  bakeNavigation3D,
  NavigationAgent3D,
  NavigationMesh3D,
  type NavigationPath3D,
  NavigationQuery3D,
  type NavigationSurface3D,
} from '@codexo/exojs/navigation';
import {
  createBox3D,
  createCylinder3D,
  createSphere3D,
  LitMaterial3D,
  Node3D,
  type SpatialPickOptions,
  type SpatialPickResult,
  UnlitMaterial3D,
} from '@codexo/exojs/rendering/3d';
import { startExample } from '@examples/runtime';
import { spatialBackend, SpatialShowcaseScene } from '@examples/spatial-showcase';

const v = (x: number, y: number, z: number) => new Vector3(x, y, z);
const launch = v(4, 2.4, -2),
  landing = v(0, 0, 2);
const stops = [v(-6, 0, 4), launch, landing, v(0, 0, -6), v(6, 0, 4), v(-6, 2.4, -2)];

class HarborMail extends SpatialShowcaseScene {
  protected override readonly heading = 'Harbor Mail';
  protected override readonly subtitle = 'Click a deck to send the gold courier. The downhill cable is one-way.';
  protected override readonly instructions = 'Right-drag orbit   ·   Wheel zoom   ·   Routes shows the mesh';
  protected override readonly pickOptions: SpatialPickOptions = { mode: 'triangles', filter: node => node.name === 'Deck' };
  private readonly cube = this.geometry(createBox3D());
  private readonly drum = this.geometry(createCylinder3D(1, 1, 1, 12));
  private readonly cone = this.geometry(createCylinder3D(1, 0.04, 1, 9));
  private readonly ball = this.geometry(createSphere3D(1, 12, 8));
  private readonly paint = new Map<number, LitMaterial3D>();
  private readonly decks: NavigationSurface3D[] = [];
  private readonly overlay = new Node3D();
  private readonly pathLayer = new Node3D();
  private readonly gate = new Node3D();
  private readonly flag = new Node3D();
  private readonly couriers: Array<{ agent: NavigationAgent3D; feet: Vector3; body: Node3D; stop: number }> = [];
  private graph!: NavigationMesh3D;
  private patrol = true;
  private closing = false;
  private drawn: NavigationPath3D | null = null;
  private accumulator = 0;

  private solid(
    color: number,
    x: number,
    y: number,
    z: number,
    w: number,
    h: number,
    d: number,
    parent = this.spatialRoot,
    shape = this.cube,
  ) {
    let material = this.paint.get(color);

    if (!material) {
      material = this.material(new LitMaterial3D({ color, specular: 0.22, emissive: 0.09 }));
      this.paint.set(color, material);
    }

    return this.mesh(shape, material, x, y, z, parent).setScale(w, h, d);
  }

  private line(a: Vector3Like, b: Vector3Like, color: number, width: number, parent = this.spatialRoot) {
    const x = b.x - a.x,
      y = b.y - a.y,
      z = b.z - a.z;
    this.solid(color, (a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2, width, width, Math.hypot(x, y, z), parent).setRotationEuler(
      Math.atan2(x, z),
      -Math.atan2(y, Math.hypot(x, z)),
    );
  }

  // The rendered top face and the bake share exactly the same world coordinates.
  private deck(x: number, z: number, back: number, front = back, length = 2) {
    this.decks.push({ vertices: [v(x - 1, back, z), v(x + 1, back, z), v(x + 1, front, z + length), v(x - 1, front, z + length)] });
    const angle = Math.atan2(back - front, length),
      depth = Math.hypot(back - front, length);
    const tone = back === 0 && front === 0 ? 0xd4b088 : 0xe69651;
    this.solid(tone, x, (back + front) / 2 - 0.1 * Math.cos(angle), z + length / 2 - 0.1 * Math.sin(angle), 2, 0.2, depth).setRotationEuler(
      0,
      angle,
    ).name = 'Deck';

    for (let i = 0; i < Math.round(length * 2.5); i++) {
      const t = i / Math.round(length * 2.5);
      this.solid(0x986039, x, back + (front - back) * t + 0.002, z + length * t, 2, 0.006, 0.018).setRotationEuler(0, angle);
    }

    if (length === 2) {
      this.solid(0x503b38, x, back - 0.28, z + 1, 1.98, 0.21, 1.92);

      for (const side of [-0.88, 0.88]) {
        if (back > 0 && x === 0) {
          continue;
        }

        this.solid(0x384554, x + side, (back - 1.8) / 2, z + 0.16, 0.115, back + 1.4, 0.115, this.spatialRoot, this.drum);
      }
    }
  }

  private island(x: number, z: number, r: number) {
    this.solid(0x446876, x, -1.3, z, r, 1.7, r, this.spatialRoot, this.drum);
    this.solid(0x75af73, x, -0.43, z, r, 0.2, r, this.spatialRoot, this.drum);

    for (const dir of [-1, 1]) {
      const px = x + dir * r * 0.36;
      this.solid(0x493934, px, 0.12, z, 0.16, 1, 0.16);

      for (let i = 0; i < 3; i++) {
        const radius = ((0.8 - 0.16 * i) * r) / 1.5;
        this.solid(i === 2 ? 0x64bf88 : 0x167965, px, 0.7 + i * 0.5, z, radius, 1.45, radius, this.spatialRoot, this.cone);
      }
    }
  }

  protected override buildWorld(): void {
    this.distance = 24;
    this.pitch = 0.68;
    this.yaw = -0.42;
    this.targetY = 0.45;
    this.atmosphere.fogStart = 27;
    this.atmosphere.fogEnd = 51;
    this.atmosphere.shadowExtent = 13;
    this.atmosphere.ambientIntensity = 0.83;
    this.view.clear = new Color(0x173b50);
    this.solid(0x12627a, 0, -1.65, 0, 100, 0.1, 100);

    for (let i = 0; i < 110; i++) {
      this.solid(i % 3 ? 0x268798 : 0x56bcb6, ((i * 7.31) % 32) - 16, -1.59, ((i * 3.13) % 24) - 12, 0.28 + (i % 6) * 0.14, 0.012, 0.045);
    }

    for (const [x, z, r] of [
      [-9, 1, 1.5],
      [9, -4, 1.85],
      [-4, -7, 1.7],
      [6.8, 7.1, 1.15],
      [-11, -6, 2.3],
      [11, 4, 1.7],
    ]) {
      this.island(x, z, r);
    }

    for (let x = -6; x <= 6; x += 2) {
      this.deck(x, -3, 2.4);

      if (x !== 2) {
        this.deck(x, 3, 0);
      }

      if (x >= 0 && x <= 4) {
        this.deck(x, 5, 0);
      }

      this.solid(0x34445b, x, 2.74, -2.94, 0.105, 0.76, 0.105);
      this.solid(0xffdf8f, x, 3.15, -2.94, 0.11, 0.13, 0.11, this.spatialRoot, this.drum);
    }

    this.solid(0x9d4432, 0, 2.96, -2.94, 12, 0.09, 0.09);
    this.deck(-6, -1, 2.4, 0, 4);

    for (const x of [-6.95, -5.05]) {
      this.line(v(x, 2.47, -1), v(x, 0.07, 3), 0xa64634, 0.11);
    }

    for (let i = 0; i < 10; i++) {
      const z = (i * 4 - 10) / 10;
      this.deck(6, z, (9 - i) * 0.24, (9 - i) * 0.24, (i * 4 - 6) / 10 - z);
    }

    for (let z = -7; z < 3; z += 2) {
      this.deck(0, z, 0);
    }

    for (const x of [-2, 2]) {
      this.deck(x, -7, 0);
    }

    // Freight occupies an entire bay. The lower boardwalk wraps around it.
    this.solid(0x6a4839, 2, -0.3, 4, 2, 0.54, 2);

    for (const x of [1.55, 2.45]) {
      this.solid(0xc56530, x, 0.46, 4, 0.86, 0.94, 1.74);

      for (const z of [3.4, 4.6]) {
        this.solid(0x57352c, x, 0.47, z, 0.89, 0.97, 0.09);
      }
    }

    for (const x of [-6.9, 6.9]) {
      this.solid(0x34445b, x, 0.25, 4.86, 0.115, 0.7, 0.115, this.spatialRoot, this.drum);
      this.solid(0xffc540, x, 0.68, 4.86, 0.14, 0.2, 0.14, this.spatialRoot, this.drum);
    }

    // Striped lighthouse and copper cap.
    for (let i = 0; i < 5; i++) {
      const r = 0.88 - i * 0.065;
      this.solid(i % 2 ? 0xc93c2e : 0xffe6bf, -4.6, i * 0.88, -4.65, r, 0.89, r, this.spatialRoot, this.drum);
    }

    this.solid(0x446876, -4.6, -0.99, -4.65, 1.18, 1.28, 1.18, this.spatialRoot, this.drum);
    this.solid(0x243849, -4.6, 4.03, -4.65, 0.92, 0.2, 0.92, this.spatialRoot, this.drum);
    this.mesh(this.drum, this.material(new UnlitMaterial3D({ color: 0xffdf79 })), -4.6, 4.54, -4.65).setScale(0.52, 0.9, 0.52);
    this.solid(0xcf4334, -4.6, 5.25, -4.65, 0.92, 0.74, 0.92, this.spatialRoot, this.cone);

    for (const p of [launch, landing]) {
      this.solid(0xed5935, p.x + 0.48, p.y + 0.86, p.z, 0.12, 1.82, 0.12);
      this.solid(0xffb52b, p.x, p.y + 1.76, p.z, 1.16, 0.15, 0.19);
    }

    this.line(v(4, 4.13, -2), v(0, 1.73, 2), 0x212839, 0.045);
    this.spatialRoot.addChild(this.gate, this.overlay, this.flag);
    this.overlay.addChild(this.pathLayer);
    this.overlay.visible = this.gate.visible = false;
    this.solid(0xc83424, 0, 2.86, -2, 0.16, 0.85, 1.95, this.gate);

    for (const z of [-2.7, -2, -1.3]) {
      this.solid(0xffede0, 0, 2.86, z, 0.17, 0.88, 0.26, this.gate).setRotationEuler(0, 0.38);
    }

    this.solid(0xffc435, 0, 0.03, 0, 0.39, 0.06, 0.39, this.flag, this.drum);
    this.solid(0x422c2a, 0, 0.5, 0, 0.045, 1, 0.045, this.flag);
    this.solid(0xffc435, 0.23, 0.85, 0, 0.46, 0.3, 0.05, this.flag);

    const data = bakeNavigation3D(this.decks, { radius: 0.31, height: 1.35, maxSlope: 0.65, stepHeight: 0.25 }, [
      { id: 'express', kind: 'zipline', from: launch, to: landing },
    ]);
    this.graph = new NavigationMesh3D(data);
    const query = new NavigationQuery3D(this.graph);

    for (const { vertices } of this.graph.polygons) {
      vertices.forEach((a, i) => {
        const b = vertices[(i + 1) % vertices.length];
        this.line(v(a.x, a.y + 0.035, a.z), v(b.x, b.y + 0.035, b.z), 0x34ffe3, 0.032, this.overlay);
      });
    }

    for (const [i, tint] of [0xffb819, 0x04e3dd, 0xf35685].entries()) {
      const feet = new Vector3().copy(stops[i * 2]);
      const body = new Node3D();
      this.spatialRoot.addChild(body);
      this.solid(0x223342, 0, 0.28, 0, 0.23, 0.25, 0.23, body, this.drum);
      this.solid(tint, 0, 0.57, 0, 0.32, 0.47, 0.32, body, this.drum);
      this.solid(0x152536, 0, 0.9, 0, 0.36, 0.31, 0.36, body, this.drum);
      this.solid(tint, 0, 1.04, 0, 0.37, 0.21, 0.37, body, this.ball);

      for (const side of [-1, 1]) {
        this.solid(0xfafae9, side * 0.12, 0.91, 0.34, 0.048, 0.064, 0.04, body, this.ball);
        this.solid(0xffedc4, side * 0.36, 0.6, 0, 0.09, 0.15, 0.1, body, this.ball);
      }

      const agent = new NavigationAgent3D(
        query,
        {
          feet,
          move(delta) {
            feet.add(delta);

            if (Math.hypot(delta.x, delta.z) > 0.001) {
              body.setRotationEuler(Math.atan2(delta.x, delta.z));
            }
          },
        },
        {
          speed: 2.6 - i * 0.21,
          traverse(link, seconds) {
            const delta = new Vector3().copy(link.to).subtract(feet);
            body.setRotationEuler(Math.atan2(delta.x, delta.z));
            const t = Math.min(1, (seconds * 4.5) / delta.length);
            feet.addScaledVector(delta, t);

            return t === 1 ? 'complete' : 'running';
          },
        },
      );
      this.couriers.push({ feet, agent, body, stop: i * 2 });
    }

    this.command('Patrol', 725, () => {
      this.patrol = true;
    });
    this.command('Routes', 829, () => {
      this.overlay.visible = !this.overlay.visible;
    });
    this.command('Barrier', 933, () => {
      this.closing = !this.closing;
    });
  }

  protected override onPick(hit: SpatialPickResult | null): void {
    if (!hit || this.couriers[0].agent.status === 'traversing') {
      return;
    }

    const goal = this.graph.project(hit.point, 0.5);

    if (!goal) {
      return;
    }

    this.patrol = false;
    this.send(goal.position);
  }

  private send(p: Vector3Like): void {
    this.flag.setPosition(p.x, p.y, p.z);
    this.couriers[0].agent.setDestination(p);
  }

  protected override stepWorld(delta: number): void {
    this.accumulator += delta;
    const dt = 1 / 60;

    while (this.accumulator >= dt) {
      this.accumulator -= dt;

      if (
        this.closing !== this.gate.visible &&
        (!this.closing || !this.couriers.some(({ feet }) => Math.abs(feet.x) < 1.4 && feet.y > 2))
      ) {
        this.gate.visible = this.closing;
        this.graph.setBlocker('barrier', this.gate.visible ? { min: v(-0.1, 2.4, -3), max: v(0.1, 3.3, -1) } : null);
      }

      let budget = 2;

      for (const [i, c] of this.couriers.entries()) {
        const { agent, feet, body } = c;

        if ((i || this.patrol) && (agent.status === 'idle' || agent.status === 'arrived')) {
          c.stop = (c.stop + 1) % stops.length;

          if (i) {
            agent.setDestination(stops[c.stop]);
          } else {
            this.send(stops[c.stop]);
          }
        }

        if (agent.status === 'pending' && budget > 0) {
          agent.plan(256);
          budget--;
        }

        agent.step(dt);
        body.setPosition(feet.x, feet.y + 0.045 * Math.sin(this.elapsed * 9 + i), feet.z);
      }
    }

    const route = this.couriers[0].agent.path;

    if (this.drawn !== route) {
      for (const child of [...this.pathLayer.children]) {
        child.destroy();
      }

      this.drawn = route;
      route?.points.forEach(({ position: b }, i) => {
        if (!i) {
          return;
        }

        const a = route.points[i - 1].position;
        this.line(v(a.x, a.y + 0.11, a.z), v(b.x, b.y + 0.11, b.z), 0xffda28, 0.085, this.pathLayer);
      });
    }
  }

  public override update(delta: Seconds): void {
    super.update(delta);
    const gold = this.couriers[0].agent;
    this.status.text = `Gold   /   ${this.patrol ? 'Patrol' : 'Dispatch'}   /   ${gold.status}      ·      ${gold.path?.corridor.length ?? 0} polygons      ·      Bridge ${this.gate.visible ? 'closed' : this.closing ? 'waiting for clearance' : 'open'}`;
  }
}
export const app = new Application({
  backend: { type: spatialBackend() },
  scenes: { HarborMail },
  canvas: { width: 1280, height: 720, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
  clearColor: Color.black,
});
await startExample(app, () => app.start(HarborMail));
