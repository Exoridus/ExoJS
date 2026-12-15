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
  CollideWithPlane,
  ColorGradient,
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

const ground = 490;
const controls = {
  speed: slider('Launch speed', { min: 260, max: 680, value: 430, step: 10 }),
  bounce: slider('Bounce', { min: 0.1, max: 0.8, value: 0.48, step: 0.02 }),
  automatic: toggle('Auto launch', true),
};

class MagicProjectileScene extends Scene {
  private readonly random = new Random(2211);
  private readonly projectiles = new ParticleSystem({
    capacity: 32,
    eventCapacity: 128,
    render: new TrailParticles({
      width: 18,
      points: 64,
      distance: 4,
      duration: 0.27,
      widthCurve: new Curve([
        { t: 0, v: 1 },
        { t: 0.2, v: 0.8 },
        { t: 1, v: 0 },
      ]),
      colorGradient: new ColorGradient([
        { t: 0, color: new Color(235, 255, 255) },
        { t: 0.35, color: new Color(65, 205, 255) },
        { t: 1, color: new Color(80, 55, 180, 0) },
      ]),
    }),
  });
  private readonly motes = new ParticleSystem({ capacity: 1800 });
  private readonly impacts = new ParticleSystem({ capacity: 1200 });
  private readonly plane = new CollideWithPlane(0, -1, -ground, { radius: 5, restitution: 0.48, friction: 0.15 });
  private panel!: ReturnType<typeof demoPanel<typeof controls>>;
  private timer = 0;

  override init(): void {
    const floor = new Graphics();
    floor.fillColor = new Color(12, 24, 39);
    floor.drawRectangle(0, ground, 1280, 230);
    floor.lineColor = new Color(57, 103, 134);
    floor.lineWidth = 2;
    floor.drawLine(0, ground, 1280, ground);
    floor.lineWidth = 1;
    floor.lineColor = new Color(29, 48, 69);

    for (let x = 0; x <= 1280; x += 64) {
      floor.drawLine(x, ground, 640 + (x - 640) * 1.7, 720);
    }

    const portal = new Graphics();
    portal.fillColor = Color.transparent;
    portal.lineColor = new Color(42, 84, 125);
    portal.lineWidth = 5;
    portal.drawCircle(130, 180, 42);
    portal.lineColor = new Color(80, 200, 245);
    portal.lineWidth = 2;
    portal.drawCircle(130, 180, 32);
    portal.lineWidth = 1;
    portal.drawLine(78, 180, 182, 180);
    portal.drawLine(130, 128, 130, 232);
    this.projectiles.blendMode = BlendModes.Additive;
    this.motes.blendMode = BlendModes.Additive;
    this.impacts.blendMode = BlendModes.Additive;
    this.projectiles.addUpdateModule(new ApplyForce(0, 400));
    this.projectiles.addUpdateModule(this.plane);
    this.projectiles.addUpdateModule(
      new AlphaFadeOverLifetime(
        new Curve([
          { t: 0, v: 1 },
          { t: 0.85, v: 1 },
          { t: 1, v: 0 },
        ]),
      ),
    );
    this.motes.addUpdateModule(new Drag(0.9));
    this.motes.addUpdateModule(new AlphaFadeOverLifetime());
    this.impacts.addUpdateModule(new ApplyForce(0, 190));
    this.impacts.addUpdateModule(new Drag(1));
    this.impacts.addUpdateModule(new AlphaFadeOverLifetime());
    this.projectiles.addEventModule(
      new SpawnOnEvent(
        this.motes,
        new BurstSpawn({
          schedule: [{ time: 0, count: 2 }],
          velocity: ConeDirection.omni(8, 28),
          lifetime: new Range(0.25, 0.55),
          scale: new Constant(new Vector(2, 2)),
          tint: new Constant(new Color(90, 180, 255, 0.75)),
        }),
        { trigger: { type: 'distance', spacing: 9 }, maxParticles: 2, inherit: { velocity: 0.05 } },
      ),
    );
    this.projectiles.addEventModule(
      new SpawnOnEvent(
        this.impacts,
        new BurstSpawn({
          schedule: [{ time: 0, count: 70 }],
          velocity: new ConeDirection(-Math.PI / 2, Math.PI * 0.45, 80, 270),
          lifetime: new Range(0.3, 0.8),
          scale: new Constant(new Vector(3, 3)),
          tint: new Constant(new Color(160, 230, 255)),
        }),
        { trigger: { type: 'collision' }, maxParticles: 70, inherit: { velocity: 0.2 } },
      ),
    );
    this.root.addChild(floor, portal, this.motes, this.projectiles, this.impacts);
    const title = new Text('MAGIC PROJECTILE', {
      fontFamily: 'system-ui',
      fontSize: 26,
      fontWeight: '700',
      fillColor: new Color(222, 243, 255),
    });
    title.setPosition(42, 30);
    const caption = new Text('Distance events seed the wake. Plane contacts emit the impact.', {
      fontFamily: 'system-ui',
      fontSize: 15,
      fillColor: new Color(138, 167, 193),
    });
    caption.setPosition(42, 70);
    const planeLabel = new Text('VISUAL COLLISION PLANE', { fontFamily: 'system-ui', fontSize: 12, fillColor: new Color(93, 143, 174) });
    planeLabel.setPosition(940, ground + 18);
    this.root.addChild(title, caption, planeLabel);
    this.panel = demoPanel({
      scene: this,
      layout: 'bar',
      title: 'Magic Projectile',
      hint: 'Space launches. Synchronous particle events run on CPU; child effects can use the attached GPU backend.',
      controls,
      actions: {
        Launch: () => {
          this.launch();
        },
        Clear: () => {
          this.projectiles.clearParticles();
          this.motes.clearParticles();
          this.impacts.clearParticles();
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
    this.plane.restitution = this.panel.values.bounce;

    if (this.panel.values.automatic && this.timer <= 0) {
      this.launch();
    }

    // Children advance before parents so new emissions begin on the next step.
    this.motes.update(dt);
    this.impacts.update(dt);
    this.projectiles.update(dt);
    this.panel.status(
      `Projectile + synchronous events: ${this.projectiles.simulationBackend} | Motes: ${this.motes.simulationBackend} | Impact: ${this.impacts.simulationBackend} | Event drops: ${this.projectiles.droppedEvents}`,
    );
  }

  private launch(): void {
    this.timer = 1.15;
    const particle = this.projectiles.emit();

    if (particle !== null) {
      particle.position.set(130, 180);
      particle.velocity.set(this.panel.values.speed, -15 - this.random.next() * 65);
      particle.lifetime = 2;
    }
  }

  override destroy(): void {
    this.panel.dispose();
    super.destroy();
  }
}

const app = new Application({
  scenes: { MagicProjectileScene },
  canvas: { width: 1280, height: 720, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
  clearColor: new Color(8, 14, 26),
  extensions: [particlesExtension],
});
await startExample(app, () => app.start(MagicProjectileScene));
