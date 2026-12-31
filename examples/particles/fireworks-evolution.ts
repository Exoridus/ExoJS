import { Application, Color, FixedResolutionCanvasSizing, Scene, type Seconds, Time } from '@codexo/exojs';
import { Keyboard } from '@codexo/exojs/input';
import { Random, Vector } from '@codexo/exojs/math';
import { BlendModes, Graphics } from '@codexo/exojs/rendering';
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
  SpawnOnEvent,
  TrailParticles,
  UniformDistribution,
} from '@codexo/exojs/vfx';
import { startExample } from '@examples/runtime';

const palette = [0xff9a9aff, 0xffffc890, 0xffa4ffd0, 0xffffa4df, 0xff8cdbff];

/** Three bounded stages: shells -> fragments -> embers, with authored parent tint inheritance. */
class FireworksEvolutionScene extends Scene {
  private readonly random = new Random(2212);
  private readonly shells = new ParticleSystem({
    capacity: 32,
    eventCapacity: 64,
    maxEventDepth: 3,
    render: new TrailParticles({ width: 7, points: 24, distance: 6, duration: 0.25, fade: 0 }),
  });
  private readonly fragments = new ParticleSystem({ capacity: 1800, eventCapacity: 128, maxEventDepth: 3 });
  private readonly embers = new ParticleSystem({ capacity: 7200 });
  private readonly launchBurst = new BurstSpawn({
    schedule: [{ time: 0, count: 54 }],
    lifetime: new UniformDistribution(0.65, 1.15),
    velocity: ConeDirection.omni(125, 265),
    scale: new Constant(new Vector(7, 7)),
  });
  private readonly aim = (_: unknown, x: number, y: number): void => {
    this.launch(x, y);
    this.timer = 3;
  };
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
          lifetime: new UniformDistribution(0.6, 1.25),
          velocity: ConeDirection.omni(16, 55),
          scale: new Constant(new Vector(4, 4)),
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
          scale: new Constant(new Vector(2.5, 2.5)),
          tint: new Constant(new Color(255, 255, 255, 0.65)),
        }),
        { trigger: { type: 'periodic', interval: 0.12 }, maxParticles: 1, inherit: { color: 'multiply' } },
      ),
    );
    this.root.addChild(backdrop, this.embers, this.fragments, this.shells);
    this.app.input.onPointerDown.add(this.aim);
    this.inputs.onTrigger(Keyboard.Space, () => {
      this.launch();
    });
    this.launch(450, 245);
    this.launch(880, 170);

    for (let i = 0; i < 60; i++) {
      this.step(Time.seconds(1 / 60));
    }
  }

  private step(seconds: Seconds): void {
    this.embers.update(seconds);
    this.fragments.update(seconds);
    this.shells.update(seconds);
  }

  override update(dt: Seconds): void {
    this.timer -= dt;

    if (this.timer <= 0) {
      this.launch();
    }

    this.step(dt);
  }

  private launch(x = 230 + this.random.next() * 820, y = 95 + this.random.next() * 210): void {
    this.timer = 0.86;
    const particle = this.shells.emit();

    if (particle !== null) {
      const drift = -35 + this.random.next() * 70;
      particle.lifetime = 0.75;
      particle.position.set(x - drift * particle.lifetime, 560);
      particle.velocity.set(drift, (Math.min(470, y) - 560) / particle.lifetime - 80 * particle.lifetime);
      particle.color = palette[this.colorIndex++ % palette.length]!;
    }
  }

  override destroy(): void {
    this.app.input.onPointerDown.remove(this.aim);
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
