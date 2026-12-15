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
import {
  DistortionField,
  DistortionPass,
  DistortionSource,
  FluidField,
  FluidRenderer,
  GpuField,
  GpuParticleProgram,
  MacCormackAdvection,
  ParticleFieldContribution,
  ParticleSystem,
  VisualEffect,
  VisualEffectInstance,
} from '@codexo/exojs/vfx';
import { demoPanel, slider, startExample, toggle } from '@examples/runtime';

const width = 1280;
const height = 720;
const bounds = { x: 0, y: 0, width, height };
// The native control bar covers the lower part of the canvas, so the flight stays above it.
const launcher = { x: 150, y: 400 };
const target = { x: 1090, y: 330 };
const flightTime = 1.5;

const controls = {
  haze: slider('Particle haze', { min: 0, max: 12, step: 0.5, value: 6 }),
  smoke: toggle('Smoke deposit', true),
};

/** Impact timing lives in the asset; gameplay reacts to its cues. */
const impact = new VisualEffect({
  id: 'arcane-impact',
  timeline: [
    { id: 'flash', at: 0, duration: 0.35, layer: { type: 'ring', radius: 90, thickness: 18, tint: '#c9a2ff', additive: true } },
    { id: 'echo', at: 0.12, duration: 0.5, layer: { type: 'ring', radius: 150, thickness: 6, tint: '#7fd8ff', additive: true } },
  ],
  cues: [
    { id: 'shockwave', at: 0 },
    { id: 'smoke', at: 0.05 },
    { id: 'echo', at: 0.12 },
  ],
});

class ProjectileImpactScene extends Scene {
  private readonly background = new Container();
  private readonly foreground = new Container();
  private readonly fluid = new FluidField({
    width: 160,
    height: 90,
    bounds,
    advection: new MacCormackAdvection(),
    pressureIterations: 20,
    densityDissipation: 0.45,
    temperatureDissipation: 0.6,
    buoyancy: 0.35,
    vorticity: 8,
  });
  private readonly smoke = new FluidRenderer(this.fluid, { mode: 'smoke', opacity: 0.85, exposure: 0.5, resolution: 0.6 });
  private readonly particles = new ParticleSystem({
    capacity: 16384,
    simulationSpace: 'world',
    gpuProgram: new GpuParticleProgram({
      stages: [
        {
          lifetime: [0.45, 0.9],
          velocityX: [-40, 40],
          velocityY: [-40, 40],
          drag: 1.2,
          scaleX: [2, 3.4],
          scaleY: [2, 3.4],
          color: 0xffffa0c8,
          curl: { strength: 160, frequency: 0.012, timeScale: 0.6 },
        },
        {
          lifetime: [0.4, 1.1],
          velocityX: [-420, 420],
          velocityY: [-420, 420],
          drag: 2.2,
          accelerationY: 160,
          scaleX: [1.5, 2.5],
          scaleY: [1.5, 2.5],
          color: 0xffffe2a0,
        },
      ],
    }),
  });
  private readonly haze = new GpuField({ width: 256, height: 144, bounds });
  private readonly hazeDeposit = new ParticleFieldContribution(this.particles, this.haze, {
    radius: 14,
    rates: [1, 0, 0, 0],
    accumulate: false,
  });
  private readonly smokeDeposit = new ParticleFieldContribution(this.particles, this.fluid.scalars, {
    radius: 16,
    rates: [0.18, 0.12, 0, 0],
  });
  private readonly field = new DistortionField({ width: 256, height: 144, bounds, maxSources: 4, maxDisplacement: 120 });
  private readonly wave = new DistortionSource({
    kind: 'wave',
    x: target.x,
    y: target.y,
    radius: 1,
    strength: 0,
    thickness: 0.08,
    falloff: 1,
  });
  private readonly orb = new Graphics();
  private distortion!: DistortionPass;
  private panel!: ReturnType<typeof demoPanel<typeof controls>>;
  private effect: VisualEffectInstance | null = null;
  private flight = 0;
  private waveAge = 10;
  private pendingDelta = 0;
  private emission = 0;
  private seed = 7;
  private impacts = 0;

  public override init(): void {
    this.track(this.fluid);
    this.track(this.smoke);
    this.track(this.haze);
    this.track(this.hazeDeposit);
    this.track(this.smokeDeposit);
    this.track(this.field);
    this.track(this.background);
    this.track(this.foreground);
    this.buildBackdrop();
    this.field.add(this.wave).enabled = false;
    this.distortion = this.track(new DistortionPass(this.background, this.field, { chromatic: 0.006, edge: 'clamp' }));
    this.orb.fillColor = new Color(0xf4e8ff);
    this.orb.drawCircle(0, 0, 9);
    this.particles.blendMode = BlendModes.Additive;
    this.root.addChild(this.particles, this.orb);
    this.particles.prepareParticleBackend(this.app.backend);
    this.panel = demoPanel({
      scene: this,
      title: 'PROJECTILE IMPACT',
      layout: 'bar',
      controls,
      hint: 'Device particles with curl. A per-frame particle snapshot bends the wall; the impact asset cues the shockwave and smoke.',
      actions: { Reset: () => this.reset() },
    });
  }

  public override update(delta: Seconds): void {
    const dt = Math.min(delta, 1 / 20);
    this.pendingDelta = Math.min(this.pendingDelta + dt, 1 / 15);
    this.flight += dt;

    if (this.flight >= flightTime + 1.1) {
      this.flight = 0;
    }

    const t = Math.min(1, this.flight / flightTime);
    const x = launcher.x + (target.x - launcher.x) * t;
    const y = launcher.y + (target.y - launcher.y) * t - Math.sin(t * Math.PI) * 180;
    this.orb.visible = this.flight < flightTime;
    this.orb.setPosition(x, y);

    if (this.flight >= flightTime && this.effect === null) {
      this.launchImpact();
    }

    this.waveAge = Math.min(10, this.waveAge + dt);
    this.wave.enabled = this.waveAge < 1.6;
    this.wave.radius = 6 + this.waveAge * 420;
    this.wave.strength = 26 * Math.exp(-this.waveAge * 2.4);
    this.effect?.update(dt);
    this.field.setMap(this.haze, { mode: 'gradient', strength: this.panel.values.haze });
    this.fluid.update(dt);
    this.panel.status(
      `${this.app.backend.backendType} | ${this.particles.capacity} device slots | haze snapshot 256 x 144 | fluid ${this.fluid.width} x ${this.fluid.height} MacCormack | impacts ${this.impacts} | no readbacks`,
    );
  }

  public override draw(context: RenderingContext): void {
    const dt = this.pendingDelta;
    this.pendingDelta = 0;
    this.fluid.execute(context.backend);

    if (dt > 0) {
      if (this.orb.visible) {
        this.emission += dt * 900;
        const count = Math.floor(this.emission);
        this.emission -= count;
        this.particles.emitGpu(count, { x: this.orb.x, y: this.orb.y, seed: this.seed++ });
      }

      this.particles.update(Time.seconds(dt));
      this.hazeDeposit.deposit(context.backend, dt);

      if (this.panel.values.smoke) {
        this.smokeDeposit.deposit(context.backend, dt);
      }
    }

    this.distortion.execute(context);
    this.smoke.render(context);
    super.draw(context);
    context.render(this.foreground);
  }

  private launchImpact(): void {
    const effect = new VisualEffectInstance(impact, { position: target });
    effect.onCue.add(id => {
      if (id === 'shockwave') {
        this.waveAge = 0;
        this.particles.emitGpu(480, { x: target.x, y: target.y, stage: 1, seed: this.seed++ });
      } else if (id === 'smoke') {
        this.fluid.impulse({ x: target.x, y: target.y, radius: 70, density: 3, temperature: 2.5, velocityY: -160 });
      }
    });
    void effect.finished.then(() => {
      effect.destroy();

      if (this.effect === effect) {
        this.effect = null;
      }
    });
    this.foreground.addChild(effect);
    this.effect = effect;
    this.impacts++;
  }

  private reset(): void {
    this.fluid.reset();
    this.particles.clearParticles();
    this.flight = 0;
    this.waveAge = 10;
  }

  private buildBackdrop(): void {
    const wall = new Graphics();
    wall.fillColor = new Color(0x111a2c);
    wall.drawRectangle(0, 0, width, height);
    wall.lineColor = new Color(0x22314d);
    wall.lineWidth = 2;

    for (let row = 0; row * 48 < height; row++) {
      const offset = row % 2 === 0 ? 0 : 48;
      wall.drawLine(0, row * 48, width, row * 48);

      for (let x = offset; x < width; x += 96) {
        wall.drawLine(x, row * 48, x, row * 48 + 48);
      }
    }

    const runes = new Graphics();
    runes.lineColor = new Color(0x3d7bbf);
    runes.lineWidth = 3;

    for (let i = 0; i < 9; i++) {
      runes.drawCircle(180 + i * 120, 210 + (i % 3) * 40, 22);
    }

    const floor = new Graphics();
    floor.fillColor = new Color(0x0a0f1a);
    floor.drawRectangle(0, 560, width, 160);
    const title = new Text('PROJECTILE IMPACT / PARTICLES, FIELDS AND CUES', {
      fontFamily: 'system-ui',
      fontSize: 24,
      fontWeight: '700',
      fillColor: new Color(0xe4efff),
    });
    title.setPosition(32, 24);
    this.background.addChild(wall, runes, floor, title);
  }
}

const app = new Application({
  scenes: { ProjectileImpactScene },
  backend: { type: 'webgpu' },
  canvas: { width, height, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
  clearColor: new Color(0x060d18),
});
await startExample(app, () => app.start(ProjectileImpactScene));
