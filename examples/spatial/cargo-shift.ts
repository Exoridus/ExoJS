import { Application, Color, FixedResolutionCanvasSizing, type Seconds } from '@codexo/exojs';
import { PhysicsDebug3D } from '@codexo/exojs/debug/physics';
import { Vector3 } from '@codexo/exojs/math';
import { type BodyOptions3D, PhysicsBinding3D, PhysicsBody3D, PhysicsWorld3D } from '@codexo/exojs/physics/3d';
import { Graphics, ScaleModes, Texture, WrapModes } from '@codexo/exojs/rendering';
import {
  createBox3D,
  createCylinder3D,
  createQuad3D,
  createSphere3D,
  type Geometry3D,
  LitMaterial3D,
  type Material3D,
  type Mesh3D,
  type Node3D,
  type SpatialPickResult,
  UnlitMaterial3D,
} from '@codexo/exojs/rendering/3d';
import { type Button, Label } from '@codexo/exojs/ui';
import { startExample } from '@examples/runtime';
import { spatialBackend, SpatialShowcaseScene } from '@examples/spatial-showcase';

const overlayNotes = [
  'Mint line counts launched buoys',
  'Yellow awake · Gray asleep · Mint lift',
  'Pink bounds · White contacts · Red normals',
];
const cargo = 2;
const ball = 4;
const cube = { type: 'box', halfExtents: { x: 0.5, y: 0.5, z: 0.5 } } as const;
const buoy = { type: 'sphere', radius: 0.58 } as const;
const canister = { type: 'capsule', radius: 0.4, halfHeight: 0.55 } as const;

// Repeated shipping marks and water glints are painted once, then shared by every mesh.
const paint = (kind: 'sea' | 'crate' | 'deck' | 'stripe'): Texture => {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 256;
  const pen = canvas.getContext('2d');

  if (!pen) {
    throw new Error('Canvas texture authoring is unavailable.');
  }

  pen.fillStyle = '#fff';
  pen.fillRect(0, 0, 256, 256);

  if (kind === 'sea') {
    pen.fillStyle = '#133547';
    pen.fillRect(0, 0, 256, 256);

    for (let i = 0; i < 60; i++) {
      pen.fillStyle = i % 4 === 0 ? '#1f5262' : '#194456';
      pen.fillRect((i * 37) % 256, (i * 71) % 256, 6 + (i % 23), 1 + (i % 3));
    }
  } else if (kind === 'crate') {
    pen.strokeStyle = '#4d4743';
    pen.lineWidth = 7;
    pen.strokeRect(3, 3, 250, 250);
    pen.strokeStyle = '#afafaf';
    pen.lineWidth = 5;
    pen.strokeRect(27, 27, 202, 202);
    pen.fillStyle = '#534d47';

    for (const x of [18, 217]) {
      for (const y of [18, 217]) {
        pen.fillRect(x, y, 21, 21);
      }
    }

    pen.fillRect(58, 156, 49, 7);
    pen.fillRect(58, 173, 79, 7);
    pen.fillRect(58, 190, 69, 7);

    for (const x of [70, 112]) {
      pen.fillRect(x, 75, 10, 52);
      pen.beginPath();
      pen.moveTo(x - 15, 88);
      pen.lineTo(x + 5, 61);
      pen.lineTo(x + 25, 88);
      pen.fill();
    }

    for (let i = 0; i < 8; i++) {
      pen.fillRect(163 + i * 6, 156, (i % 3) + 2, 43);
    }
  } else if (kind === 'deck') {
    pen.strokeStyle = '#bac8d1';
    pen.lineWidth = 2;
    pen.strokeRect(0, 0, 256, 256);
    pen.fillStyle = '#abbaaf';
    pen.fillRect(119, 127, 18, 2);
    pen.fillRect(127, 119, 2, 18);
  } else {
    pen.fillStyle = '#ff623a';
    pen.fillRect(0, 0, 256, 256);
    pen.fillStyle = '#fff4c8';
    pen.fillRect(0, 90, 256, 76);
  }

  const texture = new Texture(canvas, { scaleMode: ScaleModes.LinearMipmapLinear, generateMipMap: true });
  texture.wrapMode = WrapModes.Repeat;

  return texture;
};

interface Load {
  body: PhysicsBody3D;
  node: Node3D;
  binding: PhysicsBinding3D;
}

class CargoScene extends SpatialShowcaseScene {
  protected override readonly heading = 'Cargo Shift';
  protected override readonly subtitle = 'Launch a buoy through the scanner and topple the freight pyramid.';
  protected override readonly instructions = 'Click cargo to kick nearby loads  ·  Right-drag orbit  ·  Scroll zoom';
  private readonly physics = new PhysicsWorld3D();
  private readonly loads: Load[] = [];
  private readonly overlay = new Graphics();
  private readonly counts = new Label('', { fontSize: 16, fontWeight: '700', fillColor: new Color(0xffefd1) });
  private readonly wireKey = new Label('', { fontSize: 13, fillColor: new Color(0xc8d7cb) });
  private debug!: PhysicsDebug3D;
  private mode = 0;
  private launchButton!: Button;
  private dropButton!: Button;
  private nextLaunch = 0;
  private nextDrop = 0;
  private lift!: Load;
  private box!: Geometry3D;
  private sphere!: Geometry3D;
  private barrel!: Geometry3D;
  private cap!: Geometry3D;
  private crate!: Material3D;
  private blue!: Material3D;
  private stripe!: Material3D;
  private white!: Material3D;
  private time = 0;
  private scans = 0;
  private affected = 0;

  protected override buildWorld(): void {
    this.pitch = 0.44;
    this.yaw = 0.38;
    this.view.clear = new Color(0x133547);
    this.atmosphere.fogColor = [0.007, 0.036, 0.063];
    this.atmosphere.fogDensity = 1;
    this.atmosphere.sun.direction.set(-0.6, 0.88, 0.44);
    this.atmosphere.sun.intensity = 1.24;
    this.atmosphere.ambientIntensity = 0.8;
    this.atmosphere.shadowExtent = 11;
    this.track(this.physics);
    this.root.addChild(this.overlay);
    this.debug = new PhysicsDebug3D(this.physics, this.view, this.overlay);

    const crateMap = this.track(paint('crate'));
    this.crate = this.material(new LitMaterial3D({ texture: crateMap, color: 0xff9f35 }));
    this.blue = this.material(new LitMaterial3D({ texture: crateMap, color: 0x42c7ce }));
    this.white = this.material(new LitMaterial3D({ color: 0xfff0cc }));
    this.stripe = this.material(new LitMaterial3D({ texture: this.track(paint('stripe')), specular: 0.7 }));
    this.box = this.geometry(createBox3D());
    this.sphere = this.geometry(createSphere3D(buoy.radius));
    this.barrel = this.geometry(createCylinder3D(0.4, 0.4, 1.1, 24));
    this.cap = this.geometry(createSphere3D(0.4, 24, 8, { hemisphere: true }));
    this.buildDeck();

    // The scanner counts launched buoys only, even when other cargo crosses its plane.
    this.physics.add(
      new PhysicsBody3D({
        type: 'static',
        sensor: true,
        layer: 8,
        mask: ball,
        shape: { type: 'box', halfExtents: { x: 3, y: 2, z: 0.05 } },
        position: { x: -1.6, y: 2, z: 3.5 },
      }),
    );
    this.physics.onEvent(event => {
      if (event.type === 'triggerenter') {
        this.scans++;
      }
    });
    this.reset();
    this.counts.setPosition(932, 33);
    this.wireKey.setPosition(932, 60);
    this.ui.addChild(this.counts, this.wireKey);
    this.launchButton = this.command('Launch', 622, () => this.launch());
    this.dropButton = this.command('Drop 240', 726, () => this.drop());
    const debug = this.command('Wireframe', 830, () => {
      this.mode = (this.mode + 1) % 3;
      this.debug.drawAabb = this.mode === 2;
      this.debug.drawShapes = this.mode === 1;
      this.overlay.clear();
      debug.label = ['Wireframe', 'Bounds', 'Hide lines'][this.mode]!;
    });
    this.command('Reset', 934, () => this.reset());
  }

  private buildDeck(): void {
    const ocean = this.material(new UnlitMaterial3D({ texture: this.track(paint('sea')), castShadow: false }));
    const base = this.material(new LitMaterial3D({ color: 0x263e53 }));
    const deck = this.material(new LitMaterial3D({ color: 0x749096, texture: this.track(paint('deck')) }));
    const edge = this.material(new LitMaterial3D({ color: 0xffb530 }));
    const green = this.material(new LitMaterial3D({ color: 0x12bda5 }));
    const glow = this.material(new UnlitMaterial3D({ color: 0x73ffe1, emissive: 1.2, castShadow: false }));
    this.mesh(this.geometry(createQuad3D(200, 200, { plane: 'xz', uvScaleU: 22, uvScaleV: 22 })), ocean, 0, -1.2, 0);
    this.physics.add(
      new PhysicsBody3D({
        type: 'static',
        shape: { type: 'box', halfExtents: { x: 8.5, y: 0.55, z: 5 } },
        position: { x: 0, y: -0.55, z: 0 },
      }),
    );
    this.mesh(this.geometry(createBox3D(17, 1.1, 10)), base, 0, -0.55, 0);
    this.mesh(this.geometry(createQuad3D(17, 10, { plane: 'xz', uvScaleU: 17, uvScaleV: 10 })), deck, 0, 0.001, 0);

    for (const sign of [-1, 1]) {
      this.mesh(this.box, edge, 0, -0.2, sign * 5).setScale(17, 0.11, 0.015);
      this.mesh(this.box, edge, sign * 8.5, -0.2, 0).setScale(0.015, 0.11, 10);

      for (let i = -8; i <= 8; i++) {
        this.mesh(this.box, this.white, i, 0.005, sign * 4.77).setScale(0.55, 0.009, 0.08);
      }

      for (let i = -4; i <= 4; i++) {
        this.mesh(this.box, this.white, sign * 8.27, 0.005, i).setScale(0.08, 0.009, 0.55);
      }
    }

    this.mesh(this.box, glow, -1.6, 0.005, 3.5).setScale(6, 0.009, 0.07);

    for (const side of [-1, 1]) {
      for (let i = 0; i < 3; i++) {
        this.mesh(this.box, this.white, -1.6 + side * 0.22, 0.005, 2.95 - i * 0.52)
          .setScale(0.56, 0.009, 0.1)
          .setRotationEuler(-side * 0.65);
      }
    }

    // Physics owns a unit-scale node. Size the visual geometry instead of its transform.
    const pad = this.mesh(this.geometry(createBox3D(3.8, 0.4, 3.6)), green, 0, 0, 0);
    this.mesh(this.box, glow, 0, 0, 0, pad).setScale(3.81, 0.06, 3.61);

    for (const sign of [-1, 1]) {
      this.mesh(this.box, glow, 0, 0.203, sign * 1.52, pad).setScale(3.2, 0.005, 0.06);
    }

    const body = this.physics.add(
      new PhysicsBody3D({
        type: 'kinematic',
        shape: { type: 'box', halfExtents: { x: 1.9, y: 0.2, z: 1.8 } },
        position: { x: 4.7, y: 0.22, z: -1 },
      }),
    );
    this.lift = { body, node: pad, binding: new PhysicsBinding3D(body, pad) };
    this.lift.binding.sync();
  }

  private spawn(options: BodyOptions3D, mesh: Mesh3D): void {
    const body = this.physics.add(new PhysicsBody3D(options));
    const binding = new PhysicsBinding3D(body, mesh);
    binding.sync();
    this.loads.push({ body, node: mesh, binding });
  }

  private pack(x: number, y: number, z: number, blue: boolean): void {
    this.spawn({ shape: cube, layer: cargo, position: { x, y, z } }, this.mesh(this.box, blue ? this.blue : this.crate, 0, 0, 0));
  }

  private remove(index: number): void {
    const load = this.loads[index]!;
    load.binding.destroy();
    load.body.destroy();
    load.node.destroy();
    this.loads.splice(index, 1);
  }

  private frameDeck(distance: number, height: number): void {
    this.distance = distance;
    this.targetY = height;
    this.camera.orthoHeight = 2 * distance * Math.tan(this.camera.fovY / 2);
    this.atmosphere.fogStart = distance + 3;
    this.atmosphere.fogEnd = distance + 26;
  }

  private reset(): void {
    this.frameDeck(24.5, 1.1);

    for (let i = this.loads.length - 1; i >= 0; i--) {
      this.remove(i);
    }

    this.time = this.scans = this.affected = 0;
    this.nextDrop = this.nextLaunch = 0;
    this.lift.body.teleport({ x: 4.7, y: 0.22, z: -1 });
    this.lift.binding.sync();

    for (let row = 0; row < 7; row++) {
      for (let column = 0; column < 7 - row; column++) {
        this.pack(-1.6 + (column + row * 0.5 - 3) * 1.04, 0.5 + row, -1.3, (row + column) % 4 === 0);
      }
    }

    for (let i = 0; i < 4; i++) {
      this.pack(-6.3, 0.5 + i, 1.6, i % 2 === 0);
    }

    for (const x of [3.6, 4.7, 5.8]) {
      const mesh = this.mesh(this.barrel, this.stripe, 0, 0, 0);
      this.mesh(this.cap, this.white, 0, 0.55, 0, mesh);
      this.mesh(this.cap, this.white, 0, -0.55, 0, mesh).setRotationEuler(0, Math.PI, 0);
      this.spawn({ shape: canister, layer: cargo, position: { x, y: 1.37, z: -1 } }, mesh);
    }

    for (let i = 0; i < 3; i++) {
      this.spawn(
        { shape: buoy, layer: cargo, position: { x: 2 + i * 1.35, y: 1 + i * 0.7, z: 2.55 }, restitution: 0.45 },
        this.mesh(this.sphere, this.stripe, 0, 0, 0),
      );
    }
  }

  private launch(): void {
    this.nextLaunch = this.time + 0.1;

    this.spawn(
      { shape: buoy, layer: ball, position: { x: -1.6, y: 2, z: 7 }, mass: 4, linearVelocity: { x: 0, y: 2, z: -18 }, restitution: 0.35 },
      this.mesh(this.sphere, this.stripe, 0, 0, 0),
    );
  }

  private drop(): void {
    this.frameDeck(Math.max(this.distance, 36), 4);
    this.nextDrop = this.time + 2;

    for (let i = 0; i < 240; i++) {
      this.pack(((i % 12) - 5.5) * 1.1, 8 + Math.floor(i / 60) * 1.1, ((Math.floor(i / 12) % 5) - 2) * 1.2, i % 3 === 0);
    }
  }

  protected override onPick(pick: SpatialPickResult | null): void {
    const pixel = new Vector3();

    if (!this.playing || pick === null || !this.view.worldToScreen(pick.point, pixel)) {
      return;
    }

    const ray = this.view.screenToRay(pixel.x, pixel.y);
    const hit = this.physics.raycast(ray.origin, ray.direction, 100, { includeSensors: false });

    if (!hit) {
      return;
    }

    const nearby = this.physics.overlapShape({ shape: { type: 'sphere', radius: 1.65 }, position: hit.point }, { mask: cargo | ball });
    this.affected = nearby.length;

    for (const body of nearby) {
      const kick = new Vector3().copy(body.position).subtract(hit.point).normalize().multiplyScalar(3);
      kick.y += 5;
      body.applyImpulse(kick, body === hit.body ? hit.point : body.position);
    }
  }

  public override fixedUpdate(step: Seconds): void {
    if (this.playing) {
      this.time += step;
      this.lift.body.setTarget({ x: 4.7, y: 0.22 + 1.15 * (1 - Math.cos(this.time * 1.5)), z: -1 });
      this.physics.step(step);
    }
  }

  protected override stepWorld(): void {
    const alpha = this.playing && this.mode === 0 ? this.app.frameAlpha : 1;
    this.lift.binding.sync(alpha);

    for (let i = this.loads.length - 1; i >= 0; i--) {
      const load = this.loads[i]!;

      if (load.body.position.y < -2) {
        this.remove(i);
      } else {
        load.binding.sync(alpha);
      }
    }
  }

  public override update(delta: Seconds): void {
    super.update(delta);

    if (this.mode !== 0) {
      this.debug.draw();
    }

    this.launchButton.enabled = this.playing && this.time >= this.nextLaunch && this.loads.length < 510;
    this.dropButton.enabled = this.playing && this.time >= this.nextDrop && this.loads.length <= 270;
    let asleep = 0;

    for (const load of this.loads) {
      if (load.body.sleeping) {
        asleep++;
      }
    }

    this.counts.text = `Loads ${this.loads.length}   /   Asleep ${asleep}   /   Scans ${this.scans}`;
    this.wireKey.text = overlayNotes[this.mode]!;
    this.status.text = `${this.app.backend.backendType.toUpperCase()}  ·  60 Hz  ·  Loads in last pulse  ${this.affected}`;
  }

  public override destroy(): void {
    for (const load of this.loads) {
      load.binding.destroy();
    }

    this.lift?.binding.destroy();
    super.destroy();
  }
}

export const app = new Application({
  backend: { type: spatialBackend() },
  scenes: { CargoScene },
  canvas: { width: 1280, height: 720, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
  clearColor: Color.black,
});
await startExample(app, () => app.start(CargoScene));
