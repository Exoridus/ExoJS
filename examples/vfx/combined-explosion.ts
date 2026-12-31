import { Application, Color, FixedResolutionCanvasSizing, Scene, type Seconds, Time } from '@codexo/exojs';
import {
  DensityMedium,
  FieldEmission,
  LightmapLighting,
  LineLight,
  OccluderComponent,
  PointLight,
  DirectionalLight,
} from '@codexo/exojs/lighting/2d';
import { BlendModes, Container, Graphics, type RenderingContext } from '@codexo/exojs/rendering';
import {
  FluidField,
  FluidRenderer,
  GpuParticleProgram,
  MacCormackAdvection,
  ParticleSystem,
  VisualEffect,
  VisualEffectInstance,
} from '@codexo/exojs/vfx';
import { demoPanel, slider, startExample } from '@examples/runtime';

const bounds = { x: 0, y: 0, width: 1200, height: 520 };
const blasts = [
  { x: 360, y: 330 },
  { x: 820, y: 300 },
];

const controls = {
  extinction: slider('Smoke extinction', { min: 0, max: 0.04, step: 0.001, value: 0.02 }),
  flash: slider('Flash intensity', { min: 0, max: 12, step: 0.1, value: 7 }),
};

/** Timing lives in the asset; the scene owns every simulation and light its cues start. */
const explosion = new VisualEffect({
  id: 'explosion',
  timeline: [{ id: 'shock', at: 0, duration: 0.4, layer: { type: 'ring', radius: 140, thickness: 10, tint: '#ffd9a0', additive: true } }],
  cues: [
    { id: 'flash', at: 0 },
    { id: 'debris', at: 0.02 },
    { id: 'smoke', at: 0.06 },
  ],
});

class CombinedExplosionScene extends Scene {
  private readonly fluid = new FluidField({
    width: 160,
    height: 72,
    bounds,
    advection: new MacCormackAdvection(),
    pressureIterations: 24,
    densityDissipation: 0.25,
    temperatureDissipation: 0.9,
    buoyancy: 0.45,
    vorticity: 12,
  });
  private readonly fire = new FluidRenderer(this.fluid, { mode: 'fire', opacity: 1, exposure: 0.6, resolution: 0.6 });
  private readonly medium = new DensityMedium(this.fluid.scalars, { extinction: 0.02, samples: 24 });
  // Hot fluid (temperature in G) lights the crates and floor around the fireball.
  private readonly glow = new FieldEmission(this.fluid.scalars, { color: [1, 0.45, 0.12], intensity: 0.6, threshold: 0.2, radius: 140 });
  private readonly debris = new ParticleSystem({
    capacity: 8192,
    simulationSpace: 'world',
    gpuProgram: new GpuParticleProgram({
      stages: [
        {
          lifetime: [0.6, 1.4],
          velocityX: [-420, 420],
          velocityY: [-520, 80],
          accelerationY: 620,
          drag: 0.8,
          scaleX: [1.5, 3],
          scaleY: [1.5, 3],
          color: 0xff7fd0ff,
          plane: { normalX: 0, normalY: -1, offset: -500, restitution: 0.35 },
        },
      ],
    }),
  });
  private readonly flash = new PointLight({ color: new Color(0xffb366), radius: 700, intensity: 0, softness: 0.2 });
  private readonly overlay = new Container();
  private panel!: ReturnType<typeof demoPanel<typeof controls>>;
  private clock = 2.4;
  private flashAge = 10;
  private pendingDelta = 0;
  private blast = 0;
  private seed = 3;
  private effect: VisualEffectInstance | null = null;

  public override init(): void {
    this.track(this.fluid);
    this.track(this.fire);
    this.track(this.overlay);
    this.systems.add(
      new LightmapLighting({ ambient: new Color(0x0c1118), lightResolution: 0.5, densityMedium: this.medium, fieldEmission: this.glow }),
    );
    const floor = this.track(new Graphics());
    floor.fillColor = new Color(0x7d8794);
    floor.drawRectangle(0, 0, 1200, 520);
    floor.fillColor = new Color(0x5d6772);

    for (let x = 0; x < 1200; x += 60) {
      floor.drawRectangle(x, 0, 2, 520);
    }

    for (let y = 0; y < 520; y += 60) {
      floor.drawRectangle(0, y, 1200, 2);
    }

    const crates = [
      [180, 190],
      [600, 160],
      [1010, 230],
      [560, 420],
    ].map(([x, y]) => {
      const crate = new Graphics();
      crate.fillColor = new Color(0x4a3a2a);
      crate.drawRectangle(-28, -28, 56, 56);
      crate.addComponent(
        new OccluderComponent({
          points: [
            { x: -28, y: -28 },
            { x: 28, y: -28 },
            { x: 28, y: 28 },
            { x: -28, y: 28 },
          ],
        }),
      );

      return crate.setPosition(x!, y!);
    });
    const tube = new LineLight({ color: new Color(0x5fd0ff), length: 260, radius: 360, intensity: 1.1 });
    const moon = new DirectionalLight({ color: new Color(0x8fa6d8), intensity: 0.35, elevationSlope: 1.5 });
    this.debris.blendMode = BlendModes.Additive;
    this.root.addChild(floor, ...crates, tube.setPosition(900, 90), moon.setRotation(25), this.flash, this.debris);
    this.panel = demoPanel({
      scene: this,
      title: 'COMBINED EXPLOSION',
      layout: 'bar',
      controls,
      hint: 'The flash lights the floor; smoke from the same fluid that draws the fire dims the flash, the tube and the moon on the way to every receiver.',
      actions: { Reset: () => this.fluid.reset() },
    });
  }

  public override update(delta: Seconds): void {
    const dt = Math.min(delta, 1 / 15);
    this.pendingDelta = Math.min(this.pendingDelta + dt, 1 / 15);
    this.clock += dt;

    if (this.clock >= 3.2) {
      this.clock = 0;
      this.detonate();
    }

    const extinction = this.panel.values.extinction;
    this.medium.extinction = [extinction * 0.8, extinction, extinction * 1.25];
    this.flashAge += dt;
    this.flash.intensity = this.panel.values.flash * Math.exp(-this.flashAge * 2.5);
    this.effect?.update(dt);
    this.fluid.update(dt);
    this.panel.status(
      `${this.app.backend.backendType} | fluid ${this.fluid.width} x ${this.fluid.height} MacCormack | ${this.medium.samples} extinction samples per light pixel | point, line and sun lights through one live density field`,
    );
  }

  public override draw(context: RenderingContext): void {
    const dt = this.pendingDelta;
    this.pendingDelta = 0;
    this.fluid.execute(context.backend);

    if (dt > 0) {
      this.debris.update(Time.seconds(dt));
    }

    context.render(this.root);
    this.fire.time = this.fluid.stats.simulationTime;
    this.fire.render(context);
    context.render(this.overlay);
  }

  private detonate(): void {
    const at = blasts[this.blast++ % blasts.length]!;
    const effect = new VisualEffectInstance(explosion, { position: at });
    effect.onCue.add(id => {
      if (id === 'flash') {
        this.flash.setPosition(at.x, at.y);
        this.flashAge = 0;
      } else if (id === 'debris') {
        this.debris.emitGpu(900, { x: at.x, y: at.y, seed: this.seed++ });
      } else {
        this.fluid.impulse({ x: at.x, y: at.y, radius: 80, density: 4, temperature: 6, velocityY: -220 });
      }
    });
    void effect.finished.then(() => {
      effect.destroy();

      if (this.effect === effect) {
        this.effect = null;
      }
    });
    this.effect?.destroy();
    this.overlay.addChild(effect);
    this.effect = effect;
  }
}

const app = new Application({
  scenes: { CombinedExplosionScene },
  backend: { type: 'webgpu' },
  canvas: { width: 1200, height: 720, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
  clearColor: Color.black,
});
await startExample(app, () => app.start(CombinedExplosionScene));
