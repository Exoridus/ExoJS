import {
  Application,
  BlendModes,
  Color,
  Container,
  FixedResolutionCanvasSizing,
  Graphics,
  Keyboard,
  Mesh,
  Random,
  Scene,
  type Seconds,
  Text,
  Vector,
} from '@codexo/exojs';
import {
  AlphaFadeOverLifetime,
  ApplyForce,
  ColorGradient,
  Curve,
  Drag,
  particlesExtension,
  ParticleSystem,
  SweptTrail,
  TrailParticles,
} from '@codexo/exojs/particles';
import { choice, demoPanel, slider, startExample, toggle } from '@examples/runtime';

const controls = {
  speed: slider('Swing speed', { min: 0.25, max: 3, step: 0.05, value: 1 }),
  zoom: slider('Zoom', { min: 0.55, max: 1.5, step: 0.05, value: 1 }),
  direction: choice('Direction', ['Forward', 'Reverse'] as const),
  sparks: toggle('Secondary sparks', true),
};

/** Original procedural blade and energy wake; all effect geometry uses native drawables. */
class ArcaneBladeScene extends Scene {
  private readonly world = new Container();
  private readonly random = new Random(2207);
  private readonly base = new Vector();
  private readonly tip = new Vector();
  private readonly trail = new SweptTrail({
    capacity: 96,
    distance: 4,
    duration: 0.38,
    widthCurve: new Curve([
      { t: 0, v: 1 },
      { t: 0.65, v: 0.8 },
      { t: 1, v: 0.05 },
    ]),
    colorGradient: new ColorGradient([
      { t: 0, color: new Color(200, 250, 255, 0.72) },
      { t: 0.25, color: new Color(54, 203, 255, 0.6) },
      { t: 0.65, color: new Color(100, 67, 230, 0.3) },
      { t: 1, color: new Color(108, 40, 190, 0) },
    ]),
  });
  private readonly sparks = new ParticleSystem({
    capacity: 320,
    simulation: 'cpu',
    render: new TrailParticles({
      width: 1.8,
      points: 10,
      distance: 3,
      duration: 0.18,
      widthCurve: new Curve([
        { t: 0, v: 1 },
        { t: 1, v: 0 },
      ]),
      colorGradient: new ColorGradient([
        { t: 0, color: Color.white },
        { t: 1, color: new Color(80, 110, 255, 0) },
      ]),
    }),
  });
  private readonly impact = new ParticleSystem({ capacity: 600 });
  private readonly blade = new Mesh({
    vertices: new Float32Array([0, -5, 135, -4, 160, 0, 0, -5, 160, 0, 0, 5, 0, 5, 160, 0, 135, 4]),
    colors: new Uint32Array([0xffb98a59, 0xffffe0b0, 0xffffffff, 0xffb98a59, 0xffffffff, 0xfff0cc88, 0xfff0cc88, 0xffffffff, 0xffffe0b0]),
  });
  private readonly hilt = new Graphics();
  private panel!: ReturnType<typeof demoPanel<typeof controls>>;
  private phase = 0;
  private emission = 0;
  private animationPaused = false;

  override init(): void {
    this.world.setPosition(640, 330);
    this.root.addChild(this.world);
    const grid = new Graphics();
    grid.lineColor = new Color(21, 35, 55);
    grid.lineWidth = 1;

    for (let x = -560; x <= 560; x += 40) {
      grid.drawLine(x, -245, x, 245);
    }

    for (let y = -240; y <= 240; y += 40) {
      grid.drawLine(-560, y, 560, y);
    }

    grid.lineColor = new Color(41, 58, 84);
    grid.fillColor = Color.transparent;
    grid.drawCircle(0, 0, 150);
    grid.drawCircle(0, 0, 210);
    this.hilt.lineColor = new Color(190, 160, 100);
    this.hilt.lineWidth = 5;
    this.hilt.drawLine(-6, -18, -6, 18);
    this.hilt.lineColor = new Color(101, 80, 63);
    this.hilt.lineWidth = 7;
    this.hilt.drawLine(-32, 0, -8, 0);
    this.trail.blendMode = BlendModes.Additive;
    this.sparks.blendMode = BlendModes.Additive;
    this.impact.blendMode = BlendModes.Additive;
    this.sparks.addUpdateModule(new Drag(0.7));
    this.sparks.addUpdateModule(new ApplyForce(0, 65));
    this.sparks.addUpdateModule(new AlphaFadeOverLifetime());
    this.impact.addUpdateModule(new Drag(1.7));
    this.impact.addUpdateModule(new AlphaFadeOverLifetime());
    this.world.addChild(grid, this.trail, this.sparks, this.impact, this.hilt, this.blade);
    const heading = new Text('ARCANE BLADE', {
      fontFamily: 'system-ui',
      fontSize: 26,
      fontWeight: '700',
      fillColor: new Color(217, 240, 255),
    });
    heading.setPosition(42, 30);
    const caption = new Text('Two attachment points. One continuous wake.', {
      fontFamily: 'system-ui',
      fontSize: 15,
      fillColor: new Color(137, 163, 191),
    });
    caption.setPosition(42, 68);
    this.root.addChild(heading, caption);
    this.panel = demoPanel({
      scene: this,
      title: 'Arcane Blade',
      layout: 'bar',
      hint: 'Space pauses. Reverse the swing or zoom to inspect the continuous trail.',
      controls,
      actions: {
        'Pause / Resume': () => {
          this.animationPaused = !this.animationPaused;
        },
        'Break trail': () => {
          this.trail.clear();
          this.sparks.clearParticles();
        },
        Impact: () => {
          this.burst();
        },
      },
    });
    this.inputs.onTrigger(Keyboard.Space, () => {
      this.animationPaused = !this.animationPaused;
    });
    this.pose();
  }

  override update(dt: Seconds): void {
    const values = this.panel.values;
    this.world.setScale(values.zoom);

    if (!this.animationPaused) {
      const previousTurn = Math.floor(this.phase / (Math.PI * 2));
      this.phase += dt * values.speed * (values.direction === 'Forward' ? 2.8 : -2.8);
      this.trail.update(dt);
      this.pose();
      this.trail.sample(this.base, this.tip);
      this.sparks.update(dt);
      this.impact.update(dt);

      if (values.sparks) {
        this.emission += dt * values.speed * 100;

        for (; this.emission >= 1; this.emission--) {
          const particle = this.sparks.emit();

          if (particle === null) {
            this.emission = 0;
            break;
          }

          const angle = this.random.next() * Math.PI * 2;
          const speed = 25 + this.random.next() * 110;
          particle.position.set(this.tip.x, this.tip.y);
          particle.velocity.set(Math.cos(angle) * speed, Math.sin(angle) * speed);
          particle.lifetime = 0.3 + this.random.next() * 0.45;
          particle.color = 0xffffd990;
        }
      }

      if (Math.floor(this.phase / (Math.PI * 2)) !== previousTurn) {
        this.burst();
      }
    }

    this.panel.status(
      `Native CPU trail: ${this.trail.vertexCount / 3} triangles, ${this.trail.sampleCount}/96 samples | Sparks: ${this.sparks.aliveCount} CPU | Impact: ${this.impact.simulationBackend}`,
    );
  }

  private pose(): void {
    const phase = this.phase;
    const angle = phase + 0.35 * Math.sin(phase * 2);
    const handleX = Math.cos(phase * 0.5) * 55;
    const handleY = Math.sin(phase) * 35;
    this.base.set(handleX + Math.cos(angle) * 18, handleY + Math.sin(angle) * 18);
    this.tip.set(handleX + Math.cos(angle) * 160, handleY + Math.sin(angle) * 160);
    this.blade.setPosition(handleX, handleY).setRotation((-angle * 180) / Math.PI);
    this.hilt.setPosition(handleX, handleY).setRotation((-angle * 180) / Math.PI);
  }

  private burst(): void {
    for (let index = 0; index < 70; index++) {
      const particle = this.impact.emit();

      if (particle === null) {
        break;
      }

      const angle = this.random.next() * Math.PI * 2;
      const speed = 40 + this.random.next() * 210;
      particle.position.set(this.tip.x, this.tip.y);
      particle.velocity.set(Math.cos(angle) * speed, Math.sin(angle) * speed);
      particle.scale.set(1 + this.random.next() * 2.5, 1 + this.random.next() * 2.5);
      particle.color = 0xffffe6af;
      particle.lifetime = 0.25 + this.random.next() * 0.5;
    }
  }

  override destroy(): void {
    this.panel.dispose();
    super.destroy();
  }
}

const app = new Application({
  scenes: { ArcaneBladeScene },
  canvas: { width: 1280, height: 720, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
  clearColor: new Color(8, 13, 24),
  extensions: [particlesExtension],
});
await startExample(app, () => app.start(ArcaneBladeScene));
