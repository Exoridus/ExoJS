import { Application, Color, FixedResolutionCanvasSizing, Scene, type Seconds } from '@codexo/exojs';
import { DensityMedium, FieldEmission, LightmapLighting, OccluderComponent, PointLight } from '@codexo/exojs/lighting/2d';
import { Graphics, type RenderingContext } from '@codexo/exojs/rendering';
import { FluidField, FluidObstacle, FluidRenderer, FluidSource } from '@codexo/exojs/vfx';
import { type DemoPanel, demoPanel, slider, startExample, toggle } from '@examples/runtime';

const controls = {
  wind: slider('Wind', { min: -90, max: 90, step: 1, value: 25 }),
  extinction: slider('Extinction', { min: 0, max: 0.04, step: 0.001, value: 0.018 }),
  glow: slider('Fog glow', { min: 0, max: 1.5, step: 0.05, value: 0.4 }),
  moving: toggle('Moving obstacle / lights', true),
};

class DensityLightingScene extends Scene {
  private readonly fluid = new FluidField({
    width: 160,
    height: 72,
    bounds: { x: 0, y: 0, width: 1200, height: 520 },
    pressureIterations: 24,
    densityDissipation: 0.12,
    buoyancy: 0,
    vorticity: 10,
  });
  private readonly display = new FluidRenderer(this.fluid, { mode: 'fog', color: [0.65, 0.72, 0.8], opacity: 0.6, detail: 0.15 });
  private readonly medium = new DensityMedium(this.fluid.scalars, { extinction: [0.014, 0.018, 0.022], samples: 24 });
  // The same density also emits a faint cyan light that spreads 80 units around the fog.
  private readonly glow = new FieldEmission(this.fluid.scalars, { channel: 0, color: [0.35, 0.75, 1], intensity: 0.4, radius: 80 });
  private readonly source = new FluidSource({ x: 390, y: 340, radius: 90, density: 3, velocityY: -30 });
  private readonly obstacle = new FluidObstacle({ x: 650, y: 245, radius: 42 });
  private readonly lamp = new PointLight({ color: new Color(0xffdca0), radius: 1100, intensity: 1.8, softness: 0.15 });
  private readonly fill = new PointLight({ color: new Color(0x67bdff), radius: 630, intensity: 0.7 });
  private readonly marker = new Graphics();
  private readonly lampMarker = new Graphics();
  private panel!: DemoPanel<typeof controls>;
  private time = 0;
  private simulationPaused = false;
  private statusTime = 0;

  public override init(): void {
    this.track(this.fluid);
    this.track(this.display);
    this.fluid.addSource(this.source).addObstacle(this.obstacle);
    this.systems.add(
      new LightmapLighting({ ambient: new Color(0x121820), lightResolution: 0.5, densityMedium: this.medium, fieldEmission: this.glow }),
    );
    const floor = this.track(new Graphics());
    floor.fillColor = new Color(0x8895a4);
    floor.drawRectangle(0, 0, 1200, 520);
    floor.fillColor = new Color(0x65727e);

    for (let x = 0; x < 1200; x += 60) {
      floor.drawRectangle(x, 0, 2, 520);
    }

    for (let y = 0; y < 520; y += 60) {
      floor.drawRectangle(0, y, 1200, 2);
    }

    this.marker.fillColor = new Color(0x243345);
    this.marker.drawCircle(0, 0, this.obstacle.radius);
    this.marker.addComponent(
      new OccluderComponent({
        points: Array.from({ length: 32 }, (_, index) => {
          const angle = (index / 32) * Math.PI * 2;

          return { x: Math.cos(angle) * this.obstacle.radius, y: Math.sin(angle) * this.obstacle.radius };
        }),
      }),
    );
    this.lampMarker.fillColor = new Color(0xfff0cc);
    this.lampMarker.drawCircle(0, 0, 12);
    this.root.addChild(floor, this.marker, this.lamp, this.fill, this.lampMarker);
    this.lamp.setPosition(135, 220);
    this.fill.setPosition(1080, 120);
    this.panel = demoPanel({
      scene: this,
      title: 'DENSITY / NATIVE LIGHT TRANSPORT',
      layout: 'bar',
      controls,
      hint: 'One live GPU density field drives fog, direct-light extinction and, through FieldEmission, a faint glow. Set extinction or glow to zero to compare.',
      actions: {
        'Pause / Resume': () => {
          this.simulationPaused = !this.simulationPaused;
        },
        Reset: () => this.fluid.reset(),
      },
    });
    this.fluid.impulse({ x: 470, y: 270, radius: 120, density: 2.4, velocityX: 20 });
  }

  public override update(delta: Seconds): void {
    const dt = this.simulationPaused ? 0 : Math.min(delta, 1 / 15);
    this.time += dt;
    this.fluid.windX = this.panel.values.wind;
    const extinction = this.panel.values.extinction;
    this.medium.extinction = [extinction * 0.78, extinction, extinction * 1.22];
    const phase = this.panel.values.moving ? this.time : 0;
    const previousX = this.obstacle.x;
    const previousY = this.obstacle.y;
    this.obstacle.x = 630 + Math.sin(phase * 0.6) * 120;
    this.obstacle.y = 250 + Math.sin(phase * 0.9) * 85;
    this.obstacle.velocityX = dt > 0 ? (this.obstacle.x - previousX) / dt : 0;
    this.obstacle.velocityY = dt > 0 ? (this.obstacle.y - previousY) / dt : 0;
    this.marker.setPosition(this.obstacle.x, this.obstacle.y);
    this.lamp.y = 220 + Math.sin(phase * 0.5) * 80;
    this.lampMarker.setPosition(this.lamp.x, this.lamp.y);
    this.glow.intensity = this.panel.values.glow;
    this.fluid.update(dt);
    this.statusTime += delta;

    if (this.statusTime > 0.25) {
      this.statusTime = 0;
      this.panel.status(
        `${this.app.backend.backendType} GPU simulation | ${this.fluid.width} x ${this.fluid.height} | ${this.medium.samples} extinction samples | ${this.fluid.stats.lastPasses} simulation passes | ${(this.fluid.stats.memoryBytes / 1048576).toFixed(1)} MiB fields`,
      );
    }
  }

  public override draw(context: RenderingContext): void {
    this.fluid.execute(context.backend);
    context.render(this.root);
    this.display.time = this.fluid.stats.simulationTime;
    this.display.render(context);
  }
}

const app = new Application({
  scenes: { DensityLightingScene },
  canvas: { width: 1200, height: 720, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
  clearColor: Color.black,
});
await startExample(app, () => app.start(DensityLightingScene));
