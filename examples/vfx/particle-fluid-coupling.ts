import {
  Application,
  BlendModes,
  Color,
  Container,
  FixedResolutionCanvasSizing,
  Graphics,
  type RenderingContext,
  Scene,
  type Seconds,
  Text,
  Time,
} from '@codexo/exojs';
import { FluidField, FluidRenderer, FluidSource, GpuParticleProgram, ParticleFieldContribution, ParticleSystem } from '@codexo/exojs/vfx';
import { demoPanel, slider, startExample, toggle } from '@examples/runtime';

const controls = {
  wind: slider('Shared wind', { min: -100, max: 100, step: 1, value: 32 }),
  influence: slider('Fluid -> particles', { min: 0, max: 4, step: 0.1, value: 1.4 }),
  density: slider('Particles -> density', { min: 0, max: 8, step: 0.2, value: 2.8 }),
  temperature: slider('Particles -> heat', { min: 0, max: 1200, step: 20, value: 680 }),
  moving: toggle('Moving emitter', true),
};

class ParticleFluidCouplingScene extends Scene {
  private readonly backdrop = new Container();
  private readonly fluid = new FluidField({
    width: 144,
    height: 72,
    bounds: { x: 0, y: 0, width: 1200, height: 560 },
    pressureIterations: 20,
    densityDissipation: 0.6,
    temperatureDissipation: 0.35,
    buoyancy: 0.2,
    vorticity: 10,
  });
  private readonly wind = new FluidSource({ x: 290, y: 380, radius: 100, density: 0, velocityY: -90 });
  private readonly display = new FluidRenderer(this.fluid, { mode: 'fire', opacity: 1.1, exposure: 2.8, resolution: 0.6 });
  private readonly particles = new ParticleSystem({
    capacity: 2048,
    simulationSpace: 'world',
    gpuProgram: new GpuParticleProgram({
      attributes: { density: 'f32', temperature: 'f32' },
      stages: [
        {
          lifetime: [1.5, 2.5],
          velocityX: [50, 90],
          velocityY: [-95, -65],
          accelerationY: -10,
          drag: 0.3,
          scaleX: 2.6,
          scaleY: 2.6,
          color: 0xff8ad9ff,
        },
      ],
    }),
  });
  private readonly deposit = new ParticleFieldContribution(this.particles, this.fluid.scalars, { radius: 18 });
  private readonly marker = new Graphics();
  private panel!: ReturnType<typeof demoPanel<typeof controls>>;
  private clock = 0;
  private pendingDelta = 0;
  private emission = 0;
  private seed = 1;

  public override init(): void {
    this.track(this.fluid);
    this.track(this.display);
    this.track(this.deposit);
    this.track(this.backdrop);
    this.fluid.addSource(this.wind);
    const grid = new Graphics();
    grid.lineColor = new Color(0x182b3d);
    grid.lineWidth = 1;

    for (let x = 0; x <= 1200; x += 60) {
      grid.drawLine(x, 100, x, 560);
    }

    for (let y = 140; y <= 560; y += 60) {
      grid.drawLine(0, y, 1200, y);
    }

    this.backdrop.addChild(grid);
    const title = new Text('PARTICLES <-> FLUID / SHARED DEVICE FIELDS', {
      fontFamily: 'system-ui',
      fontSize: 24,
      fontWeight: '700',
      fillColor: new Color(0xe4efff),
    });
    title.setPosition(32, 24);
    const caption = new Text('Fluid velocity moves particles. Their live positions deposit density and heat into the same solver.', {
      fontFamily: 'system-ui',
      fontSize: 15,
      fillColor: new Color(0x94afc7),
    });
    caption.setPosition(32, 66);
    this.marker.lineColor = new Color(0x9fe0ff);
    this.marker.lineWidth = 2;
    this.marker.drawCircle(0, 0, 16);
    this.particles.blendMode = BlendModes.Additive;
    this.root.addChild(this.particles, this.marker, title, caption);
    this.particles.prepareParticleBackend(this.app.backend);
    this.panel = demoPanel({
      scene: this,
      title: 'BIDIRECTIONAL GPU COUPLING',
      layout: 'bar',
      controls,
      hint: 'WebGPU compute + native field passes. Order: fluid -> particles -> deposit -> next fluid step. No playback readbacks.',
      actions: {
        Reset: () => {
          this.fluid.reset();
          this.particles.clearParticles();
          this.emission = 0;
        },
      },
    });
  }

  public override update(delta: Seconds): void {
    const dt = Math.min(delta, 1 / 20);
    this.clock += dt;
    this.pendingDelta = Math.min(this.pendingDelta + dt, 1 / 15);
    this.fluid.windX = this.panel.values.wind;
    this.wind.x = this.panel.values.moving ? 310 + Math.sin(this.clock * 0.7) * 145 : 310;
    this.wind.y = this.panel.values.moving ? 430 + Math.sin(this.clock * 0.9) * 35 : 430;
    this.marker.setPosition(this.wind.x, this.wind.y);
    this.fluid.update(dt);
    this.display.time = this.clock;
    this.panel.status(
      `WebGPU compute | 2048 bounded particle slots | ${this.fluid.width} x ${this.fluid.height} fields | ${this.fluid.stats.lastPasses} solver passes | ${((this.fluid.stats.memoryBytes + (this.particles.gpuPopulation?.byteLength ?? 0)) / 1048576).toFixed(2)} MiB simulation | no duplicate field`,
    );
  }

  public override draw(context: RenderingContext): void {
    const dt = this.pendingDelta;
    this.pendingDelta = 0;
    this.fluid.execute(context.backend);

    if (dt > 0) {
      this.emission += dt * 100;
      const count = Math.floor(this.emission);
      this.emission -= count;

      if (count > 0) {
        this.particles.emitGpu(count, { x: this.wind.x, y: this.wind.y, seed: this.seed++ });
      }

      this.particles.setGpuFields({
        velocity: this.fluid.velocity,
        scalars: this.fluid.scalars,
        velocityInfluence: this.panel.values.influence,
        densityAttribute: 'density',
        temperatureAttribute: 'temperature',
      });
      this.particles.update(Time.seconds(dt));
      this.deposit.rates = [this.panel.values.density, this.panel.values.temperature, 0, 0];
      this.deposit.deposit(context.backend, dt);
    }

    context.render(this.backdrop);
    this.display.render(context);
    super.draw(context);
  }
}

const app = new Application({
  scenes: { ParticleFluidCouplingScene },
  backend: { type: 'webgpu' },
  canvas: { width: 1200, height: 720, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
  clearColor: new Color(0x060d18),
});
await startExample(app, () => app.start(ParticleFluidCouplingScene));
