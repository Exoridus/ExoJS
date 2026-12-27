import { Application, Color, FixedResolutionCanvasSizing, Scene, type Seconds } from '@codexo/exojs';
import { Container, Graphics, type RenderingContext, Text } from '@codexo/exojs/rendering';
import { DensitySurface, EnergyBeam, MetaballField } from '@codexo/exojs/vfx';
import { demoPanel, slider, startExample, toggle } from '@examples/runtime';

const controls = {
  energy: slider('Arc displacement', { min: 0, max: 45, step: 1, value: 20 }),
  threshold: slider('Surface threshold', { min: 0.6, max: 2, step: 0.05, value: 1 }),
  speed: slider('Playback rate', { min: -2, max: 2, step: 0.1, value: 1 }),
  animate: toggle('Animate', true),
};

/** Ordinary native attachments, analytic geometry and a shared GPU density surface. */
class AnalyticEnergyScene extends Scene {
  private readonly backdrop = new Container();
  private readonly foreground = new Container();
  private readonly start = new Container();
  private readonly end = new Container();
  private readonly beam = new EnergyBeam({ segments: 64, branches: 5, seed: 2207, thickness: 3.2 });
  private readonly balls = new MetaballField({ width: 256, height: 224, capacity: 8, bounds: { x: 630, y: 70, width: 520, height: 440 } });
  private readonly surface = new DensitySurface(this.balls.field, { color: [0.09, 0.7, 0.32], resolution: 1, emission: 0.08 });
  private panel!: ReturnType<typeof demoPanel<typeof controls>>;
  private time = 0;
  private statusTime = 0;

  public override init(): void {
    this.track(this.balls);
    this.track(this.surface);
    this.track(this.backdrop);
    this.track(this.foreground);
    const grid = new Graphics();
    grid.lineColor = new Color(0x1b2b3c);
    grid.lineWidth = 1;

    for (let x = 20; x < 1200; x += 40) {
      grid.drawLine(x, 70, x, 500);
    }

    for (let y = 100; y < 510; y += 40) {
      grid.drawLine(20, y, 1180, y);
    }

    this.backdrop.addChild(grid);
    this.start.setPosition(100, 280);
    this.end.setPosition(540, 270);

    for (const node of [this.start, this.end]) {
      const marker = new Graphics();
      marker.fillColor = new Color(0x101d30);
      marker.lineColor = new Color(0x69caff);
      marker.lineWidth = 2;
      marker.drawCircle(0, 0, 17);
      marker.fillColor = new Color(0xdaf6ff);
      marker.drawCircle(0, 0, 5);
      node.addChild(marker);
    }

    this.beam.connectAttachments(this.start, this.end);
    this.foreground.addChild(this.beam, this.start, this.end);
    this.foreground.addChild(
      new Text('01 / ELECTRICAL CONNECTION', { fontSize: 16, fillColor: new Color(0x8bcfff), fontFamily: 'monospace' }).setPosition(40, 35),
      new Text('02 / IMPLICIT DENSITY SURFACE', { fontSize: 16, fillColor: new Color(0x77dda1), fontFamily: 'monospace' }).setPosition(
        650,
        35,
      ),
      new Text('Borrowed moving attachments / 3 ribbon layers', { fontSize: 14, fillColor: new Color(0x9aafc4) }).setPosition(40, 505),
      new Text('GPU field / native isosurface / no gas solver', { fontSize: 14, fillColor: new Color(0x9aafc4) }).setPosition(650, 505),
    );
    this.panel = demoPanel({
      scene: this,
      title: 'ANALYTIC ENERGY + SURFACES',
      layout: 'bar',
      controls,
      hint: 'Reverse the rate to scrub both analytic effects. Arc geometry runs on the CPU; density evaluation and shading run on the GPU.',
      actions: {
        Replay: () => {
          this.time = 0;
        },
      },
    });
    this.pose();
  }

  public override update(delta: Seconds): void {
    if (this.panel.values.animate) {
      this.time += Math.min(delta, 1 / 15) * this.panel.values.speed;
    }

    this.beam.amplitude = this.panel.values.energy;
    this.surface.threshold = this.panel.values.threshold;
    this.pose();
    this.statusTime += delta;

    if (this.statusTime > 0.2) {
      this.statusTime = 0;
      this.panel.status(
        `Backend ${this.app.backend.backendType} | Analytic CPU mesh ${this.beam.vertexCount / 3} triangles | GPU field 256 x 224, ${this.balls.count}/8 sources | Textures ${Math.round((this.balls.memoryBytes + this.surface.memoryBytes) / 1024)} KiB`,
      );
    }
  }

  public override draw(context: RenderingContext): void {
    context.render(this.backdrop);
    this.balls.render(context.backend);
    this.surface.execute(context);
    context.render(this.foreground);
    super.draw(context);
  }

  public override destroy(): void {
    this.panel?.dispose();
    super.destroy();
  }

  private pose(): void {
    this.start.setPosition(100 + Math.sin(this.time * 0.7) * 30, 275 + Math.sin(this.time) * 110);
    this.end.setPosition(515 + Math.sin(this.time * 0.6) * 30, 275 + Math.cos(this.time * 0.9) * 120);
    this.beam.evaluate(this.time);

    for (let index = 0; index < 6; index++) {
      const phase = this.time * (0.32 + index * 0.06) + (index * Math.PI) / 3;
      this.balls.set(index, {
        x: 890 + Math.cos(phase) * (75 + index * 9),
        y: 285 + Math.sin(phase * 1.21) * (60 + index * 5),
        radius: 32 + index * 2,
      });
    }
  }
}

const app = new Application({
  scenes: { AnalyticEnergyScene },
  canvas: { width: 1200, height: 720, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
  clearColor: new Color(0x080f1c),
});

await startExample(app, () => app.start(AnalyticEnergyScene));
