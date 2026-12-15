import {
  Application,
  BlendModes,
  Color,
  FixedResolutionCanvasSizing,
  Graphics,
  Keyboard,
  Random,
  Scene,
  type Seconds,
  Text,
  Time,
} from '@codexo/exojs';
import { GpuParticleProgram, GpuTrailParticles, ParticleRenderOutput, ParticleSystem, QuadParticles } from '@codexo/exojs/vfx';
import { demoPanel, slider, startExample, toggle } from '@examples/runtime';

const controls = {
  rate: slider('Launches / second', { min: 0.3, max: 5, step: 0.1, value: 1.7 }),
  trails: toggle('GPU ribbons', true),
  points: toggle('Shared quad output', true),
  automatic: toggle('Automatic', true),
};

class GpuNativeFireworksScene extends Scene {
  private readonly random = new Random(2244);
  private readonly population = new ParticleSystem({
    capacity: 8192,
    render: new GpuTrailParticles({ points: 8, width: 0.7, interval: 1 / 45 }),
    gpuProgram: new GpuParticleProgram({
      eventCapacity: 2048,
      maxDepth: 3,
      attributes: { temperature: 'f32', material: 'u32' },
      stages: [
        {
          lifetime: [0.8, 1.3],
          velocityX: [-35, 35],
          velocityY: [-390, -330],
          accelerationY: 120,
          scaleX: 3,
          scaleY: 3,
          color: 0xffc7eaff,
          attributes: { temperature: 1200, material: 1 },
          events: [{ on: 'death', stage: 1, count: 32, inheritVelocity: 0.1, inheritAttributes: ['temperature', 'material'] }],
        },
        {
          lifetime: [0.65, 1.05],
          velocityX: [-200, 200],
          velocityY: [-170, 170],
          accelerationY: 110,
          drag: 0.45,
          scaleX: 2,
          scaleY: 2,
          color: 0xffffb16e,
          events: [{ on: 'death', stage: 2, count: 6, inheritVelocity: 0.5 }],
        },
        {
          lifetime: [0.4, 1],
          velocityX: [-22, 22],
          velocityY: [-28, 12],
          accelerationY: 80,
          drag: 0.6,
          scaleX: 1.2,
          scaleY: 1.2,
          color: 0xffcddfff,
        },
      ],
    }),
  });
  private readonly points = new ParticleRenderOutput(this.population, { render: new QuadParticles() });
  private panel!: ReturnType<typeof demoPanel<typeof controls>>;
  private timer = 0;
  private statusTime = 0;
  private inspectionPending = false;
  private seed = 42;
  private disposed = false;

  public override init(): void {
    const backdrop = new Graphics();
    backdrop.fillColor = new Color(0x182439);
    backdrop.drawRectangle(0, 558, 1280, 162);
    backdrop.lineColor = new Color(0x344c6c);
    backdrop.lineWidth = 1;
    backdrop.drawLine(0, 558, 1280, 558);
    const title = new Text('GPU NATIVE / ONE POPULATION', {
      fontFamily: 'system-ui',
      fontSize: 26,
      fontWeight: '700',
      fillColor: new Color(0xe9efff),
    });
    title.setPosition(42, 30);
    const caption = new Text('Shell -> fragment -> ember | Device events + ribbon history + shared quad output', {
      fontFamily: 'system-ui',
      fontSize: 15,
      fillColor: new Color(0x9cadc9),
    });
    caption.setPosition(42, 72);
    this.population.blendMode = BlendModes.Additive;
    this.points.blendMode = BlendModes.Additive;
    this.root.addChild(backdrop, this.population, this.points, title, caption);
    this.population.prepareParticleBackend(this.app.backend);
    this.panel = demoPanel({
      scene: this,
      title: 'DEVICE-OWNED FIREWORKS',
      layout: 'bar',
      hint: 'WebGPU compute owns allocation, lifetime and child events. Diagnostics read back twice a second; playback never waits for them.',
      controls,
      actions: {
        Launch: () => this.launch(),
        '1024 fragments': () => this.population.emitGpu(1024, { stage: 1, x: 640, y: 310, seed: this.seed++ }),
        Clear: () => this.population.clearParticles(),
      },
    });
    this.inputs.onTrigger(Keyboard.Space, () => this.launch());
    this.launch();
  }

  public override update(delta: Seconds): void {
    this.timer -= delta;
    this.population.visible = this.panel.values.trails;
    this.points.visible = this.panel.values.points;

    if (this.panel.values.automatic && this.timer <= 0) {
      this.launch();
    }

    this.population.update(Time.seconds(Math.min(delta, 1 / 15)));
    this.statusTime += delta;

    if (this.statusTime >= 0.5 && !this.inspectionPending && this.population.gpuPopulation !== null) {
      this.statusTime = 0;
      this.inspectionPending = true;
      void this.population
        .readGpuDiagnostics()
        .then(stats => {
          if (!this.disposed) {
            const bytes = this.population.gpuPopulation?.byteLength ?? 0;
            this.panel.status(
              `WebGPU compute | ${stats.alive} alive / 8192 | ${stats.free} free | ${stats.events} GPU events | dropped ${stats.droppedEvents + stats.droppedAllocations} | ${(bytes / 1048576).toFixed(2)} MiB population | 2 render outputs / 1 simulation`,
            );
          }
        })
        .catch(() => {
          // Clear or scene destruction cancels an outstanding diagnostic snapshot.
        })
        .finally(() => {
          this.inspectionPending = false;
        });
    }
  }

  public override destroy(): void {
    this.disposed = true;
    this.panel.dispose();
    super.destroy();
  }

  private launch(): void {
    this.timer = 1 / this.panel.values.rate;
    this.population.emitGpu(1, { x: 260 + this.random.next() * 760, y: 555, seed: this.seed++ });
  }
}

const app = new Application({
  scenes: { GpuNativeFireworksScene },
  backend: { type: 'webgpu' },
  canvas: { width: 1280, height: 720, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
  clearColor: new Color(0x080e1d),
});
await startExample(app, () => app.start(GpuNativeFireworksScene));
