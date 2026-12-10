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
  Vector,
} from '@codexo/exojs';
import {
  AlphaFadeOverLifetime,
  ApplyForce,
  BurstSpawn,
  ConeDirection,
  Constant,
  Curve,
  Drag,
  particlesExtension,
  ParticleSystem,
  Range,
  SpawnOnEvent,
  TrailParticles,
} from '@codexo/exojs/particles';
import { demoPanel, slider, startExample, toggle } from '@examples/runtime';

const controls = {
  rate: slider('Shells / second', { min: 0.3, max: 3, step: 0.1, value: 1.1 }),
  fragments: slider('Primary fragments', { min: 12, max: 90, step: 6, value: 54 }),
  automatic: toggle('Automatic', true),
};
const palette = [0xff9a9aff, 0xffffc890, 0xffa4ffd0, 0xffffa4df, 0xff8cdbff];

/** Three bounded stages: shells -> fragments -> embers, with authored parent tint inheritance. */
class FireworksEvolutionScene extends Scene {
  private readonly random = new Random(2212);
  private readonly shells = new ParticleSystem({
    capacity: 32,
    eventCapacity: 64,
    maxEventDepth: 3,
    render: new TrailParticles({ width: 3, points: 24, distance: 6, duration: 0.25, fade: 0 }),
  });
  private readonly fragments = new ParticleSystem({ capacity: 1800, eventCapacity: 128, maxEventDepth: 3 });
  private readonly embers = new ParticleSystem({ capacity: 7200 });
  private readonly launchBurst = new BurstSpawn({
    schedule: [{ time: 0, count: 54 }],
    lifetime: new Range(0.48, 0.95),
    velocity: ConeDirection.omni(75, 190),
    scale: new Constant(new Vector(3, 3)),
  });
  private panel!: ReturnType<typeof demoPanel<typeof controls>>;
  private timer = 0;
  private colorIndex = 0;

  override init(): void {
    const backdrop = new Graphics();
    backdrop.fillColor = new Color(14, 24, 41);
    backdrop.drawRectangle(0, 565, 1280, 155);
    backdrop.lineColor = new Color(32, 54, 80);
    backdrop.lineWidth = 1;
    backdrop.drawLine(0, 565, 1280, 565);
    backdrop.fillColor = new Color(53, 74, 99);

    for (let star = 0; star < 70; star++) {
      const x = this.random.next() * 1280;
      const y = 110 + this.random.next() * 430;
      backdrop.drawCircle(x, y, 0.6 + this.random.next() * 0.8);
    }

    for (const system of [this.shells, this.fragments, this.embers]) {
      system.blendMode = BlendModes.Additive;
    }

    this.shells.addUpdateModule(new ApplyForce(0, 160));
    this.fragments.addUpdateModule(new ApplyForce(0, 70));
    this.fragments.addUpdateModule(new Drag(0.55));
    this.fragments.addUpdateModule(
      new AlphaFadeOverLifetime(
        new Curve([
          { t: 0, v: 1 },
          { t: 0.8, v: 0.8 },
          { t: 1, v: 0.55 },
        ]),
      ),
    );
    this.embers.addUpdateModule(new ApplyForce(0, 65));
    this.embers.addUpdateModule(new Drag(0.6));
    this.embers.addUpdateModule(new AlphaFadeOverLifetime());
    this.shells.addEventModule(
      new SpawnOnEvent(this.fragments, this.launchBurst, {
        trigger: { type: 'death' },
        maxParticles: 90,
        inherit: { color: 'replace', velocity: 0.08 },
      }),
    );
    this.fragments.addEventModule(
      new SpawnOnEvent(
        this.embers,
        new BurstSpawn({
          schedule: [{ time: 0, count: 4 }],
          lifetime: new Range(0.6, 1.25),
          velocity: ConeDirection.omni(16, 55),
          scale: new Constant(new Vector(1.8, 1.8)),
        }),
        { trigger: { type: 'death' }, maxParticles: 4, inherit: { velocity: 0.55, color: 'replace' } },
      ),
    );
    this.fragments.addEventModule(
      new SpawnOnEvent(
        this.embers,
        new BurstSpawn({
          schedule: [{ time: 0, count: 1 }],
          lifetime: new Constant(0.35),
          scale: new Constant(new Vector(1, 1)),
          tint: new Constant(new Color(255, 255, 255, 0.65)),
        }),
        { trigger: { type: 'periodic', interval: 0.12 }, maxParticles: 1, inherit: { color: 'multiply' } },
      ),
    );
    this.root.addChild(backdrop, this.embers, this.fragments, this.shells);
    const title = new Text('FIREWORKS EVOLUTION', {
      fontFamily: 'system-ui',
      fontSize: 26,
      fontWeight: '700',
      fillColor: new Color(231, 240, 255),
    });
    title.setPosition(42, 30);
    const caption = new Text('Shell -> inherited fragment burst -> drifting ember clusters', {
      fontFamily: 'system-ui',
      fontSize: 15,
      fillColor: new Color(148, 166, 198),
    });
    caption.setPosition(42, 70);
    this.root.addChild(title, caption);
    this.panel = demoPanel({
      scene: this,
      layout: 'bar',
      title: 'Fireworks Evolution',
      hint: 'Space launches. Event stages are synchronous CPU; final visual embers use the eligible backend.',
      controls,
      actions: {
        Launch: () => {
          this.launch();
        },
        Clear: () => {
          this.shells.clearParticles();
          this.fragments.clearParticles();
          this.embers.clearParticles();
        },
      },
    });
    this.inputs.onTrigger(Keyboard.Space, () => {
      this.launch();
    });
    this.launch();
  }

  override update(dt: Seconds): void {
    this.timer -= dt;
    this.launchBurst.config.schedule[0]!.count = this.panel.values.fragments;

    if (this.panel.values.automatic && this.timer <= 0) {
      this.launch();
    }

    this.embers.update(dt);
    this.fragments.update(dt);
    this.shells.update(dt);
    this.panel.status(
      `Shells ${this.shells.aliveCount} / ${this.shells.simulationBackend}, fragments ${this.fragments.aliveCount} / ${this.fragments.simulationBackend}, embers ${this.embers.aliveCount} / ${this.embers.simulationBackend} | Bounded CPU events, drops ${this.shells.droppedEvents + this.fragments.droppedEvents}`,
    );
  }

  private launch(): void {
    this.timer = 1 / this.panel.values.rate;
    const particle = this.shells.emit();

    if (particle !== null) {
      particle.position.set(230 + this.random.next() * 820, 560);
      particle.velocity.set(-35 + this.random.next() * 70, -330 - this.random.next() * 110);
      particle.lifetime = 0.8 + this.random.next() * 0.35;
      particle.color = palette[this.colorIndex++ % palette.length]!;
    }
  }

  override destroy(): void {
    this.panel.dispose();
    super.destroy();
  }
}

const app = new Application({
  scenes: { FireworksEvolutionScene },
  canvas: { width: 1280, height: 720, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
  clearColor: new Color(7, 12, 25),
  extensions: [particlesExtension],
});
await startExample(app, () => app.start(FireworksEvolutionScene));
