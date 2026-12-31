import { Application, Color, FixedResolutionCanvasSizing } from '@codexo/exojs';
import { Graphics, type RenderingContext, Texture } from '@codexo/exojs/rendering';
import {
  Camera3D,
  createBox3D,
  createCylinder3D,
  createTorus3D,
  LitMaterial3D,
  Node3D,
  SpatialView,
  Sprite3D,
  UnlitMaterial3D,
} from '@codexo/exojs/rendering/3d';
import { Label } from '@codexo/exojs/ui';
import { startExample } from '@examples/runtime';
import {
  createVillageGeometry,
  gardenTree,
  spatialBackend,
  SpatialShowcaseScene,
  surfaceTexture,
  villageHouse,
} from '@examples/spatial-showcase';

/** Ordinary mesh parents retain their children automatically; no special group wrapper is needed. */
class ArchipelagoScene extends SpatialShowcaseScene {
  protected readonly heading = 'The Lantern Archipelago';
  protected readonly subtitle = 'Forty-nine living districts. Thousands of retained meshes. One shared world.';
  protected readonly instructions = 'Right-drag orbit · Scroll zoom · Branches changes the moving population · Sun turns the light';
  private readonly rotors: Node3D[] = [];
  private readonly couriers: Sprite3D[] = [];
  private readonly diagnostics = new Label('', { fontSize: 13, fillColor: new Color(0xe4efdf) });
  private map!: SpatialView;
  private mode = 1;
  private frame = 0;
  private lastViewMs = 0;

  protected override buildWorld(): void {
    this.distance = 92;
    this.maximumDistance = 110;
    this.pitch = 0.67;
    this.targetY = 1;
    this.camera.far = 240;
    this.atmosphere.shadowExtent = 29;
    this.atmosphere.sun.direction.set(-0.4, 0.9, 0.35);
    this.atmosphere.sun.color = [1, 0.8, 0.57];
    this.atmosphere.ambientIntensity = 0.72;
    this.atmosphere.fogColor = [0.09, 0.22, 0.27];
    this.atmosphere.fogStart = 65;
    this.atmosphere.fogEnd = 155;
    this.view.clear = new Color(0x244d5c);
    const village = createVillageGeometry(this);
    const wall = this.material(new LitMaterial3D({ texture: this.track(surfaceTexture('stone')), color: 0xddc49b }));
    const roof = this.material(new LitMaterial3D({ texture: this.track(surfaceTexture('roof')), color: 0x7dc7ba }));
    const wood = this.material(new LitMaterial3D({ texture: this.track(surfaceTexture('wood')), color: 0xc3a17a }));
    const glass = this.material(new UnlitMaterial3D({ color: 0xffc963, emissive: 0.5 }));
    const leaves = this.material(new LitMaterial3D({ color: 0x608f68 }));
    const ground = this.material(new LitMaterial3D({ color: 0x5c776a }));
    const island = this.geometry(createCylinder3D(3.35, 3.65, 1, 18));
    const dock = this.geometry(createBox3D(6.6, 0.14, 0.42));
    const blade = this.geometry(createBox3D(0.13, 1.65, 0.075));
    const sea = this.material(new LitMaterial3D({ color: 0x244f5d, specular: 0.7, castShadow: false }));
    this.mesh(this.geometry(createBox3D(400, 0.2, 400)), sea, 0, -0.75, 0).name = 'Still water';

    for (let district = 0; district < 49; district++) {
      const branch = new Node3D();
      const x = ((district % 7) - 3) * 7.4;
      const z = (Math.floor(district / 7) - 3) * 7.4;
      branch.setPosition(x, 0, z);
      branch.name = `District ${district + 1}`;
      this.spatialRoot.addChild(branch);
      this.mesh(island, ground, 0, -0.25, 0, branch);

      for (let home = 0; home < 8; home++) {
        const angle = (home / 8) * Math.PI * 2;
        const house = villageHouse(branch, Math.sin(angle) * 2.2, Math.cos(angle) * 2.2, 0.38, wall, roof, wood, glass, village);
        house.setRotationEuler(angle, 0, 0);
        gardenTree(branch, Math.sin(angle + 0.3) * 2.85, 0.25, Math.cos(angle + 0.3) * 2.85, 0.37, wood, leaves, village);
      }

      if (district % 7 < 6) {
        this.mesh(dock, wood, 3.7, 0.25, 0, branch);
      }

      if (district < 42) {
        this.mesh(dock, wood, 0, 0.25, 3.7, branch).setRotationEuler(Math.PI / 2, 0, 0);
      }

      this.mesh(village.box, wall, 0, 1.05, 0, branch).setScale(0.7, 2.1, 0.7);
      const rotor = new Node3D().setPosition(0, 2.15, 0.43);
      branch.addChild(rotor);
      this.rotors.push(rotor);

      for (let vane = 0; vane < 4; vane++) {
        const arm = new Node3D().setRotationEuler(0, 0, (vane * Math.PI) / 2);
        rotor.addChild(arm);
        this.mesh(blade, wood, 0, 0.8, 0, arm);
      }
    }

    const beacon = this.material(new UnlitMaterial3D({ color: 0xffd690, emissive: 0.7, castShadow: false }));
    this.mesh(this.geometry(createTorus3D(2.4, 0.1, 40, 6)), beacon, 0, 5.3, 0).name = 'The central lantern ring';
    const courierTexture = this.track(this.makeCourierTexture());

    for (let index = 0; index < 98; index++) {
      const courier = new Sprite3D(courierTexture, {
        width: 0.34,
        height: 0.65,
        billboard: 'cylindrical',
        material: this.material(new UnlitMaterial3D({ transparency: 'cutout', cullMode: 'none', castShadow: false })),
      });
      courier.name = 'Lantern keeper';
      this.spatialRoot.addChild(courier);
      this.couriers.push(courier);
    }

    const mapCamera = this.track(new Camera3D({ projection: 'orthographic', orthoHeight: 55, near: 0.1, far: 180 }));
    mapCamera.setOrbit(0, 1.35, 80);
    this.map = this.track(
      new SpatialView(this.spatialRoot, mapCamera, {
        width: 282,
        height: 204,
        environment: this.atmosphere,
        present: false,
        shadowMapSize: 1024,
        clear: new Color(0x183a47),
      }),
    );
    this.map.display.setPosition(966, 134);
    const panel = new Graphics();
    panel.fillColor = new Color(0x10232b, 0.91);
    panel.drawRectangle(952, 120, 310, 366);
    this.ui.addChild(panel, this.map.display);
    const caption = new Label('SYNCHRONIZED DISTRICT MAP', { fontSize: 11, fillColor: new Color(0xe4c891) });
    caption.setPosition(968, 350);
    this.diagnostics.setPosition(968, 376);
    this.ui.addChild(caption, this.diagnostics);
    this.command('Branches', 30, () => {
      this.mode = (this.mode + 1) % 3;
    }).position.y = 615;
    this.command('Sun', 134, () => {
      this.atmosphere.sun.direction.x *= -1;
      this.map.requestRender();
    }).position.y = 615;
    this.command('Map', 238, () => {
      this.map.onDemand = !this.map.onDemand;
      this.map.requestRender();
    }).position.y = 615;
  }

  protected override stepWorld(delta: number): void {
    if (delta === 0 || this.mode === 0) {
      return;
    }

    const count = this.mode === 1 ? 1 : this.rotors.length;

    for (let index = 0; index < count; index++) {
      const rotor = this.rotors[index]!;
      rotor.setRotationEuler(0, 0, this.elapsed * (0.55 + index * 0.013));
    }

    for (let index = 0; index < this.couriers.length; index++) {
      const district = index % 49;
      const angle = this.elapsed * 0.2 + index * 0.71;
      this.couriers[index]!.setPosition(
        ((district % 7) - 3) * 7.4 + Math.sin(angle) * 1.3,
        0.27 + Math.abs(Math.sin(this.elapsed * 5 + index)) * 0.05,
        (Math.floor(district / 7) - 3) * 7.4 + Math.cos(angle) * 1.3,
      );
    }
  }

  public override draw(context: RenderingContext): void {
    const started = performance.now();
    this.view.render(context);
    const preparation = this.view.preparationMetrics;
    const visited = preparation.nodesVisited;
    const rebuilt = preparation.worldMatricesUpdated;
    this.map.render(context);
    this.lastViewMs = performance.now() - started;
    context.render(this.root);

    if (++this.frame % 20 === 0) {
      const metrics = this.view.metrics;

      if (metrics === null) {
        return;
      }

      this.diagnostics.text = [
        `${['Still', 'One rotor + keepers', 'All rotors + keepers'][this.mode]}`,
        `${visited.toLocaleString()} nodes visited · ${rebuilt} matrices`,
        `${metrics.visibleInstances.toLocaleString()} visible · ${metrics.visibilityCacheHits} cache hits`,
        `${(metrics.instanceUploadedBytes / 1024).toFixed(1)} KiB instance uploads`,
        `${this.map.metrics?.shadowCacheHits ?? 0} shared shadow reuse`,
        `${this.lastViewMs.toFixed(2)} ms CPU / two views`,
      ].join('\n');
    }
  }

  private makeCourierTexture(): Texture {
    const canvas = document.createElement('canvas');
    canvas.width = 12;
    canvas.height = 24;
    const paint = canvas.getContext('2d')!;
    paint.fillStyle = '#e3b483';
    paint.fillRect(4, 2, 5, 5);
    paint.fillStyle = '#294c68';
    paint.fillRect(3, 8, 7, 11);
    paint.fillStyle = '#f6d67d';
    paint.fillRect(0, 12, 3, 5);
    paint.fillStyle = '#413f3a';
    paint.fillRect(3, 19, 3, 5);
    paint.fillRect(7, 19, 3, 5);

    return new Texture(canvas);
  }
}

export const app = new Application({
  backend: { type: spatialBackend() },
  scenes: { ArchipelagoScene },
  canvas: { width: 1280, height: 720, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
  clearColor: Color.black,
});
await startExample(app, () => app.start(ArchipelagoScene));
