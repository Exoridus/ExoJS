import { Application, Color, FixedResolutionCanvasSizing, type Seconds } from '@codexo/exojs';
import { Keyboard } from '@codexo/exojs/input';
import { Matrix4, Vector3 } from '@codexo/exojs/math';
import {
  BoxShape3D,
  Cloth3D,
  type ConvexHull3D,
  createConvexHull3D,
  Fracture3D,
  PhysicsBinding3D,
  PhysicsBody3D,
  PhysicsWorld3D,
} from '@codexo/exojs/physics/3d';
import { createBox3D, Geometry3D, LitMaterial3D, Mesh3D, type SpatialPickResult } from '@codexo/exojs/rendering/3d';
import { startExample } from '@examples/runtime';
import { spatialBackend, SpatialShowcaseScene } from '@examples/spatial-showcase';

const v = (x = 0, y = 0, z = 0) => ({ x, y, z });
const ring = Array.from({ length: 6 }, (_, i) => v(Math.cos((i * Math.PI) / 3) * 1.5, 0, Math.sin((i * Math.PI) / 3) * 1.5));
const stone = createConvexHull3D([...ring, v(0, 2.25), v(0, -1.7)]);
const maxPieces = 12;
const minVolume = 0.12;
const mass = 6;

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
  private sail!: Mesh3D;
  private plinth!: Mesh3D;
  private readonly jade = this.material(new LitMaterial3D({ color: 0x44e7c7, specular: 0.9, emissive: 0.16 }));
  private readonly pieces = new Map<Mesh3D, PhysicsBinding3D>();
  private lastTap?: { point: Vector3; time: number };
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
    this.plinth = this.mesh(block, slate, 0, -0.32, 0).setScale(14, 0.64, 6);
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
    this.sail = this.mesh(this.banner, this.material(new LitMaterial3D({ cullMode: 'none', emissive: 0.16 })), 0, 0, 0);

    this.resetStone();
    this.inputs.onTrigger(Keyboard.G, () => {
      this.gust = 1;
    });
    this.inputs.onTrigger(Keyboard.R, () => this.resetStone());
    this.inputs.onTrigger(Keyboard.Space, () => {
      if (this.pieces.size === 1) {
        this.crack(this.pieces.keys().next().value!, new Vector3(0.25, 0, ring[1]!.z));
      } else {
        this.resetStone();
      }
    });
  }

  protected override onPick(hit: SpatialPickResult | null): void {
    const previous = this.lastTap;
    this.lastTap = undefined;

    if (hit?.node === this.sail) {
      this.gust = 1;
    } else if (hit?.node === this.plinth) {
      const time = performance.now();

      if (previous && time - previous.time < 450 && previous.point.distanceTo(hit.point) < 1) {
        this.resetStone();
      } else {
        this.lastTap = { point: hit.point.clone(), time };
      }
    } else if (hit?.kind === 'triangle' && hit.node instanceof Mesh3D && this.pieces.has(hit.node)) {
      // The visible pose can be between ticks. Keep the same material point on the live collider.
      const local = hit.node.getWorldMatrix().clone().invert().transformPoint(hit.point, new Vector3());
      this.crack(hit.node, local);
    }
  }

  private crack(mesh: Mesh3D, local: Vector3): void {
    const { body } = this.pieces.get(mesh)!;
    const hull = body.shape;

    if (hull.type !== 'convex' || hull.volume < 2 * minVolume || this.pieces.size >= maxPieces) {
      return;
    }

    // Radial planes meet at the hit and pass through the centered hull to avoid grazing slivers.
    const axis = Math.abs(local.x) > Math.abs(local.y) ? v(0, 1) : v(1);
    const normal = local.clone().cross(axis);
    const cuts = [{ point: local, normal }];

    if (hull === stone) {
      cuts.push({ point: local, normal: local.clone().cross(normal) });
    }

    const pose = new Matrix4().compose(body.colliderPosition, body.colliderRotation, v(1, 1, 1));
    const point = pose.transformPoint(local, new Vector3());
    let children: readonly PhysicsBody3D[];

    try {
      const plan = new Fracture3D(hull, cuts, { minVolume, maxFragments: maxPieces - this.pieces.size + 1 });
      const childMass = (mass * plan.fragments[0]!.volume) / stone.volume;
      const impulse = new Vector3(-1.5, 2.4, 0.65).multiplyScalar(childMass);
      children = plan.activate(this.world, body, { fragment: 0, point, impulse }).bodies;
    } catch (error) {
      // The native contract rejects unsafe cuts before consuming the parent.
      if (error instanceof RangeError) {
        return;
      }

      throw error;
    }

    this.lastTap = undefined;
    this.removeMesh(mesh);

    for (const child of children) {
      this.show(child);
    }

    this.gust = 1;
  }

  private show(body: PhysicsBody3D): void {
    if (body.shape.type !== 'convex') {
      throw new Error('Expected a jade hull.');
    }

    const mesh = this.mesh(facets(body.shape), this.jade, 0, 0, 0);
    this.pieces.set(mesh, new PhysicsBinding3D(body, mesh).sync());
  }

  private removeMesh(mesh: Mesh3D): void {
    this.pieces.get(mesh)!.destroy();
    this.pieces.delete(mesh);
    mesh.destroy();
    mesh.geometry.destroy();
  }

  private clearStone(): void {
    for (const [mesh, binding] of this.pieces) {
      binding.body.destroy();
      this.removeMesh(mesh);
    }
  }

  private resetStone(): void {
    this.lastTap = undefined;
    this.clearStone();
    this.show(this.world.add(new PhysicsBody3D({ type: 'static', shape: stone, position: v(2.8, 2.8), mass, restitution: 0.28 })));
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

    for (const binding of this.pieces.values()) {
      binding.sync(alpha);
    }
  }

  override destroy(): void {
    this.clearStone();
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
