import { Application, Color, FixedResolutionCanvasSizing, type Seconds } from '@codexo/exojs';
import {
  BoxShape3D,
  Cloth3D,
  type ConvexHull3D,
  createConvexHull3D,
  Fracture3D,
  type FragmentGroup,
  PhysicsBinding3D,
  PhysicsBody3D,
  PhysicsWorld3D,
} from '@codexo/exojs/physics/3d';
import { createBox3D, Geometry3D, LitMaterial3D, type Mesh3D } from '@codexo/exojs/spatial';
import { startExample } from '@examples/runtime';
import { spatialBackend, SpatialShowcaseScene } from '@examples/spatial-showcase';

const v = (x = 0, y = 0, z = 0) => ({ x, y, z });
const ring = Array.from({ length: 6 }, (_, i) => v(Math.cos((i * Math.PI) / 3) * 1.5, 0, Math.sin((i * Math.PI) / 3) * 1.5));
const stone = createConvexHull3D([...ring, v(0, 2.25), v(0, -1.7)]);
const plan = new Fracture3D(
  stone,
  [v(1, 0.2, 0), v(-0.2, 1, 0.35), v(0.1, -0.25, 1)].map(normal => ({ point: v(), normal })),
);

// Fan the actual hull faces, including cut surfaces. Split vertices preserve hard normals.
const facets = (shape: ConvexHull3D): Geometry3D => {
  const data: number[] = [],
    triangles: number[] = [];

  for (const { normal: n, indices } of shape.faces) {
    const base = data.length / 12;

    for (const i of indices) {
      const p = shape.vertices[i]!;
      data.push(p.x, p.y, p.z, n.x, n.y, n.z, 0, 0, 1, 1, 1, 1);
    }

    for (let i = 2; i < indices.length; i++) {
      triangles.push(base, base + i - 1, base + i);
    }
  }

  return new Geometry3D(Float32Array.from(data), Uint16Array.from(triangles));
};

const columns = 33,
  rows = 25;
class WindShrine extends SpatialShowcaseScene {
  protected override readonly heading = 'Wind Shrine';
  protected override readonly subtitle = 'Send a gust through the sail. Shatter the suspended jade and watch the cut faces land.';
  protected override readonly instructions = 'Right-drag to orbit   ·   Scroll to zoom';
  private readonly world = this.track(new PhysicsWorld3D());
  private readonly cloth = this.track(
    new Cloth3D({
      columns,
      rows,
      width: 4.8,
      height: 3.6,
      origin: v(-5.3, 5.1, 0),
      pins: [0, 8, 16, 24, 32],
      tether: 1.02,
      bend: 0.03,
      damping: 2,
    }),
  );
  private banner!: Geometry3D;
  private intact!: Mesh3D;
  private parent!: PhysicsBody3D;
  private readonly pieces: Mesh3D[] = [];
  private readonly bindings: PhysicsBinding3D[] = [];
  private group?: FragmentGroup<PhysicsBody3D>;
  private gust = 0;
  private time = 0;

  protected override buildWorld(): void {
    this.distance = 12.8;
    this.minimumDistance = 8;
    this.targetY = 2.7;
    this.pitch = 0.24;
    this.yaw = 0.22;
    this.view.clear = new Color(0x18263b);
    this.atmosphere.shadowExtent = 9;
    this.atmosphere.ambientIntensity = 0.88;
    const block = this.geometry(createBox3D());
    const gold = this.material(new LitMaterial3D({ color: 0xffbd66, specular: 0.8 }));
    const slate = this.material(new LitMaterial3D({ color: 0x354968 }));
    this.mesh(block, slate, 0, -0.32, 0).setScale(14, 0.64, 6);
    this.mesh(block, gold, 0, -0.12, 0).setScale(14.03, 0.045, 6.03);
    this.world.add(new PhysicsBody3D({ type: 'static', shape: new BoxShape3D(v(7, 0.32, 3)), position: v(0, -0.32) }));

    for (const x of [-5.65, -0.15]) {
      this.mesh(block, slate, x, 2.72, 0).setScale(0.16, 5.44, 0.16);
      this.mesh(block, gold, x, 5.53, 0).setScale(0.22, 0.32, 0.22);
    }

    this.mesh(block, gold, -2.9, 5.18, 0).setScale(6.5, 0.16, 0.18);
    const data = new Float32Array(columns * rows * 12);

    for (let i = 0; i < columns * rows; i++) {
      const x = Math.abs((i % columns) - 16),
        y = Math.abs(Math.floor(i / columns) - 12);
      const sun = x * x + y * y < 45;
      const trim = x === 15 || y === 11;
      data.set(sun || trim ? [1, 0.74, 0.26, 1] : [0.95, 0.06, 0.09, 1], i * 12 + 8);
    }

    this.banner = this.geometry(new Geometry3D(data, this.cloth.indices));
    this.cloth.sync(this.banner);
    this.mesh(this.banner, this.material(new LitMaterial3D({ cullMode: 'none', emissive: 0.16 })), 0, 0, 0);
    const jade = this.material(new LitMaterial3D({ color: 0x44e7c7, specular: 0.9, emissive: 0.16 }));
    this.intact = this.mesh(this.geometry(facets(stone)), jade, 2.8, 2.8, 0);

    for (const h of plan.fragments) {
      this.pieces.push(this.mesh(this.geometry(facets(h)), jade, 0, 0, 0));
    }

    this.resetStone();
    this.command('Gust', 726, () => {
      this.gust = 1;
    });
    this.command('Shatter', 830, () => {
      if (this.group || !this.playing) {
        return;
      }

      this.group = plan.activate(this.world, this.parent, { fragment: 0, impulse: v(-2, 3, 1), point: v(2.6, 2.8, 0) });
      this.intact.visible = false;
      this.group.bodies.forEach((b, i) => {
        const mesh = this.pieces[i]!;
        mesh.visible = true;
        this.bindings.push(new PhysicsBinding3D(b, mesh).sync());
      });
      this.gust = 1;
    });
    this.command('Recast', 934, () => this.resetStone());
  }

  private resetStone(): void {
    this.group?.destroy();
    this.group = undefined;
    this.parent?.destroy();

    for (const binding of this.bindings) {
      binding.destroy();
    }

    this.bindings.length = 0;

    for (const mesh of this.pieces) {
      mesh.visible = false;
    }

    this.intact.visible = true;
    this.parent = this.world.add(
      new PhysicsBody3D({ type: 'static', shape: stone, position: this.intact.position, mass: 6, restitution: 0.28 }),
    );
  }

  override fixedUpdate(dt: Seconds): void {
    if (!this.playing) {
      return;
    }

    this.time += dt;
    this.gust = Math.max(0, this.gust - dt * 1.6);
    this.world.step(dt);
    this.cloth.setAcceleration(v(2 * Math.sin(this.time * 3), -10, 4 + 3 * Math.sin(this.time * 2) + this.gust * 32));
    this.cloth.step(dt);
  }

  protected override stepWorld(): void {
    const alpha = this.playing ? this.app.frameAlpha : 1;
    this.cloth.sync(this.banner, alpha);

    for (const binding of this.bindings) {
      binding.sync(alpha);
    }
  }

  override update(dt: Seconds): void {
    super.update(dt);
    this.status.text = `${this.app.backend.backendType.toUpperCase()}   /   ${columns * rows} particles   /   ${this.bindings.length} fragments`;
  }

  override destroy(): void {
    for (const binding of this.bindings) {
      binding.destroy();
    }

    super.destroy();
  }
}

export const app = new Application({
  backend: { type: spatialBackend() },
  scenes: { WindShrine },
  canvas: { width: 1280, height: 720, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
  clearColor: Color.black,
});
await startExample(app, () => app.start(WindShrine));
