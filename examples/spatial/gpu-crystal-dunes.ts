import { Application, Color, FixedResolutionCanvasSizing } from '@codexo/exojs';
import { Graphics, type RenderingContext } from '@codexo/exojs/rendering';
import {
  createBox3D,
  createCrystal3D,
  createTorus3D,
  InstancedMesh3D,
  LitMaterial3D,
  type SpatialViewOptions,
  UnlitMaterial3D,
} from '@codexo/exojs/spatial';
import { gpuSpatialVisibility } from '@codexo/exojs/spatial';
import { Label } from '@codexo/exojs/ui';
import { startExample } from '@examples/runtime';
import { spatialBackend, SpatialShowcaseScene } from '@examples/spatial-showcase';

/** Both strategies consume exactly the same persistent population on the application's own backend. */
class CrystalDunesScene extends SpatialShowcaseScene {
  protected readonly heading = 'The Luminous Expanse';
  protected readonly subtitle = 'A persistent crystal landscape, viewed through native CPU or GPU visibility.';
  protected readonly instructions = 'Right-drag orbit · Scroll zoom · Strategy compares execution · Population adds distant dunes';
  protected override readonly viewOptions: Partial<SpatialViewOptions> = { gpuVisibility: gpuSpatialVisibility };
  private population!: InstancedMesh3D;
  private readonly diagnostics = new Label('', { fontSize: 13, fillColor: new Color(0xe4efdf) });
  private readonly counts = [16_384, 65_536, 100_000];
  private countIndex = 0;
  private orbit = true;
  private frame = 0;

  protected override buildWorld(): void {
    this.distance = 35;
    this.pitch = 0.4;
    this.targetY = 1;
    this.yaw = 0.7;
    this.camera.fovY = 0.78;
    this.camera.far = 250;
    this.atmosphere.shadowEnabled = false;
    this.atmosphere.ambientIntensity = 0.75;
    this.atmosphere.sun.color = [0.75, 0.86, 1];
    this.atmosphere.sun.intensity = 0.9;
    // Linear-light haze approaches the dark sky beyond the distant dunes.
    this.atmosphere.fogColor = [0.0033, 0.008, 0.0296];
    this.atmosphere.fogStart = 50;
    this.atmosphere.fogEnd = 150;
    this.atmosphere.fogDensity = 1;
    this.view.clear = new Color(0x0b1630);
    const stone = this.material(new LitMaterial3D({ color: 0x152a3a, specular: 0.2 }));
    this.mesh(this.geometry(createBox3D(600, 0.5, 600)), stone, 0, -0.5, 0);
    const gold = this.material(new UnlitMaterial3D({ color: 0xe9c889, emissive: 0.6 }));
    this.mesh(this.geometry(createTorus3D(8, 0.035, 96, 5)), gold, 0, 0.06, 0);
    this.mesh(this.geometry(createTorus3D(10.5, 0.035, 96, 5)), gold, 0, 0.06, 0);
    this.population = new InstancedMesh3D(
      this.geometry(createCrystal3D(0.13, 1.2, 4)),
      this.material(new LitMaterial3D({ emissive: 0.2, specular: 1.3, castShadow: false })),
      { initialCapacity: this.counts[0], visibility: 'auto' },
    );
    this.population.name = 'Persistent luminous crystal dunes';
    this.spatialRoot.addChild(this.population);
    this.fillPopulation();
    const panel = new Graphics();
    panel.fillColor = new Color(0x0b192c, 0.9);
    panel.drawRectangle(30, 134, 365, 185);
    this.diagnostics.setPosition(47, 150);
    this.ui.addChild(panel, this.diagnostics);
    this.command('Strategy', 30, () => {
      this.population.visibility = this.population.visibility === 'auto' ? 'cpu' : this.population.visibility === 'cpu' ? 'gpu' : 'auto';
    }).position.y = 615;
    this.command('Population', 134, () => {
      this.countIndex = (this.countIndex + 1) % this.counts.length;
      this.fillPopulation();
    }).position.y = 615;
    this.command('Orbit', 238, () => {
      this.orbit = !this.orbit;
    }).position.y = 615;
  }

  private fillPopulation(): void {
    const count = this.counts[this.countIndex]!;
    this.population.clear();
    this.population.reserve(count);
    // Consecutive slots are local tiles, so the portable cluster tree can reject whole distant districts.
    const tiles = Math.ceil(Math.sqrt(count / 64));

    for (let index = 0; index < count; index++) {
      const tile = Math.floor(index / 64);
      const local = index % 64;
      const x = ((tile % tiles) - (tiles - 1) / 2) * 4 + ((local % 8) - 3.5) * 0.5;
      const z = (Math.floor(tile / tiles) - (tiles - 1) / 2) * 4 + (Math.floor(local / 8) - 3.5) * 0.5;
      const radius = Math.hypot(x, z);
      const height = 0.25 + (Math.sin(x * 0.17) * Math.cos(z * 0.19) + 1) * 0.7;
      const scale = radius < 10.8 ? 0.13 : 0.6 + ((index * 37) % 97) / 150;
      const slot = this.population.add({ position: { x, y: 0, z }, scale: { x: scale, y: height * scale, z: scale } });
      const tint = (Math.sin(x * 0.07 + z * 0.09) + 1) / 2;
      this.population.setColor(slot, 0.22 + tint * 0.7, 0.75 - tint * 0.28, 0.88);
    }
  }

  protected override stepWorld(delta: number): void {
    if (this.orbit) {
      this.yaw += delta * 0.075;
    }
  }

  public override draw(context: RenderingContext): void {
    const started = performance.now();
    this.view.render(context);
    const cpu = performance.now() - started;
    context.render(this.root);

    if (++this.frame % 20 === 0) {
      const metrics = this.view.metrics;

      if (metrics === null) {
        return;
      }

      const gpu = metrics.visibilityCounts === 'gpu-pending';
      this.diagnostics.text = [
        `${this.population.activeCount.toLocaleString()} crystals · requested ${this.population.visibility}`,
        gpu
          ? 'WebGPU compute + native indirect draws'
          : `${this.app.backend.backendType.toUpperCase()} · ${this.population.lastVisibilityStrategy} CPU culling`,
        gpu
          ? 'Visible count stays on the device; no frame readback'
          : `${metrics.visibleInstances.toLocaleString()} visible · ${metrics.culledInstances.toLocaleString()} culled`,
        `${metrics.gpuVisibilityDispatches} compute dispatches · ${metrics.gpuIndirectDrawCalls} indirect draws`,
        `${(metrics.totalUploadedBytes / 1024).toFixed(1)} KiB uploaded · ${metrics.visibilityCacheHits} cache hits`,
        `${cpu.toFixed(2)} ms view CPU · render completion excluded`,
        'WebGL2 uses the native CPU fallback.',
      ].join('\n');
      this.status.text = `${this.population.activeCount.toLocaleString()} persistent instances · stable identities · camera-only updates · no GPU readback`;
    }
  }
}

export const app = new Application({
  backend: { type: spatialBackend() },
  scenes: { CrystalDunesScene },
  canvas: { width: 1280, height: 720, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
  clearColor: Color.black,
});
await startExample(app, () => app.start(CrystalDunesScene));
