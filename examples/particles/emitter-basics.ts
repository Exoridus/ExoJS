import { Application, Color, ResponsiveCanvasSizing, Scene, Time } from '@codexo/exojs';
import { type InteractionEvent, Keyboard, type Pointer } from '@codexo/exojs/input';
import { Rectangle, Vector } from '@codexo/exojs/math';
import { BlendModes, Graphics, Sprite, type Texture } from '@codexo/exojs/rendering';
import {
  AlphaFadeOverLifetime,
  ColorGradient,
  ColorOverLifetime,
  ConeDirection,
  Constant,
  Curve,
  ParticleSystem,
  RateSpawn,
  ScaleOverLifetime,
} from '@codexo/exojs/vfx';
import { assets } from '@codexo/exojs-assets';
import { demoPanel, slider, startExample } from '@examples/runtime';

const controls = {
  rate: slider('Rate / s', { min: 0, max: 250, step: 10, value: 140 }),
  lifetime: slider('Lifetime / s', { min: 0.2, max: 2.5, step: 0.1, value: 1.4 }),
  speed: slider('Speed / px/s', { min: 10, max: 180, step: 10, value: 120 }),
};
class EmitterBasicsScene extends Scene {
  private system!: ParticleSystem;
  private sparks!: ParticleSystem;
  private particleTexture!: Texture;
  private log!: Sprite;
  private spawn!: RateSpawn;
  private panel!: ReturnType<typeof demoPanel<typeof controls>>;
  private playing = true;
  private dragPointer: number | null = null;
  private readonly backdrop = new Graphics();
  private emitterX = 0.5;
  private emitterY = 0.76;
  private scale = 1;
  private width = 1280;
  private height = 600;

  override async load(): Promise<void> {
    this.particleTexture = await this.loader.load(assets.textures.particleFlame);
  }

  override init(): void {
    this.system = new ParticleSystem(this.particleTexture, { capacity: 2000, simulation: 'cpu' });
    this.system.blendMode = BlendModes.Additive;
    this.log = new Sprite(this.loader.get(assets.textures.platformerTilesImage))
      .setTextureFrame(new Rectangle(585, 0, 64, 64))
      .setAnchor(0.5);
    this.sparks = new ParticleSystem(this.loader.get(assets.textures.particleSpark), { capacity: 100, simulation: 'cpu' });
    this.sparks.blendMode = BlendModes.Additive;
    this.sparks.addSpawnModule(
      new RateSpawn({
        rate: new Constant(18),
        lifetime: new Constant(1.2),
        velocity: new ConeDirection(-Math.PI / 2, Math.PI / 5, 100, 210),
        scale: new Constant(new Vector(0.013, 0.025)),
        tint: new Constant(new Color(255, 196, 102)),
      }),
    );
    this.sparks.addUpdateModule(new AlphaFadeOverLifetime());
    this.backdrop.fillColor = new Color(20, 27, 34);
    this.backdrop.drawRectangle(0, 0, 1, 1);
    this.root.addChild(this.backdrop, this.log, this.system, this.sparks);
    this.systems.add(this.system);
    this.systems.add(this.sparks);
    this.system.addUpdateModule(
      new ScaleOverLifetime(
        new Curve([
          { t: 0, v: 0.06 },
          { t: 0.2, v: 0.13 },
          { t: 1, v: 0 },
        ]),
      ),
    );
    this.system.addUpdateModule(
      new ColorOverLifetime(
        new ColorGradient([
          { t: 0, color: new Color(255, 244, 200, 1) },
          { t: 0.35, color: new Color(255, 168, 64, 1) },
          { t: 0.75, color: new Color(220, 60, 40, 0.8) },
          { t: 1, color: new Color(120, 20, 20, 0) },
        ]),
      ),
    );
    this.panel = demoPanel({
      scene: this,
      layout: 'bar',
      controls,
      actions: {
        'Pause / Resume': () => this.togglePlaying(),
      },
    });
    this.setSpawn();

    // A short warm-up makes the initial flame show the lifetime gradient.
    for (let frame = 0; frame < 72; frame++) {
      this.system.update(Time.seconds(1 / 60));
      this.sparks.update(Time.seconds(1 / 60));
    }

    this.inputs.onTrigger(Keyboard.Space, () => this.togglePlaying());
    // Hit-tested scene input respects the UI layer, including open control menus.
    this.root.interactive = true;
    this.root.onPointerDown.add(this.onDown);
    this.app.input.onPointerMove.add(this.onMove);
    this.app.input.onPointerUp.add(this.onUp);
    this.app.input.onPointerCancel.add(this.onUp);
    window.addEventListener('pointerup', this.onWindowEnd);
    window.addEventListener('blur', this.onBlur);
    this.onSuspend.add(this.onBlur);
  }

  private setSpawn(): void {
    const v = this.panel.values;
    this.system.clearSpawnModules();
    this.spawn = new RateSpawn({
      rate: new Constant(v.rate),
      lifetime: new Constant(v.lifetime),
      velocity: new ConeDirection(-Math.PI / 2, Math.PI / 12, v.speed * 0.7, v.speed),
    });
    this.system.addSpawnModule(this.spawn);
  }

  private readonly onDown = (event: InteractionEvent): void => {
    if (event.button !== 0 || this.dragPointer !== null) {
      return;
    }

    this.dragPointer = event.pointer.id;
    this.onMove(event.pointer, event.x, event.y);
  };
  private readonly onMove = (pointer: Pointer, x: number, y: number): void => {
    if (pointer.id === this.dragPointer) {
      this.emitterX = Math.max(0.1, Math.min(0.9, x / this.scale / this.width));
      this.emitterY = Math.max(0.2, Math.min(0.9, y / this.scale / this.height));
    }
  };
  private readonly onUp = (pointer: Pointer): void => {
    if (pointer.id === this.dragPointer) {
      this.onBlur();
    }
  };
  private readonly onWindowEnd = (event: PointerEvent): void => {
    if (event.pointerId === this.dragPointer) {
      this.onBlur();
    }
  };
  private readonly onBlur = (): void => {
    this.dragPointer = null;
  };

  override update(): void {
    // This layout uses top-left coordinates even as the host changes aspect.
    this.app.rendering.view.setCenter(this.app.width / 2, this.app.height / 2);
    const v = this.panel.fit(this.app, this.app.canvas as HTMLCanvasElement);
    this.scale = v.scale;
    this.width = v.width;
    this.height = v.contentHeight;
    this.root.setScale(v.scale);
    this.backdrop.setScale(v.width, v.contentHeight);
    const effectScale = Math.max(0.25, Math.min(1.5, v.contentHeight / 300));
    const x = v.width * this.emitterX;
    const y = v.contentHeight * this.emitterY;
    this.system.setPosition(x, y - 10 * effectScale).setScale(effectScale);
    this.sparks.setPosition(x, y - 10 * effectScale).setScale(effectScale);
    this.log.setPosition(x, y + 10 * effectScale).setScale(1.45 * effectScale, 0.7 * effectScale);
    const values = this.panel.values;
    (this.spawn.config.rate as Constant<number>).value = values.rate;
    (this.spawn.config.lifetime as Constant<number>).value = values.lifetime;
    const velocity = this.spawn.config.velocity as ConeDirection;
    velocity.minSpeed = values.speed * 0.7;
    velocity.maxSpeed = values.speed;

    this.panel.status(
      `${this.playing ? 'Running' : 'Paused'} | ${this.system.aliveCount} flame particles + sparks | rate x lifetime ~ ${(values.rate * values.lifetime).toFixed(0)} steady-state particles`,
    );
  }

  private togglePlaying(): void {
    this.playing = !this.playing;

    // Leaving the scene's system registry freezes emission and live particles alike.
    if (this.playing) {
      this.systems.add(this.system);
      this.systems.add(this.sparks);
    } else {
      this.systems.remove(this.system);
      this.systems.remove(this.sparks);
    }
  }

  override destroy(): void {
    this.onBlur();
    this.app.input.onPointerMove.remove(this.onMove);
    this.app.input.onPointerUp.remove(this.onUp);
    this.app.input.onPointerCancel.remove(this.onUp);
    window.removeEventListener('pointerup', this.onWindowEnd);
    window.removeEventListener('blur', this.onBlur);
  }
}

const app = new Application({
  scenes: { EmitterBasicsScene },
  canvas: { width: 1280, height: 720, mount: document.body, sizing: new ResponsiveCanvasSizing({ minAspect: 1 }) },
  clearColor: new Color(20, 27, 34),
});
await startExample(app, () => app.start(EmitterBasicsScene));
