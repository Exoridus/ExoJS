import { Application, Color, FixedResolutionCanvasSizing } from '@codexo/exojs';
import { PointLight3D } from '@codexo/exojs/lighting/3d';
import { Container, Graphics, type RenderingContext, RenderTexture } from '@codexo/exojs/rendering';
import {
  Camera3D,
  createBox3D,
  createCrystal3D,
  createCylinder3D,
  createTorus3D,
  InstancedMesh3D,
  LitMaterial3D,
  type Mesh3D,
  type SpatialPickResult,
  SpatialView,
  Sprite3D,
  TextureArray3D,
  UnlitMaterial3D,
} from '@codexo/exojs/rendering/3d';
import { Label } from '@codexo/exojs/ui';
import { startExample } from '@examples/runtime';
import { spatialBackend, SpatialShowcaseScene, surfaceTexture } from '@examples/spatial-showcase';

class ConservatoryScene extends SpatialShowcaseScene {
  protected readonly heading = 'The Aster Conservatory';
  protected readonly subtitle = '4,096 persistent instances. Two cameras. One spatial world.';
  protected readonly instructions =
    'Click a crystal or instance  ·  Right-drag orbit  ·  Scroll zoom  ·  Camera toggles perspective / orthographic';
  private secondary!: SpatialView;
  private population!: InstancedMesh3D;
  private readonly crystals: Mesh3D[] = [];
  private monitor!: RenderTexture;
  private readonly monitorContent = new Container();
  private readonly monitorText = new Label('ASTER\nRESEARCH STATION', { fontSize: 24, fillColor: new Color(0x9de5d1) });
  private autoOrbit = true;
  private selectedSlot: number | null = null;

  protected override buildWorld(): void {
    this.distance = 38;
    this.pitch = 0.6;
    this.targetY = 1.1;
    this.yaw = 0.72;
    this.atmosphere.fogColor = [0.07, 0.1, 0.19];
    this.atmosphere.fogStart = 32;
    this.atmosphere.fogEnd = 100;
    this.view.clear = new Color(0x29354d);
    this.atmosphere.sun.color = [0.72, 0.83, 1];
    this.atmosphere.sun.intensity = 1.1;
    this.atmosphere.ambientIntensity = 0.72;
    this.atmosphere.shadowExtent = 25;
    const stone = this.material(new LitMaterial3D({ texture: this.track(surfaceTexture('stone')), color: 0xb9c8cf, specular: 0.1 }));
    const dark = this.material(new LitMaterial3D({ color: 0x294351, specular: 0.5 }));
    const gold = this.material(new LitMaterial3D({ color: 0xcda96e, specular: 1.2 }));
    this.mesh(this.geometry(createCylinder3D(13.5, 13.5, 0.8, 80)), dark, 0, -0.5, 0).name = 'Circular conservatory foundation';
    this.mesh(this.geometry(createCylinder3D(12.8, 12.8, 0.15, 80)), stone, 0, 0, 0);
    this.mesh(this.geometry(createTorus3D(10.5, 0.08, 100, 8)), gold, 0, 0.2, 0);
    const column = this.geometry(createCylinder3D(0.35, 0.27, 4.7, 16, { fluteDepth: 0.08 }));

    for (let index = 0; index < 14; index++) {
      const angle = (index / 14) * Math.PI * 2;
      const x = Math.sin(angle) * 11;
      const z = Math.cos(angle) * 11;
      this.mesh(column, stone, x, 2.4, z).name = 'Fluted column';
      this.mesh(this.geometry(createBox3D(0.95, 0.2, 0.95)), gold, x, 4.8, z);
    }

    this.mesh(this.geometry(createTorus3D(11, 0.16, 100, 10)), gold, 0, 5, 0);
    const ring = this.mesh(this.geometry(createTorus3D(3.9, 0.11, 72, 10)), gold, 0, 4, 0);
    ring.setRotationEuler(0, 0.7, 0.25);
    this.crystals.push(ring);
    const pool = this.material(
      new LitMaterial3D({ color: 0x308594, opacity: 0.7, transparency: 'sorted', castShadow: false, cullMode: 'none', specular: 1.6 }),
    );
    this.mesh(this.geometry(createCylinder3D(4.5, 4.5, 0.18, 60)), pool, 0, 0.22, 0).name = 'Transparent reflecting pool';
    const crystal = this.geometry(createCrystal3D(0.65, 2.4, 6));

    for (let index = 0; index < 7; index++) {
      const angle = (index / 7) * Math.PI * 2;
      const material = this.material(new LitMaterial3D({ color: index % 2 === 0 ? 0x64d9d2 : 0x9e91dd, emissive: 0.25, specular: 1.8 }));
      const object = this.mesh(crystal, material, Math.sin(angle) * 3, 1.8 + (index % 2), Math.cos(angle) * 3);
      object.name = `Aster specimen ${index + 1}`;
      this.crystals.push(object);
    }

    const palette = [
      [66, 122, 113, 255],
      [95, 155, 141, 255],
      [130, 113, 174, 255],
      [184, 155, 95, 255],
    ];
    const layers = palette.map(
      color =>
        new Uint8Array(
          Array.from({ length: 16 * 16 }, (_, index) =>
            color.map((value, channel) => (channel === 3 ? value : Math.min(255, value + (index % 7)))),
          ).flat(),
        ),
    );
    const textureArray = this.track(new TextureArray3D(16, 16, layers));
    this.population = new InstancedMesh3D(
      this.geometry(createCrystal3D(0.055, 0.38, 4)),
      this.material(new LitMaterial3D({ specular: 0.1 })),
      { initialCapacity: 4096, textures: { textures: [], textureArray } },
    );

    for (let index = 0; index < 4096; index++) {
      const angle = index * 2.399963;
      const radius = 5.3 + Math.sqrt(index / 4096) * 4.3;
      this.population.add({
        position: { x: Math.sin(angle) * radius, y: 0.3, z: Math.cos(angle) * radius },
        scale: { x: 1, y: 0.7 + (index % 11) * 0.07, z: 1 },
        texSlot: index % 4,
        userId: index,
      });
    }

    this.population.name = 'Persistent texture-array garden';
    this.spatialRoot.addChild(this.population);
    const light = new PointLight3D({ position: { x: 0, y: 3, z: 0 }, color: [0.2, 0.9, 0.85], radius: 11, intensity: 3 });
    this.atmosphere.pointLights.push(light);
    this.monitor = this.track(new RenderTexture(256, 128));
    const panel = new Graphics();
    panel.fillColor = new Color(0x102630);
    panel.drawRectangle(0, 0, 256, 128);
    this.monitorText.setPosition(18, 17);
    this.monitorContent.addChild(panel, this.monitorText);
    this.track(this.monitorContent);
    const display = new Sprite3D(this.monitor, {
      width: 3.6,
      height: 1.8,
      material: this.material(new UnlitMaterial3D({ emissive: 0.4, cullMode: 'none' })),
    });
    display.setPosition(-5.3, 1, 6.6);
    display.name = 'Live native 2D screen in a spatial object';
    this.spatialRoot.addChild(display);
    const camera = this.track(new Camera3D({ projection: 'orthographic', orthoHeight: 28, near: 0.1, far: 100 }));
    camera.setOrbit(0, 1.42, 30, 0, 0, 0);
    this.secondary = this.track(
      new SpatialView(this.spatialRoot, camera, {
        width: 384,
        height: 256,
        environment: this.atmosphere,
        present: false,
        clear: new Color(0x172b37),
      }),
    );
    this.secondary.display.setPosition(990, 150);
    this.secondary.display.width = 256;
    this.secondary.display.height = 171;
    this.root.addChild(this.secondary.display);
    this.secondary.display.interactive = true;
    this.secondary.display.onPointerDown.add(event => this.onPick(this.secondary.pickFromDisplay(event.x - 990, event.y - 150, false)));
    const miniLabel = new Label('ORTHOGRAPHIC / SHARED SCENE', { fontSize: 10, fontWeight: '700', fillColor: new Color(0xe4c891) });
    miniLabel.setPosition(990, 132);
    this.ui.addChild(miniLabel);
    this.command('Orbit', 934, () => {
      this.autoOrbit = !this.autoOrbit;
    });
  }

  protected override stepWorld(delta: number): void {
    if (this.autoOrbit) {
      this.yaw += delta * 0.035;
    }

    for (let index = 0; index < this.crystals.length; index++) {
      const crystal = this.crystals[index];

      if (crystal === undefined) {
        continue;
      }

      crystal.setRotationEuler(this.elapsed * 0.24 + index, index === 0 ? 0.7 : 0, index === 0 ? 0.25 : 0);
    }
  }

  protected override beforeSpatial(context: RenderingContext): void {
    context.renderTo(this.monitorContent, { target: this.monitor, clear: new Color(0x102630), view: this.monitor.view });
    this.secondary.render(context);
  }

  protected override onPick(hit: SpatialPickResult | null): void {
    super.onPick(hit);

    if (this.selectedSlot !== null) {
      this.population.setColor(this.selectedSlot, 1, 1, 1);
      this.selectedSlot = null;
    }

    if (hit?.node === this.population && hit.instanceSlot !== null) {
      this.selectedSlot = hit.instanceSlot;
      this.population.setColor(hit.instanceSlot, 3, 1.5, 0.2);
    }

    if (hit !== null) {
      this.monitorText.text = `SELECTED\n${hit.instanceId === null ? (hit.node.name ?? 'Spatial object').slice(0, 16) : `GARDEN #${hit.instanceId}`}`;
    }
  }
}

export const app = new Application({
  backend: { type: spatialBackend() },
  scenes: { ConservatoryScene },
  canvas: { width: 1280, height: 720, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
  clearColor: Color.black,
});
await startExample(app, () => app.start(ConservatoryScene));
