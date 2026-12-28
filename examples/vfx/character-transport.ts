import { Application, Color, FixedResolutionCanvasSizing, Scene, type Seconds, Time } from '@codexo/exojs';
import { LightmapLighting, PointLight } from '@codexo/exojs/lighting/2d';
import { Rectangle } from '@codexo/exojs/math';
import {
  BlendModes,
  Container,
  Graphics,
  type RenderingContext,
  Sprite,
  type SpritesheetData,
  Text,
  Texture,
} from '@codexo/exojs/rendering';
import {
  DistortionField,
  DistortionPass,
  DistortionSource,
  FluidField,
  FluidRenderer,
  GpuField,
  GpuParticleProgram,
  GpuTrailParticles,
  MacCormackAdvection,
  MorphToShape,
  ParticleFieldContribution,
  ParticleShape,
  ParticleSystem,
  ShapeCorrespondence,
  ShapeSpawn,
} from '@codexo/exojs/vfx';
import { assets } from '@codexo/exojs-assets';
import { demoPanel, slider, startExample, toggle } from '@examples/runtime';

const width = 1280;
const height = 720;
const bounds = { x: 0, y: 0, width, height };
const frameName = 'character_purple_idle';
const displayScale = 2;
const origin = { x: 260, y: 250 };
const destination = { x: 1020, y: 250 };
const half = 64 * displayScale;
const loop = 10;
const bandRows = 20;
// With drag k a particle launched at v0 covers v0 / k * (1 - exp(-k * travel)); v0 makes that the pad distance.
const drag = 0.6;
const travel = 2.2;
const launchSpeed = ((destination.x - origin.x) * drag) / (1 - Math.exp(-drag * travel));

const controls = {
  speed: slider('Time scale', { min: 0.25, max: 2, step: 0.05, value: 1 }),
  bend: slider('Scene bend', { min: 0, max: 14, step: 0.5, value: 7 }),
  glow: slider('Light', { min: 0, max: 5, step: 0.1, value: 2.4 }),
  wisp: toggle('Fluid wisp', true),
};

const smooth = (value: number): number => {
  const t = Math.min(1, Math.max(0, value));

  return t * t * (3 - 2 * t);
};

/** Cloud of points the stream settles into; each is later paired with one character pixel. */
const cloud = (count: number, color: number): ParticleShape => {
  const points: number[] = [];
  const colors: number[] = [];
  let state = 12345;

  const next = (): number => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;

    return state / 0x100000000;
  };

  for (let i = 0; i < count; i++) {
    const angle = next() * Math.PI * 2;
    const radius = 110 * Math.sqrt(next());
    points.push(Math.cos(angle) * radius * 1.3, Math.sin(angle) * radius);
    colors.push(color);
  }

  return new ParticleShape(points, colors);
};

class CharacterTransportScene extends Scene {
  private sheetData!: SpritesheetData;
  private readonly background = new Container();
  private readonly overlay = new Container();
  private readonly shapeField = new GpuField({
    width: 256,
    height: 256,
    bounds: { x: origin.x - half, y: origin.y - half, width: 2 * half, height: 2 * half },
  });
  private readonly shapeArt = new Container();
  private readonly fluid = new FluidField({
    width: 128,
    height: 72,
    bounds,
    advection: new MacCormackAdvection(),
    pressureIterations: 16,
    densityDissipation: 1.2,
    temperatureDissipation: 0.8,
    buoyancy: 0.1,
    vorticity: 10,
  });
  private readonly wisp = new FluidRenderer(this.fluid, { mode: 'smoke', opacity: 0.7, exposure: 0.5, resolution: 0.6 });
  private readonly haze = new GpuField({ width: 256, height: 144, bounds });
  private readonly distortionField = new DistortionField({ width: 256, height: 144, bounds, maxSources: 2, maxDisplacement: 80 });
  private readonly swirl = new DistortionSource({
    kind: 'swirl',
    x: destination.x,
    y: destination.y,
    radius: 190,
    strength: 0,
    falloff: 2,
  });
  private readonly stream = new ParticleSystem({
    capacity: 32768,
    simulationSpace: 'world',
    render: new GpuTrailParticles({ points: 8, width: 2, interval: 1 / 45, detach: true }),
    gpuProgram: new GpuParticleProgram({
      stages: [
        {
          lifetime: [travel - 0.1, travel + 0.1],
          velocityX: [-50, 50],
          velocityY: [-50, 50],
          drag,
          scaleX: [1.6, 2.6],
          scaleY: [1.6, 2.6],
          color: 0xffffa070,
          curl: { strength: 260, frequency: 0.008, timeScale: 0.8 },
        },
      ],
    }),
  });
  private readonly hazeDeposit = new ParticleFieldContribution(this.stream, this.haze, {
    radius: 16,
    rates: [1, 0, 0, 0],
    accumulate: false,
  });
  private readonly wispDeposit = new ParticleFieldContribution(this.stream, this.fluid.scalars, { radius: 14, rates: [0.03, 0.02, 0, 0] });
  private readonly streamLight = new PointLight({ color: new Color(0xb08cff), radius: 420, intensity: 0, softness: 0.3 });
  private readonly padLight = new PointLight({ color: new Color(0xff9a6a), radius: 380, intensity: 0, softness: 0.3 });
  private reassembly: ParticleSystem | null = null;
  private morph: MorphToShape | null = null;
  private distortion!: DistortionPass;
  private source!: Sprite;
  private arrived!: Sprite;
  private silhouette!: Sprite;
  private frame!: Rectangle;
  private character!: ParticleShape;
  private panel!: ReturnType<typeof demoPanel<typeof controls>>;
  private held = false;
  private clock = 0;
  private pendingDelta = 0;
  private pendingEmit = 0;
  private emitRows: [number, number] = [0, 0];
  private emitting = false;
  private seed = 11;
  private stage = '';

  public override async load(): Promise<void> {
    await this.loader.load(assets.textures.platformerCharactersImage);
    this.sheetData = await this.loader.load(assets.atlases.platformerCharacters);
  }

  public override init(): void {
    for (const owned of [
      this.shapeField,
      this.fluid,
      this.wisp,
      this.haze,
      this.distortionField,
      this.hazeDeposit,
      this.wispDeposit,
      this.background,
      this.overlay,
      this.shapeArt,
    ]) {
      this.track(owned);
    }

    const atlas = this.loader.get(assets.textures.platformerCharactersImage);
    const rect = this.sheetData.frames[frameName]!.frame;
    this.frame = new Rectangle(rect.x, rect.y, rect.w, rect.h);
    this.source = this.track(new Sprite(atlas)).setAnchor(0).setScale(displayScale);
    this.arrived = this.track(new Sprite(atlas).setTextureFrame(this.frame)).setAnchor(0.5).setScale(displayScale);
    this.arrived.setPosition(destination.x, destination.y);
    const { pixels, silhouette } = this.extractPixels(atlas);
    this.character = ParticleShape.fromPixels(pixels, { step: 2, scale: displayScale });
    this.silhouette = this.track(new Sprite(silhouette)).setAnchor(0).setScale(displayScale);
    this.shapeArt.addChild(this.silhouette);
    this.buildBackdrop();
    this.buildReassembly();
    this.distortionField.add(this.swirl);
    this.distortion = this.track(new DistortionPass(this.background, this.distortionField, { chromatic: 0.004, edge: 'clamp' }));
    this.systems.add(new LightmapLighting({ ambient: new Color(0x6b7390), lightResolution: 0.5 }));
    this.stream.blendMode = BlendModes.Additive;
    this.root.addChild(this.source, this.arrived, this.stream, this.streamLight, this.padLight);
    this.panel = demoPanel({
      scene: this,
      title: 'CHARACTER TRANSPORT',
      layout: 'bar',
      controls,
      hint: 'WebGPU only. The sprite dissolves into device particles sampled from its own pixels; a trail stream carries them to the pad, bends the scene, stirs a fluid wisp and lights the way, then the particles reassemble into the character.',
      actions: {
        Replay: () => this.restart(),
        'Pause / Resume': () => {
          this.held = !this.held;
        },
      },
    });
    this.restart();
  }

  public override update(delta: Seconds): void {
    const dt = Math.min(delta, 1 / 20) * (this.held ? 0 : this.panel.values.speed);
    this.pendingDelta = Math.min(this.pendingDelta + dt, 1 / 10);
    this.clock += dt;

    if (this.clock >= loop) {
      this.restart();
    }

    const t = this.clock;
    const { bend, glow } = this.panel.values;
    const dissolve = Math.min(1, Math.max(0, (t - 1) / 2));
    const cut = Math.round(dissolve * 128);
    this.source.visible = cut < 127;

    if (this.source.visible) {
      this.source.setTextureFrame(new Rectangle(this.frame.x, this.frame.y + cut, this.frame.width, this.frame.height - cut));
      this.source.setPosition(origin.x - half, origin.y - half + cut * displayScale);
    }

    this.emitRows = [Math.max(0, cut - bandRows / 2), Math.min(128, cut + bandRows / 2)];
    this.emitting = dissolve > 0 && dissolve < 1;
    this.pendingEmit += this.emitting ? 3200 * dt : 0;

    const head = smooth((t - 1.2) / 3.2);
    this.streamLight.setPosition(origin.x + (destination.x - origin.x) * head, origin.y - 30 * Math.sin(head * Math.PI));
    this.streamLight.intensity = glow * (t > 1 && t < 5.2 ? 1 : 0) * Math.min(1, (t - 1) * 2) * Math.min(1, (5.2 - t) * 2);
    this.padLight.setPosition(destination.x, destination.y);
    this.padLight.intensity = glow * (t > 3.6 ? 0.9 * smooth((t - 3.6) / 1.5) * (1 - 0.7 * smooth((t - 6.8) / 1.5)) : 0);

    if (this.reassembly !== null && this.morph !== null) {
      this.reassembly.visible = t >= 3.9 && t < 6.9;
      this.morph.progress = smooth((t - 4) / 2.2);
    }

    this.arrived.visible = t >= 6.2 && t < 9.5;
    this.arrived.tint = new Color(255, 255, 255, smooth((t - 6.2) / 0.5) * (1 - smooth((t - 9.2) / 0.3)));
    this.swirl.strength = bend * 1.6 * Math.sin(Math.PI * smooth((t - 3.4) / 3.2));
    this.wispImpulse(t);
    this.distortionField.setMap(this.haze, { mode: 'gradient', strength: bend * 1.4 });
    this.fluid.update(dt);
    this.stage = t < 1 ? 'standing' : t < 3 ? 'dissolving' : t < 4 ? 'streaming' : t < 6.2 ? 'reassembling' : 'arrived';
    this.panel.status(
      `${this.app.backend.backendType} | ${this.stage} | device stream with trails, ${
        this.reassembly?.aliveCount ?? 0
      } reassembly particles | fluid ${this.fluid.width} x ${this.fluid.height}`,
    );
  }

  public override draw(context: RenderingContext): void {
    const dt = this.pendingDelta;
    this.pendingDelta = 0;
    this.fluid.execute(context.backend);

    if (this.emitting) {
      this.shapeField.prepare(context.backend);
      const [first, last] = this.emitRows;
      this.silhouette.setTextureFrame(new Rectangle(0, first, 128, Math.max(1, last - first)));
      this.silhouette.setPosition(0, first * displayScale);
      context.renderTo(this.shapeArt, { target: this.shapeField.writeTexture, clear: Color.black });
      this.shapeField.swap();
      this.stream.setGpuFields({ shape: this.shapeField });
      const count = Math.floor(this.pendingEmit);
      this.pendingEmit -= count;

      if (count > 0) {
        this.stream.emitGpu(count, { fromShape: true, velocityX: launchSpeed, velocityY: 0, seed: this.seed++ });
      }
    } else {
      this.pendingEmit = 0;
    }

    if (dt > 0) {
      this.stream.update(Time.seconds(dt));
      this.hazeDeposit.deposit(context.backend, dt);

      if (this.panel.values.wisp) {
        this.wispDeposit.deposit(context.backend, dt);
      }
    }

    this.distortion.execute(context);

    if (this.panel.values.wisp) {
      this.wisp.render(context);
    }

    super.draw(context);
    context.render(this.overlay);
  }

  private wispImpulse(t: number): void {
    if (this.panel.values.wisp && t > 1 && t < 5.5) {
      const head = smooth((t - 1.2) / 3.2);
      this.fluid.impulse({
        x: origin.x + (destination.x - origin.x) * head,
        y: origin.y,
        radius: 36,
        density: 0.25,
        temperature: 0,
        velocityX: 120,
        velocityY: -40,
      });
    }
  }

  private restart(): void {
    this.clock = 0;
    this.pendingEmit = 0;
    this.stream.clearParticles();
    this.fluid.reset();
    this.buildReassembly();
    this.source.setTextureFrame(this.frame);
  }

  private buildReassembly(): void {
    if (this.reassembly !== null) {
      this.systems.remove(this.reassembly);
      this.root.removeChild(this.reassembly);
      this.reassembly.destroy();
    }

    const pairing = new ShapeCorrespondence(cloud(this.character.count, 0xffffa070), this.character, { strategy: 'spatial' });
    const system = new ParticleSystem({ capacity: Math.max(1, pairing.count) });
    system.addSpawnModule(new ShapeSpawn(pairing.source, { lifetime: 3600, scale: 2.6 }));
    this.morph = new MorphToShape(pairing, { progress: 0, dispersion: 40, stagger: 0.3, seed: 7 });
    system.addUpdateModule(this.morph);
    system.setPosition(destination.x, destination.y);
    system.visible = false;
    this.root.addChild(system);
    this.systems.add(system);
    this.reassembly = system;
  }

  private extractPixels(atlas: Texture): { pixels: ImageData; silhouette: Texture } {
    const canvas = document.createElement('canvas');
    canvas.width = this.frame.width;
    canvas.height = this.frame.height;
    const context = canvas.getContext('2d', { willReadFrequently: true })!;
    context.drawImage(
      atlas.source as CanvasImageSource,
      this.frame.x,
      this.frame.y,
      this.frame.width,
      this.frame.height,
      0,
      0,
      canvas.width,
      canvas.height,
    );
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
    context.globalCompositeOperation = 'source-in';
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);

    return { pixels, silhouette: new Texture(canvas) };
  }

  private buildBackdrop(): void {
    const floor = new Graphics();
    floor.fillColor = new Color(0x1a2036);
    floor.drawRectangle(0, 0, width, height);
    floor.fillColor = new Color(0x242c48);
    floor.drawRectangle(0, 380, width, 340);
    floor.lineColor = new Color(0x6f7fc0);
    floor.lineWidth = 3;

    for (const pad of [origin, destination]) {
      floor.drawCircle(pad.x, pad.y + 120, 100);
      floor.drawCircle(pad.x, pad.y + 120, 70);
    }

    const title = new Text('CHARACTER TRANSPORT', {
      fontFamily: 'system-ui',
      fontSize: 24,
      fontWeight: '700',
      fillColor: new Color(0xe4efff),
    });
    title.setPosition(32, 24);
    this.background.addChild(floor, title);
  }
}

const app = new Application({
  scenes: { CharacterTransportScene },
  backend: { type: 'webgpu' },
  canvas: { width, height, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
  clearColor: new Color(0x060d18),
});
await startExample(app, () => app.start(CharacterTransportScene));
