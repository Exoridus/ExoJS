import { Application, Color, FixedResolutionCanvasSizing } from '@codexo/exojs';
import {
  createCylinder3D,
  createSphere3D,
  createTorus3D,
  GeometryLod,
  LitMaterial3D,
  type Mesh3D,
  UnlitMaterial3D,
} from '@codexo/exojs/spatial';
import { startExample } from '@examples/runtime';
import { spatialBackend, SpatialShowcaseScene } from '@examples/spatial-showcase';

class OrreryScene extends SpatialShowcaseScene {
  protected readonly heading = 'The Solar Foundry';
  protected readonly subtitle = 'Follow the orbit rings as their silhouettes shrink. Toggle full detail to compare.';
  protected readonly instructions = 'Right-drag to orbit · Scroll to zoom · Camera changes projection';
  private readonly rings: Mesh3D[] = [];
  private readonly levels = [128, 64, 32, 16].map(n => this.geometry(createTorus3D(2.4, 0.12, n, n / 2)));
  // Sum the chord deviations along both circular axes of each authored ring.
  private readonly lod = new GeometryLod(
    [0, ...[64, 32, 16].map(n => 2.52 * (1 - Math.cos(Math.PI / n)) + 0.12 * (1 - Math.cos((2 * Math.PI) / n)))],
    2.53,
  );
  private adaptive = true;

  protected override buildWorld(): void {
    this.distance = 12;
    this.minimumDistance = 6;
    this.maximumDistance = 48;
    this.pitch = 0.28;
    this.targetY = 3.4;
    this.view.clear = new Color(0x102335);
    this.atmosphere.fogColor = [0.06, 0.14, 0.21];
    this.atmosphere.fogStart = 45;
    const brass = this.material(new LitMaterial3D({ color: 0xf9b454, specular: 0.85 }));
    const enamel = this.material(new LitMaterial3D({ color: 0x208990, specular: 0.65 }));
    const stone = this.material(new LitMaterial3D({ color: 0x355169 }));
    const light = this.material(new UnlitMaterial3D({ color: 0xffe6a3, emissive: 0.35 }));
    this.mesh(this.geometry(createCylinder3D(15, 15, 0.4, 96)), stone, 0, -0.2, 0);
    this.mesh(this.geometry(createCylinder3D(3, 2.7, 0.48, 80, { fluteDepth: 0.08 })), enamel, 0, 0.24, 0);
    this.mesh(this.geometry(createCylinder3D(2.78, 2.78, 0.1, 80)), brass, 0, 0.53, 0);
    this.mesh(this.geometry(createCylinder3D(0.13, 0.13, 3, 24)), brass, 0, 2, 0);
    this.mesh(this.geometry(createSphere3D(0.74, 48, 32)), light, 0, 3.4, 0);
    const bead = this.geometry(createSphere3D(0.23));

    for (let i = 0; i < 5; i++) {
      const ring = this.mesh(this.levels[0]!, i % 2 === 0 ? brass : enamel, 0, 3.4, 0);
      ring.setScale(1 - i * 0.12);
      this.rings.push(ring);
      this.mesh(bead, light, 2.4, 0, 0, ring);
    }

    const pillar = this.geometry(createCylinder3D(0.52, 0.39, 4, 12, { fluteDepth: 0.05 }));
    const cap = this.geometry(createCylinder3D(0.56, 0.56, 0.18, 24));

    for (let i = 0; i <= 24; i++) {
      const angle = ((i - 12) * Math.PI) / 24 + this.yaw;
      const x = -10 * Math.sin(angle);
      const z = -10 * Math.cos(angle);
      this.mesh(pillar, stone, x, 2, z);
      this.mesh(cap, brass, x, 4, z);
    }

    const button = this.command('Full detail', 934, () => {
      this.adaptive = !this.adaptive;
      button.label = this.adaptive ? 'Full detail' : 'Adaptive';
    });
  }

  protected override stepWorld(): void {
    for (const [index, ring] of this.rings.entries()) {
      ring.setRotationEuler(this.elapsed * 0.22 + index * 1.1, 0.35 + index * 0.31, this.elapsed * 0.12);
    }
  }

  protected override beforeSpatial(): void {
    const level = this.adaptive ? this.lod.select(this.camera, this.rings[0]!.getWorldMatrix(), 720, 2) : 0;
    const geometry = this.levels[level]!;

    for (const ring of this.rings) {
      ring.geometry = geometry;
    }

    this.status.text = `${this.app.backend.backendType.toUpperCase()}  ·  ${this.adaptive ? 'Adaptive' : 'Full detail'}  ·  Level ${level}  ·  ${(geometry.indexCount / 3) * this.rings.length} ring triangles  ·  ${(this.adaptive ? this.lod.pixelError : 0).toFixed(2)} px estimated error`;
  }
}
export const app = new Application({
  backend: { type: spatialBackend() },
  scenes: { OrreryScene },
  canvas: { width: 1280, height: 720, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
  clearColor: Color.black,
});
await startExample(app, () => app.start(OrreryScene));
