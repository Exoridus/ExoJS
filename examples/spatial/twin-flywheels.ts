import { Application, Color, FixedResolutionCanvasSizing, type Seconds } from '@codexo/exojs';
import { PhysicsDebug3D } from '@codexo/exojs/debug/physics';
import { Vector3 } from '@codexo/exojs/math';
import { type ConvexHull3D, createConvexHull3D, PhysicsBinding3D, PhysicsBody3D, PhysicsWorld3D } from '@codexo/exojs/physics/3d';
import { Graphics, ScaleModes, Texture } from '@codexo/exojs/rendering';
import {
  createBox3D,
  createCylinder3D,
  createQuad3D,
  Geometry3D,
  LitMaterial3D,
  type Material3D,
  Node3D,
  type SpatialPickResult,
  UnlitMaterial3D,
} from '@codexo/exojs/rendering/3d';
import { type Button, Label } from '@codexo/exojs/ui';
import { startExample } from '@examples/runtime';
import { spatialBackend, SpatialShowcaseScene } from '@examples/spatial-showcase';

const tau = 2 * Math.PI;
const spin = 22;
const amber = 0xff8b4a;
const mint = 0x32f0ce;
const positions = [-4.05, 4.05];
const arm = { type: 'box', halfExtents: { x: 1.24, y: 0.13, z: 0.22 } } as const;

// Rings of points are cooked once, then shared by both rotors and every falling stone.
const ring = (radius: number, height: number, count: number, phase = 0) =>
  Array.from({ length: count }, (_, i) => ({
    x: radius * Math.cos(((i + phase) * tau) / count),
    y: height,
    z: radius * Math.sin(((i + phase) * tau) / count),
  }));
const hub = createConvexHull3D([...ring(0.63, -0.55, 12), ...ring(0.63, 0.55, 12)]);
const crystal = createConvexHull3D([...ring(0.33, 0, 7), ...ring(0.59, 0.46, 7, 0.5), ...ring(0.48, 0.88, 7), ...ring(0.18, 1.24, 7, 0.5)]);

// Triangulate the actual collision faces. Separate vertices keep the facet normals sharp.
const facets = (shape: ConvexHull3D): Geometry3D => {
  const vertices: number[] = [],
    indices: number[] = [];

  for (const { normal, indices: face } of shape.faces) {
    const base = vertices.length / 12;
    const light = 0.58 + 0.42 * Math.abs(Math.sin(normal.x * 37 + normal.z * 5));

    for (const index of face) {
      const point = shape.vertices[index]!;
      vertices.push(point.x, point.y, point.z, normal.x, normal.y, normal.z, 0, 0, light, light, light, 1);
    }

    for (let j = 2; j < face.length; j++) {
      indices.push(base, base + j - 1, base + j);
    }
  }

  return new Geometry3D(new Float32Array(vertices), new Uint16Array(indices), 'Cut crystal');
};

// Each dial has concentric guidelines through the two allowed mounting radii.
const dial = (ink: string): Texture => {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 768;
  const pen = canvas.getContext('2d');

  if (!pen) {
    throw new Error('2D texture authoring unavailable.');
  }

  pen.translate(384, 384);
  const gradient = pen.createRadialGradient(0, 0, 0, 0, 0, 480);
  gradient.addColorStop(0, '#435076');
  gradient.addColorStop(0.69, '#242f4b');
  gradient.addColorStop(1, '#161a34');
  pen.fillStyle = gradient;
  pen.fillRect(-384, -384, 768, 768);

  for (const r of [74, 80, 133, 207, 256, 305, 339, 346]) {
    pen.strokeStyle = r === 339 ? ink : '#8496b8';
    pen.lineWidth = r === 339 ? 3 : 1;
    pen.beginPath();
    pen.arc(0, 0, r, 0, tau);
    pen.stroke();
  }

  for (let i = 0; i < 120; i++) {
    pen.fillStyle = i % 10 === 0 ? ink : '#9faec9';
    pen.fillRect(-1.5, 310, 3, i % 10 === 0 ? 22 : 9);

    if (i % 10 === 0) {
      pen.fillStyle = '#48597c';
      pen.fillRect(-1, 87, 2, 210);
      pen.fillStyle = '#ffe8a7';
      pen.fillRect(-3, 354, 6, 6);
    }

    pen.rotate(tau / 120);
  }

  return new Texture(canvas, { scaleMode: ScaleModes.LinearMipmapLinear, generateMipMap: true });
};

interface Piece {
  body: PhysicsBody3D;
  node: Node3D;
  binding: PhysicsBinding3D;
}

class FlywheelScene extends SpatialShowcaseScene {
  protected override readonly heading = 'Twin Flywheels';
  protected override readonly subtitle = 'Same mass, same angular impulse. Move the crystals inward to spin faster.';
  protected override readonly instructions = 'Click a crystal to kick it  ·  Right-drag orbit  ·  Scroll zoom';
  private readonly physics = new PhysicsWorld3D();
  private readonly wheels: Piece[] = [];
  private readonly stones: Piece[] = [];
  private readonly lines = new Graphics();
  private readonly meters = [mint, amber].map(color => new Label('', { fontSize: 16, fontWeight: '700', fillColor: new Color(color) }));
  private debug!: PhysicsDebug3D;
  private box!: Geometry3D;
  private drum!: Geometry3D;
  private gem!: Geometry3D;
  private hubMesh!: Geometry3D;
  private dark!: Material3D;
  private gold!: Material3D;
  private violet!: Material3D;
  private readonly colors: Material3D[] = [];
  private readonly glints: Material3D[] = [];
  private pulse!: Button;
  private shower!: Button;
  private reversed = false;
  private showLines = false;
  private impacts = 0;
  private cooldown = 0;

  protected override buildWorld(): void {
    this.distance = 16.7;
    this.targetY = -0.1;
    this.pitch = 0.8;
    this.yaw = 0.04;
    this.view.clear = new Color(0x0d1024);
    this.atmosphere.sun.direction.set(-0.54, 0.92, 0.31);
    this.atmosphere.sun.intensity = 1.14;
    this.atmosphere.sun.color = [1, 0.93, 0.88];
    this.atmosphere.ambientIntensity = 0.85;
    this.atmosphere.shadowExtent = 10;
    this.atmosphere.fogStart = 28;
    this.atmosphere.fogEnd = 60;
    this.atmosphere.fogColor = [0.004, 0.005, 0.018];
    this.track(this.physics);
    const scrim = new Graphics();
    scrim.fillColor = new Color(0x0d1024, 0.76);
    scrim.drawRectangle(0, 0, 1280, 118);
    this.root.addChild(this.lines, scrim);
    this.debug = new PhysicsDebug3D(this.physics, this.view, this.lines);
    this.box = this.geometry(createBox3D());
    this.drum = this.geometry(createCylinder3D(1, 1, 1, 36));
    this.gem = this.geometry(facets(crystal));
    this.hubMesh = this.geometry(facets(hub));
    this.gold = this.material(new LitMaterial3D({ color: 0xf5bc6d, specular: 0.55 }));
    this.dark = this.material(new LitMaterial3D({ color: 0x243453, specular: 0.55 }));
    this.violet = this.material(new LitMaterial3D({ color: 0xd4a1ff, emissive: 0.17, specular: 0.8 }));

    for (const color of [mint, amber]) {
      this.colors.push(this.material(new LitMaterial3D({ color, emissive: 0.22, specular: 0.95 })));
      this.glints.push(this.material(new UnlitMaterial3D({ color, emissive: 0.6, castShadow: false })));
    }

    this.deck();
    this.physics.onEvent(({ type, a, b }) => {
      if (type === 'collisionenter' && ((a.layer === 2 && b.layer === 4) || (a.layer === 4 && b.layer === 2))) {
        this.impacts++;
      }
    });
    this.meters.forEach((label, i) => {
      label.setPosition(927, 30 + i * 26);
      this.ui.addChild(label);
    });
    this.reset(false);
    this.pulse = this.command('Spin both', 518, () => this.spinBoth());
    this.command('Swap radii', 622, () => this.reset(!this.reversed));
    this.shower = this.command('Gem rain', 726, () => this.rain());
    const wire = this.command('Colliders', 830, () => {
      this.showLines = !this.showLines;
      this.lines.clear();
      wire.label = this.showLines ? 'Hide lines' : 'Colliders';
    });
    this.command('Reset', 934, () => this.reset(false));
  }

  private deck(): void {
    this.physics.add(
      new PhysicsBody3D({
        type: 'static',
        shape: { type: 'box', halfExtents: { x: 8.1, y: 0.37, z: 4.05 } },
        position: { x: 0, y: -0.37, z: 0 },
        friction: 0.35,
      }),
    );
    this.mesh(this.box, this.dark, 0, -0.37, 0).setScale(16.2, 0.74, 8.1);
    this.mesh(this.box, this.gold, 0, -0.17, 0).setScale(16.22, 0.045, 8.12);
    this.mesh(this.box, this.gold, 0, 0.005, 0).setScale(0.055, 0.018, 8.12);
    const top = this.geometry(createQuad3D(8.1, 8.1, { plane: 'xz' }));
    positions.forEach((x, i) => {
      const texture = this.track(dial(i ? '#ff9868' : '#56ffe2'));
      this.mesh(top, this.material(new LitMaterial3D({ texture, castShadow: false, specular: 0 })), x, 0.002, 0);
      this.mesh(this.box, this.glints[i]!, x, -0.39, 4.06).setScale(5.8, 0.06, 0.03);

      for (const dx of [-3.72, 3.72]) {
        for (const z of [-3.72, 3.72]) {
          this.mesh(this.drum, this.gold, x + dx, 0.015, z).setScale(0.105, 0.028, 0.105);
          this.mesh(this.drum, this.dark, x + dx, 0.031, z).setScale(0.063, 0.014, 0.063);
        }
      }
    });
  }

  private bind(body: PhysicsBody3D, node: Node3D): Piece {
    const binding = new PhysicsBinding3D(body, node);
    binding.sync();

    return { body, node, binding };
  }

  private rotor(index: number): Piece {
    const x = positions[index]!;
    const radius = this.radius(index);
    const metal = this.colors[index]!,
      highlight = this.glints[index]!;
    // The frictionless hub transmits the weight to the stage without braking yaw.
    const body = this.physics.add(new PhysicsBody3D({ shape: hub, layer: 2, position: { x, y: 0.55, z: 0 }, mass: 1, friction: 0 }));
    const base = this.mesh(this.hubMesh, this.gold, 0, 0, 0);
    this.mesh(this.drum, this.dark, 0, 0.28, 0, base).setScale(0.66, 0.34, 0.66);
    this.mesh(this.drum, highlight, 0, 0.38, 0, base).setScale(0.67, 0.055, 0.67);
    this.mesh(this.drum, this.dark, 0, 0.56, 0, base).setScale(0.47, 0.08, 0.47);
    this.mesh(this.drum, metal, 0, 0.63, 0, base).setScale(0.29, 0.1, 0.29);

    for (let k = 0; k < 4; k++) {
      const a = (k * tau) / 4;
      const offset = (r: number, y: number) => ({ x: Math.cos(a) * r, y, z: -Math.sin(a) * r });
      body.addCollider({
        shape: arm,
        mass: 0.1,
        offset: offset(1.88, 0),
        localRotation: { x: 0, y: Math.sin(a / 2), z: 0, w: Math.cos(a / 2) },
      });
      body.addCollider({ shape: crystal, mass: 1.4, offset: offset(radius, 0.13 + crystal.center.y) });
      const spoke = new Node3D().setRotationEuler(a);
      base.addChild(spoke);
      this.mesh(this.box, this.gold, 1.88, 0, 0, spoke).setScale(2.48, 0.26, 0.44);
      this.mesh(this.box, this.dark, 1.88, 0.131, 0, spoke).setScale(2.34, 0.016, 0.33);
      this.mesh(this.box, highlight, 1.88, 0.146, 0, spoke).setScale(2.23, 0.015, 0.054);
      this.mesh(this.drum, this.gold, radius, 0.13, 0, spoke).setScale(0.41, 0.1, 0.41);
      const p = offset(radius, 0.13 + crystal.center.y);
      this.mesh(this.gem, metal, p.x, p.y, p.z, base);
    }

    return this.bind(body, base);
  }

  // The two configurations differ only in the four equal weights. Their yaw inertia
  // differs by 4 * 1.4 kg * (2.7^2 - 1.4^2) m^2 by the parallel-axis theorem.
  private radius(index: number): number {
    return index === Number(this.reversed) ? 1.4 : 2.7;
  }

  private spinBoth(): void {
    for (const wheel of this.wheels) {
      wheel.body.applyAngularImpulse({ x: 0, y: spin, z: 0 });
    }
  }

  private reset(swapped: boolean): void {
    for (const piece of [...this.wheels, ...this.stones]) {
      this.remove(piece);
    }

    this.wheels.length = this.stones.length = 0;
    this.cooldown = this.impacts = 0;
    this.reversed = swapped;
    this.wheels.push(this.rotor(0), this.rotor(1));
    this.spinBoth();
  }

  private remove(piece: Piece): void {
    piece.binding.destroy();
    piece.body.destroy();
    piece.node.destroy();
  }

  private rain(): void {
    this.cooldown = 1.5;

    for (const x of positions) {
      for (let i = 0; i < 6; i++) {
        const a = (i * tau) / 6;
        const body = this.physics.add(
          new PhysicsBody3D({
            shape: crystal,
            layer: 4,
            mass: 0.6,
            restitution: 0.45,
            position: { x: x + 1.85 * Math.cos(a), y: 4.5 + 0.6 * (i % 3), z: 1.85 * Math.sin(a) },
            angularVelocity: { x: 1.2, y: i, z: 0.2 },
          }),
        );
        this.stones.push(this.bind(body, this.mesh(this.gem, this.violet, 0, 0, 0)));
      }
    }
  }

  protected override onPick(pick: SpatialPickResult | null): void {
    if (!this.playing || !pick) {
      return;
    }

    const pixel = new Vector3();

    if (!this.view.worldToScreen(pick.point, pixel)) {
      return;
    }

    const ray = this.view.screenToRay(pixel.x, pixel.y);
    const hit = this.physics.raycast(ray.origin, ray.direction, 100, { mask: 2 | 4 });

    if (hit) {
      hit.body.applyImpulse({ x: 1.5, y: 3, z: -1.3 }, hit.point);
    }
  }

  public override fixedUpdate(step: Seconds): void {
    if (this.playing) {
      this.physics.step(step);
    }
  }

  protected override stepWorld(delta: number): void {
    this.cooldown = Math.max(0, this.cooldown - delta);
    const alpha = !this.playing || this.showLines ? 1 : this.app.frameAlpha;

    for (const wheel of this.wheels) {
      // A free rotor can be knocked off the stage. Restore both for a fair retry.
      if (wheel.body.position.y < -4) {
        this.reset(this.reversed);

        return;
      }

      wheel.binding.sync(alpha);
    }

    for (let i = this.stones.length - 1; i >= 0; i--) {
      const stone = this.stones[i]!;

      if (stone.body.position.y < -3) {
        this.remove(stone);
        this.stones.splice(i, 1);
      } else {
        stone.binding.sync(alpha);
      }
    }
  }

  public override update(delta: Seconds): void {
    super.update(delta);

    if (this.showLines) {
      this.debug.draw();
    }

    let canSpin = this.playing;
    this.shower.enabled = this.playing && this.cooldown === 0 && this.stones.length < 24;

    for (let i = 0; i < this.wheels.length; i++) {
      const { body } = this.wheels[i]!;
      canSpin &&= Math.abs(body.angularVelocity.y) < 8;
      this.meters[i]!.text =
        `${i ? 'Amber' : 'Mint'}   /   ${this.radius(i).toFixed(1)} m   /   ${((body.angularVelocity.y * 60) / tau).toFixed(1)} rpm`;
    }

    this.pulse.enabled = canSpin;
    this.status.text = `${this.app.backend.backendType.toUpperCase()}  ·  7 kg per rotor  ·  +${spin} N·m·s per spin  ·  Gem impacts ${this.impacts}`;
  }

  public override destroy(): void {
    for (const piece of [...this.wheels, ...this.stones]) {
      piece.binding.destroy();
    }

    super.destroy();
  }
}

export const app = new Application({
  backend: { type: spatialBackend() },
  scenes: { FlywheelScene },
  canvas: { width: 1280, height: 720, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
  clearColor: Color.black,
});
await startExample(app, () => app.start(FlywheelScene));
