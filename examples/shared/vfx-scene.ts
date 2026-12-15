import {
  Application,
  BloomFilter,
  Color,
  Container,
  FixedResolutionCanvasSizing,
  Graphics,
  Keyboard,
  type RenderingContext,
  Scene,
  type Seconds,
  ShaderFilter,
  Sprite,
  Text,
} from '@codexo/exojs';
import {
  DistortionField,
  DistortionPass,
  DistortionSource,
  FluidField,
  FluidObstacle,
  FluidRenderer,
  FluidSource,
  MacCormackAdvection,
  OpticalGlow,
} from '@codexo/exojs/vfx';
import { choice, type DemoPanel, demoPanel, slider, startExample, toggle } from '@examples/runtime';

export type VfxShowcase =
  | 'black-hole'
  | 'inferno'
  | 'living-fog'
  | 'arcane-portal'
  | 'shockwave-impact-lab'
  | 'energy-shield'
  | 'fluid-playground';
type ShowcaseView = 'Showcase' | 'Backdrop' | 'Flow field' | 'Density' | 'Temperature' | 'Velocity';

const width = 1200;
const height = 720;
const worldHeight = 520;
const bounds = { x: 0, y: 0, width, height: worldHeight };
const titles: Record<VfxShowcase, string> = {
  'black-hole': 'BLACK HOLE',
  inferno: 'INFERNO',
  'living-fog': 'LIVING FOG',
  'arcane-portal': 'ARCANE PORTAL',
  'shockwave-impact-lab': 'SHOCKWAVE / IMPACT LAB',
  'energy-shield': 'ENERGY SHIELD',
  'fluid-playground': 'FLUID PLAYGROUND',
};
const captions: Record<VfxShowcase, string> = {
  'black-hole': 'A shared field bends the star chart. Foreground telemetry stays fixed.',
  inferno: 'Heat rises. Smoke curls. The same temperature field refracts the chamber.',
  'living-fog': 'A traveler carves a wake through a shared field. Move the pointer to stir.',
  'arcane-portal': 'A moving aperture, swirling refraction and an emissive procedural surface.',
  'shockwave-impact-lab': 'Click to combine pressure waves. One background capture per boundary.',
  'energy-shield': 'Click the shield to send overlapping impact rings across its surface.',
  'fluid-playground': 'Drag to inject dye and momentum. Inspect density, temperature and velocity.',
};

const hasFluid = (mode: VfxShowcase): boolean => mode === 'inferno' || mode === 'living-fog' || mode === 'fluid-playground';

const controlsFor = (mode: VfxShowcase) => ({
  intensity: slider(mode === 'inferno' ? 'Heat' : mode === 'living-fog' || mode === 'fluid-playground' ? 'Density' : 'Intensity', {
    min: 0,
    max: 2,
    value: 1,
    step: 0.05,
  }),
  radius: slider(hasFluid(mode) ? 'Wind' : 'Radius', {
    min: hasFluid(mode) ? -70 : 80,
    max: hasFluid(mode) ? 70 : 210,
    value: hasFluid(mode) ? 12 : 145,
    step: 1,
    format: value => String(Math.round(value)),
  }),
  quality: choice('Quality', ['Low', 'Balanced', 'High'] as const, 'Balanced'),
  view: choice<ShowcaseView>(
    'View',
    hasFluid(mode) ? ['Showcase', 'Density', 'Temperature', 'Velocity'] : ['Showcase', 'Backdrop', 'Flow field'],
  ),
});

const laboratoryControls = () => ({
  temperature: slider('Source heat', { min: 0, max: 4, value: 0.5, step: 0.1 }),
  turbulence: slider('Vorticity', { min: 0, max: 30, value: 9, step: 1 }),
  obstacle: choice('Obstacle', ['Bar', 'Moving circle', 'Off'] as const, 'Bar'),
  emitters: toggle('Continuous sources', true),
});

interface Wave {
  readonly source: DistortionSource;
  readonly marker: Graphics;
  age: number;
  strength: number;
}

declare global {
  interface Window {
    /** Native qualification controls; no rendering is replaced by the capture harness. */
    __EXO_VFX_EXAMPLE__?: { readonly app: Application; readonly scene: VfxScene; readonly mode: VfxShowcase };
  }
}

const circle = (radius: number, color: number, alpha = 1): Graphics => {
  const graphic = new Graphics();
  graphic.fillColor = new Color(color, alpha);
  graphic.lineWidth = 0;
  graphic.drawCircle(0, 0, radius);

  return graphic;
};

const text = (value: string, x: number, y: number, size = 14, color = 0x9caec2): Text =>
  new Text(value, { fontSize: size, fillColor: new Color(color), fontFamily: 'sans-serif' }).setPosition(x, y);

/** Shared authored scene composition; every surface and control is drawn by ExoJS. */
export class VfxScene extends Scene {
  public panel!: DemoPanel<ReturnType<typeof controlsFor>>;
  public fluid: FluidField | null = null;
  public laboratoryPanel: DemoPanel<ReturnType<typeof laboratoryControls>> | null = null;
  public playing = true;
  public elapsed = 0;
  public frame = 0;
  private readonly background = new Container();
  private readonly foreground = new Container();
  private readonly accents = new Container();
  private readonly field = new DistortionField({ width: 256, height: 128, bounds, maxSources: 32, maxDisplacement: 180 });
  private readonly sources: FluidSource[] = [];
  private readonly waves: Wave[] = [];
  private readonly player = new Container();
  private readonly embers: Graphics[] = [];
  private readonly backdropMarkers = new Container();
  private readonly fieldDisplay = new Sprite(this.field.field.texture);
  private distortion!: DistortionPass;
  private display: FluidRenderer | null = null;
  private optical: OpticalGlow | null = null;
  private lens: DistortionSource | null = null;
  private swirl: DistortionSource | null = null;
  private traveler: FluidObstacle | null = null;
  private travelerSource: FluidSource | null = null;
  private laboratoryObstacle: FluidObstacle | null = null;
  private laboratoryObstacleVisual: Graphics | null = null;
  private pulseTime = 0;
  private waveCursor = 0;
  private pointerX = 600;
  private pointerY = 260;
  private pointerDown = false;
  private pointerActive = false;
  private stepRequested = false;
  private statusClock = 0;
  private qualificationSourceCount: number | null = null;
  private contentHeight = worldHeight;

  public constructor(public readonly mode: VfxShowcase) {
    super();
  }

  public override init(): void {
    this.track(this.background);
    this.track(this.foreground);
    this.track(this.accents);
    this.track(this.field);
    this.track(this.fieldDisplay);
    this.background.addChild(this.backdropMarkers);
    this.buildBackdrop();
    this.buildTelemetry();
    this.distortion = this.track(new DistortionPass(this.background, this.field, { chromatic: 0.008, edge: 'clamp' }));

    if (hasFluid(this.mode)) {
      this.buildFluid();
    } else {
      this.buildOptics();
    }

    this.makeWavePool();
    const fieldFilter = this.track(
      new ShaderFilter({
        glsl: {
          fragment: `#version 300 es
precision highp float;
uniform sampler2D uTexture;
in vec2 vUv;
out vec4 fragColor;
void main() {
  vec2 vector = texture(uTexture, vUv).rg;
  fragColor = vec4(vec3(0.5 + vector * 0.007, min(length(vector) * 0.018, 1.0)), 1.0);
}`,
        },
        wgsl: `
@group(0) @binding(1) var uTexture: texture_2d<f32>;
@group(0) @binding(2) var uSampler: sampler;
@fragment fn fragmentMain(@location(0) vUv: vec2<f32>) -> @location(0) vec4<f32> {
  let vector = textureSample(uTexture, uSampler, vUv).rg;
  return vec4<f32>(vec3<f32>(vec2<f32>(0.5) + vector * 0.007, min(length(vector) * 0.018, 1.0)), 1.0);
}`,
      }),
    );
    this.fieldDisplay.filters = [fieldFilter];
    this.panel = demoPanel({
      scene: this,
      title: titles[this.mode],
      layout: 'bar',
      hint: `${captions[this.mode]} Space pauses; R resets.`,
      controls: controlsFor(this.mode),
      actions: {
        'Play / Pause': () => {
          this.playing = !this.playing;
        },
        Step: () => this.step(),
        Pulse: () => this.pulse(),
      },
      onChange: (key, _, values) => {
        if (key === 'quality') {
          const resolution = values.quality === 'Low' ? 96 : values.quality === 'High' ? 256 : 160;

          // Low keeps one-pass semi-Lagrangian transport; the others pay two passes for sharper plumes.
          if (this.fluid) {
            this.fluid.advection = values.quality === 'Low' ? null : (this.fluid.advection ?? new MacCormackAdvection());
          }

          this.fluid?.resize(resolution, Math.max(48, Math.round((resolution * worldHeight) / width)));
          this.field.field.resize(resolution * 2, resolution);

          if (this.fluid) {
            this.seedFluid();
          }
        }

        if (this.display) {
          this.display.mode =
            values.view === 'Density'
              ? 'density'
              : values.view === 'Temperature'
                ? 'temperature'
                : values.view === 'Velocity'
                  ? 'velocity'
                  : this.mode === 'inferno'
                    ? 'fire'
                    : this.mode === 'living-fog'
                      ? 'fog'
                      : 'smoke';
        }
      },
    });

    if (this.mode === 'fluid-playground') {
      this.laboratoryPanel = demoPanel({
        scene: this,
        title: 'Field sources',
        corner: 'top-right',
        controls: laboratoryControls(),
        onChange: (key, _value, values) => {
          if (this.fluid) {
            this.fluid.vorticity = values.turbulence;
          }

          for (const source of this.sources) {
            source.enabled = values.emitters;
            source.temperature = values.temperature;
          }

          if (key === 'obstacle') {
            this.configureLaboratoryObstacle(values.obstacle);
          }
        },
      });
    }

    this.inputs.onTrigger(Keyboard.Space, () => {
      this.playing = !this.playing;
    });
    this.inputs.onTrigger(Keyboard.R, () => this.reset());
    this.inputs.onTrigger(Keyboard.Right, () => this.step());
    this.inputs.onTrigger(Keyboard.V, () => this.panel.step('view'));
    this.app.input.onPointerMove.add(this.onMove);
    this.app.input.onPointerDown.add(this.onDown);
    this.app.input.onPointerUp.add(this.onUp);
    this.app.onBackendRestored.add(this.onRestore);
    window.__EXO_VFX_EXAMPLE__ = { app: this.app, scene: this, mode: this.mode };
    this.fit();
  }

  /** Queue exactly one fixed 1/60-second scene step, presented by the next frame. */
  public step(): void {
    this.playing = false;
    this.stepRequested = true;
  }

  /** Logical owned resources for reproducible qualification; excludes backend pools and borrowed filters. */
  public getQualificationMetrics() {
    return {
      distortionWidth: this.field.field.width,
      distortionHeight: this.field.field.height,
      distortionFieldBytes: this.field.memoryBytes,
      distortionCaptureBytes: this.distortion.memoryBytes,
      distortionSourceCount: this.field.size,
      activeDistortionSources:
        Number(this.lens?.enabled ?? false) +
        Number(this.swirl?.enabled ?? false) +
        this.waves.reduce((total, wave) => total + Number(wave.source.enabled), 0),
      fluidFieldBytes: this.fluid?.stats.memoryBytes ?? 0,
      fluidPresentationBytes: this.display?.memoryBytes ?? 0,
      opticalPresentationBytes: this.optical?.memoryBytes ?? 0,
    };
  }

  /** Matched full-scene benchmark; only the Shockwave Lab exposes controlled persistent contributors. */
  public setQualificationSourceCount(count: number | null): void {
    if (this.mode !== 'shockwave-impact-lab' || (count !== null && (!Number.isInteger(count) || count < 0 || count > 32))) {
      throw new RangeError('Controlled source counts require Shockwave Lab and an integer in [0, 32], or null.');
    }

    this.qualificationSourceCount = count;

    for (const [index, wave] of this.waves.entries()) {
      wave.source.enabled = count !== null && index < count;
      wave.source.x = 260 + (index % 8) * 96;
      wave.source.y = 145 + Math.floor(index / 8) * 72;
      wave.source.radius = 110;
      wave.source.strength = 5;
      wave.marker.visible = false;
      wave.age = 3;
    }
  }

  public reset(): void {
    this.elapsed = 0;
    this.frame = 0;
    this.fluid?.reset();
    this.seedFluid();

    if (this.traveler) {
      this.traveler.x = 600;
      this.traveler.y = 280;
      this.traveler.velocityX = 0;
      this.traveler.velocityY = 0;
    }

    for (const wave of this.waves) {
      if (this.qualificationSourceCount !== null) {
        continue;
      }

      wave.age = 100;
      wave.source.enabled = false;
      wave.marker.visible = false;
    }

    this.pulseTime = 0;
  }

  public pulse(): void {
    if (this.qualificationSourceCount !== null) {
      return;
    }

    if (this.fluid) {
      this.fluid.impulse({
        x: this.pointerX,
        y: this.pointerY,
        radius: this.mode === 'living-fog' ? 90 : 55,
        radialVelocity: 180,
        spin: 75,
        density: this.mode === 'living-fog' ? 0.04 : 1,
        temperature: this.mode === 'inferno' ? 2 : (this.laboratoryPanel?.values.temperature ?? 0.2),
        color: this.mode === 'fluid-playground' ? [0.2, 0.6, 1] : [1, 0.9, 0.72],
      });
    } else {
      this.launchWave(this.pointerX, this.pointerY, 26);

      if (
        this.optical &&
        this.mode === 'energy-shield' &&
        Math.hypot(this.pointerX - this.optical.x, this.pointerY - this.optical.y) <= this.optical.radius * 1.1
      ) {
        this.optical.impact(this.pointerX, this.pointerY, 1.2);
      }
    }
  }

  public override update(delta: Seconds): void {
    this.fit();
    const dt = this.stepRequested ? 1 / 60 : this.playing ? Math.min(delta, 1 / 15) : 0;
    this.stepRequested = false;

    if (dt === 0) {
      return;
    }

    this.elapsed += dt;
    this.frame++;
    const intensity = this.panel.values.intensity;

    if (this.fluid) {
      this.fluid.windX = this.panel.values.radius;
      this.updateFluid(dt, intensity);
      this.fluid.update(dt);
    }

    this.updateOptics(dt, intensity);
    this.field.time = this.elapsed;

    for (const wave of this.waves) {
      if (this.qualificationSourceCount !== null) {
        continue;
      }

      wave.age = Math.min(3, wave.age + dt);
      wave.source.enabled = wave.age < 2.8;
      wave.source.radius = 6 + wave.age * 180;
      wave.source.strength = wave.strength * Math.exp(-wave.age * 1.6) * intensity;
      wave.marker.visible = wave.age < 0.32;
      wave.marker.setScale(Math.max(0.01, 1 - wave.age / 0.32));
    }

    this.statusClock += dt;

    if (this.statusClock > 0.25) {
      this.statusClock = 0;
      const fluid = this.fluid;
      this.panel.status(
        fluid
          ? `${this.app.backend.backendType} | ${fluid.width} x ${fluid.height} simulation | ${fluid.advection ? 'MacCormack' : 'semi-Lagrangian'} | ${fluid.pressureIterations} pressure iterations | ${fluid.stats.lastPasses} passes | ${(fluid.stats.memoryBytes / 1048576).toFixed(1)} MiB fields`
          : `${this.app.backend.backendType} | one shared field / one capture | ${this.field.size} bounded sources | foreground excluded`,
      );
    }
  }

  public override draw(context: RenderingContext): void {
    this.fluid?.execute(context.backend);

    if (this.panel.values.view === 'Backdrop') {
      context.render(this.background);
    } else if (this.panel.values.view === 'Flow field') {
      this.field.render(context.backend);
      this.fieldDisplay
        .setTexture(this.field.field.texture)
        .setScale(width / this.field.field.width, worldHeight / this.field.field.height);
      context.render(this.fieldDisplay);
    } else {
      if (this.mode === 'living-fog' || this.mode === 'fluid-playground') {
        context.render(this.background);
      } else {
        this.distortion.execute(context);
      }

      if (this.display) {
        this.display.time = this.fluid!.stats.simulationTime;
        this.display.render(context);
      }

      if (this.panel.values.view === 'Showcase') {
        this.optical?.execute(context);
        context.render(this.accents);
        context.render(this.player);
      }
    }

    context.render(this.foreground);
  }

  public override destroy(): void {
    this.app.input.onPointerMove.remove(this.onMove);
    this.app.input.onPointerDown.remove(this.onDown);
    this.app.input.onPointerUp.remove(this.onUp);
    this.app.onBackendRestored.remove(this.onRestore);

    if (window.__EXO_VFX_EXAMPLE__?.scene === this) {
      delete window.__EXO_VFX_EXAMPLE__;
    }
  }

  private readonly onRestore = (): void => {
    this.fluid?.reset();
    this.seedFluid();
  };

  private readonly onMove = (_pointer: unknown, x: number, y: number): void => {
    if (this.isOverUi(x, y)) {
      this.pointerActive = false;

      return;
    }

    const point = this.app.rendering.view.screenToWorld(x, y);

    if (point.y < 0 || point.y > worldHeight || point.x < 0 || point.x > width) {
      this.pointerActive = false;

      return;
    }

    const previousX = this.pointerX;
    const previousY = this.pointerY;
    this.pointerX = point.x;
    this.pointerY = point.y;
    this.pointerActive = true;

    if (this.fluid && (this.pointerDown || this.mode === 'living-fog')) {
      this.fluid.impulse({
        x: point.x,
        y: point.y,
        radius: this.mode === 'living-fog' ? 38 : 32,
        velocityX: Math.max(-180, Math.min(180, (point.x - previousX) * 7)),
        velocityY: Math.max(-180, Math.min(180, (point.y - previousY) * 7)),
        spin: 12,
        density: this.mode === 'living-fog' ? 0 : 0.28,
        temperature: this.mode === 'inferno' ? 0.8 : (this.laboratoryPanel?.values.temperature ?? 0) * 0.25,
        color: [0.35 + 0.3 * Math.sin(this.elapsed), 0.55, 1],
      });
    }
  };

  private readonly onDown = (pointer: unknown, x: number, y: number): void => {
    this.onMove(pointer, x, y);

    if (!this.pointerActive) {
      return;
    }

    this.pointerDown = true;
    this.pulse();
  };

  private readonly onUp = (): void => {
    this.pointerDown = false;
  };

  private isOverUi(x: number, y: number): boolean {
    if (this.panel.element.contains(x, y) || this.laboratoryPanel?.element.contains(x, y)) {
      return true;
    }

    for (let node = this.app.interaction.nodeAt(x, y); node !== null; node = node.parent) {
      if (node === this.ui) {
        return true;
      }
    }

    return false;
  }

  private fit(): void {
    const viewport = this.panel.fit(this.app, this.app.canvas as HTMLCanvasElement);
    this.laboratoryPanel?.fit(this.app, this.app.canvas as HTMLCanvasElement);
    this.contentHeight = Math.max(1, viewport.contentHeight * viewport.scale);
    const zoom = Math.min(this.app.width / width, this.contentHeight / worldHeight);
    const panelOffset = (this.app.height - this.contentHeight) / (2 * zoom);
    this.app.rendering.view.setCenter(width / 2, worldHeight / 2 + panelOffset).setZoom(zoom);
  }

  private buildTelemetry(): void {
    this.foreground.addChild(text('EXO / FIELD STUDIES', 36, 24, 11, 0x6a849d));
    this.foreground.addChild(text(titles[this.mode], 34, 48, 28, this.mode === 'inferno' ? 0xffc28d : 0xf0f6ff));
    this.foreground.addChild(text('PROCEDURAL / NATIVE / INTERACTIVE', 36, 86, 10, 0x697f94));
    const corners = new Graphics();
    corners.fillColor = Color.transparentBlack;
    corners.lineColor = new Color(0x678094);
    corners.lineWidth = 1;

    for (const [x, y, sx, sy] of [
      [22, 18, 1, 1],
      [1178, 18, -1, 1],
      [22, 502, 1, -1],
      [1178, 502, -1, -1],
    ]) {
      corners.drawLine(x!, y!, x! + sx! * 14, y!);
      corners.drawLine(x!, y!, x!, y! + sy! * 14);
    }

    this.foreground.addChild(corners, text('Foreground frame remains undistorted', 36, 478, 11, 0x687a8b));
  }

  private buildBackdrop(): void {
    const base = new Graphics();
    base.lineWidth = 0;

    for (let y = -64; y < worldHeight + 64; y += 16) {
      const warm = this.mode === 'inferno';
      base.fillColor = new Color(warm ? 14 + y / 60 : 5 + y / 120, warm ? 9 + y / 130 : 10 + y / 95, warm ? 10 : 20 + y / 60);
      base.drawRectangle(-64, y, width + 128, 16);
    }

    this.background.addChildAt(base, 0);

    if (this.mode === 'black-hole') {
      this.buildStars();

      return;
    }

    const architecture = new Graphics();
    architecture.fillColor = Color.transparentBlack;
    architecture.lineColor = new Color(this.mode === 'inferno' ? 0x2d211b : 0x203744);
    architecture.lineWidth = 1;

    for (let x = 0; x <= width; x += 48) {
      architecture.drawLine(x, 0, x, worldHeight);
    }

    for (let y = 0; y <= worldHeight; y += 48) {
      architecture.drawLine(0, y, width, y);
    }

    for (const x of [165, 1035]) {
      architecture.lineColor = new Color(this.mode === 'inferno' ? 0x6c4230 : 0x426575);
      architecture.lineWidth = 2;
      architecture.drawLine(x, 90, x, 450);
      architecture.drawLine(x + 10, 90, x + 10, 450);
      architecture.drawLine(x - 10, 90, x - 10, 450);
    }

    this.background.addChild(architecture);

    if (this.mode === 'inferno') {
      const brazier = new Graphics();
      brazier.fillColor = new Color(0x312a29);
      brazier.lineColor = new Color(0x876249);
      brazier.lineWidth = 2;
      brazier.drawPolygon([424, 438, 776, 438, 748, 488, 452, 488]);
      brazier.drawRectangle(490, 488, 220, 14);
      this.accents.addChild(brazier);

      for (let i = 0; i < 38; i++) {
        const ember = circle(0.7 + (i % 3) * 0.45, i % 4 === 0 ? 0xffe6a3 : 0xff6d20);
        this.embers.push(ember);
        this.accents.addChild(ember);
      }
    }

    if (this.mode === 'arcane-portal' || this.mode === 'energy-shield') {
      const dais = new Graphics();
      dais.fillColor = Color.transparentBlack;
      dais.lineColor = new Color(0x37657b);
      dais.lineWidth = 2;
      dais.drawEllipse(600, 440, 250, 34);
      dais.drawEllipse(600, 440, 224, 25);
      this.background.addChild(dais);

      for (let i = 0; i < 20; i++) {
        const angle = (i * Math.PI) / 10;
        const marker = circle(2, 0x70b1c2, 0.7).setPosition(600 + Math.cos(angle) * 236, 440 + Math.sin(angle) * 30);
        this.background.addChild(marker);
      }
    }
  }

  private buildStars(): void {
    let state = 0x51f34a;

    const random = (): number => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;

      return state / 4294967296;
    };

    const stars = new Graphics();
    stars.lineWidth = 0;

    for (let i = 0; i < 760; i++) {
      const x = random() * width;
      const y = random() * worldHeight;
      const bright = random();
      stars.fillColor = new Color(110 + bright * 145, 135 + bright * 120, 175 + bright * 80, 0.3 + bright * 0.7);
      stars.drawCircle(x, y, 0.35 + bright * bright * 1.15);
    }

    stars.fillColor = Color.transparentBlack;
    stars.lineColor = new Color(0x25394a);
    stars.lineWidth = 1;

    for (let i = 0; i < 7; i++) {
      stars.drawEllipse(600, 260, 100 + i * 70, 55 + i * 32);
    }

    stars.drawLine(80, 260, 1120, 260);
    stars.drawLine(600, 15, 600, 505);
    this.background.addChild(stars);
    this.background.addChild(text('REFERENCE / STAR CHART', 860, 414, 11, 0x59748b));
    const beacon = new Graphics();
    beacon.lineColor = new Color(0x9ecbd7);
    beacon.fillColor = new Color(0x2d687e);
    beacon.lineWidth = 2;
    beacon.drawRectangle(-3, -95, 6, 190);
    beacon.drawCircle(0, 0, 13);
    beacon.setPosition(770, 250).setRotation(28);
    this.backdropMarkers.addChild(beacon);
  }

  private buildOptics(): void {
    if (this.mode === 'shockwave-impact-lab') {
      this.background.addChild(text('FIELD A', 375, 192, 13), text('FIELD B', 740, 330, 13));

      return;
    }

    const centerY = 275;
    this.lens = this.field.add(
      new DistortionSource({ kind: 'lens', x: 600, y: centerY, radius: 280, strength: 70, falloff: 1.4, chromatic: 0.008 }),
    );
    this.swirl = this.field.add(new DistortionSource({ kind: 'swirl', x: 600, y: centerY, radius: 260, strength: 14, falloff: 2 }));

    this.optical = this.track(
      new OpticalGlow({
        mode: this.mode === 'black-hole' ? 'accretion' : this.mode === 'energy-shield' ? 'shield' : 'portal',
        x: 600,
        y: centerY,
        radius: 145,
        intensity: this.mode === 'black-hole' ? 2.2 : 1.7,
        thickness: this.mode === 'arcane-portal' ? 0.045 : 0.08,
        color: this.mode === 'black-hole' ? [1, 1, 1] : this.mode === 'energy-shield' ? [0.12, 0.6, 1] : [0.15, 0.7, 0.9],
      }),
    );
    this.optical.filters = [this.track(new BloomFilter({ threshold: 1.2, intensity: 0.45, strength: 8, levels: 1 }))];
  }

  private buildFluid(): void {
    const inferno = this.mode === 'inferno';
    const fog = this.mode === 'living-fog';
    this.fluid = this.track(
      new FluidField({
        width: 160,
        height: 69,
        bounds,
        pressureIterations: 32,
        advection: new MacCormackAdvection(),
        densityDissipation: inferno ? 0.28 : fog ? 0.04 : 0.1,
        temperatureDissipation: inferno ? 1.5 : 0.9,
        buoyancy: inferno ? 190 : 0,
        smokeWeight: inferno ? 2.5 : 0,
        vorticity: inferno ? 18 : fog ? 3 : 9,
        windX: 12,
        velocityDissipation: 0.16,
      }),
    );
    this.display = this.track(
      new FluidRenderer(this.fluid, {
        mode: inferno ? 'fire' : fog ? 'fog' : 'smoke',
        resolution: 0.66,
        opacity: inferno ? 2 : fog ? 0.85 : 2,
        color: inferno ? [0.055, 0.065, 0.08] : fog ? [0.11, 0.22, 0.26] : [0.65, 0.75, 0.9],
        detail: inferno ? 0.8 : 0.44,
        exposure: inferno ? 2.2 : 1,
      }),
    );

    if (inferno) {
      this.display.filters = [this.track(new BloomFilter({ threshold: 1.8, intensity: 0.28, strength: 6, levels: 1 }))];
      this.field.setMap(this.fluid.scalars, { mode: 'gradient', channel: 1, strength: 180 });

      for (let i = 0; i < 5; i++) {
        const source = new FluidSource({
          x: 485 + i * 57,
          y: 437,
          radius: 27 + (i % 3) * 3,
          density: 5.5,
          temperature: 10,
          velocityY: -180,
          spin: i % 2 === 0 ? 35 : -35,
          color: [1, 0.9, 0.7],
        });
        this.fluid.addSource(source);
        this.sources.push(source);
      }
    } else if (fog) {
      for (let i = 0; i < 5; i++) {
        const source = new FluidSource({ x: 110 + i * 245, y: 460, radius: 100, density: 0.18, velocityY: -15, color: [0.9, 1, 1] });
        this.fluid.addSource(source);
        this.sources.push(source);
      }

      for (const [x, y, r] of [
        [375, 238, 52],
        [855, 320, 65],
        [720, 140, 27],
      ]) {
        this.fluid.addObstacle(new FluidObstacle({ x, y, radius: r }));
        const pillar = circle(r!, 0x1b2c32).setPosition(x!, y!);
        const contour = new Graphics();
        contour.fillColor = Color.transparentBlack;
        contour.lineColor = new Color(0x4c6a73);
        contour.lineWidth = 2;
        contour.drawCircle(x!, y!, r!);
        contour.drawCircle(x!, y!, r! - 7);
        this.background.addChild(pillar, contour);
      }

      this.traveler = new FluidObstacle({ x: 600, y: 280, radius: 20 });
      this.fluid.addObstacle(this.traveler);
      this.travelerSource = new FluidSource({ x: 600, y: 300, radius: 45, density: 0, spin: 32 });
      this.fluid.addSource(this.travelerSource);
      this.player.addChild(circle(26, 0x0c181e, 0.45), circle(16, 0x638d9a), circle(7, 0xd6f6ed).setPosition(5, -4));
      this.track(this.player);
    } else {
      const colors: ReadonlyArray<readonly [number, number, number]> = [
        [0.1, 0.8, 1],
        [1, 0.12, 0.3],
        [0.42, 0.18, 1],
      ];

      for (let i = 0; i < 3; i++) {
        const source = new FluidSource({
          x: 390 + i * 210,
          y: 345,
          radius: 50,
          density: 1.5,
          temperature: 0.5,
          velocityY: -65,
          spin: i === 1 ? -70 : 70,
          color: colors[i]!,
        });
        this.fluid.addSource(source);
        this.sources.push(source);
      }

      this.laboratoryObstacle = new FluidObstacle({ kind: 'box', x: 600, y: 220, width: 180, height: 20, radius: 45 });
      this.fluid.addObstacle(this.laboratoryObstacle);
      const obstacle = new Graphics();
      obstacle.fillColor = new Color(0x273c48);
      obstacle.lineColor = new Color(0x89b0be);
      obstacle.lineWidth = 1;
      obstacle.drawRectangle(-90, -10, 180, 20);
      obstacle.setPosition(600, 220);
      this.laboratoryObstacleVisual = obstacle;
      this.accents.addChild(obstacle);
    }

    this.seedFluid();
  }

  private seedFluid(): void {
    if (!this.fluid || this.mode !== 'living-fog') {
      return;
    }

    for (let y = 0; y < 4; y++) {
      for (let x = 0; x < 7; x++) {
        this.fluid.impulse({
          x: 20 + x * 190 + Math.sin(x * 2.3 + y * 1.7) * 42,
          y: 30 + y * 155 + Math.cos(x * 1.9 - y * 2.4) * 32,
          radius: 130 + Math.sin(x * 1.4 + y * 2.1) * 25,
          density: (0.22 + 0.12 * Math.sin(x * 2 + y)) * (this.panel?.values.intensity ?? 1),
          spin: (x + y) % 2 === 0 ? 12 : -12,
          color: [0.8, 1, 1],
        });
      }
    }
  }

  private updateFluid(dt: number, intensity: number): void {
    for (const [index, source] of this.sources.entries()) {
      if (this.mode === 'inferno') {
        source.temperature = intensity * (9 + 3.4 * Math.sin(this.elapsed * 2.7 + index * 1.9));
        source.density = intensity * (5.5 + Math.sin(this.elapsed * 1.8 + index * 2.4));
        source.x = 485 + index * 57 + 8 * Math.sin(this.elapsed * 1.7 + index);
        source.velocityY = -170 - Math.sin(this.elapsed * 3 + index) * 65;
      } else {
        source.density = (this.mode === 'living-fog' ? 0.18 : 1.5) * intensity;
      }
    }

    if (this.laboratoryObstacle && this.laboratoryObstacleVisual && this.laboratoryPanel?.values.obstacle === 'Moving circle') {
      const x = 600 + Math.sin(this.elapsed * 0.7) * 130;
      const y = 230 + Math.cos(this.elapsed * 0.9) * 55;
      this.laboratoryObstacle.velocityX = (x - this.laboratoryObstacle.x) / dt;
      this.laboratoryObstacle.velocityY = (y - this.laboratoryObstacle.y) / dt;
      this.laboratoryObstacle.x = x;
      this.laboratoryObstacle.y = y;
      this.laboratoryObstacleVisual.setPosition(x, y);
    }

    if (this.traveler && this.travelerSource) {
      const x = 600 + Math.sin(this.elapsed * 0.65) * 300;
      const y = 280 + Math.sin(this.elapsed * 1.17) * 110;
      this.traveler.velocityX = (x - this.traveler.x) / dt;
      this.traveler.velocityY = (y - this.traveler.y) / dt;
      this.traveler.x = this.travelerSource.x = x;
      this.traveler.y = this.travelerSource.y = y;
      this.travelerSource.velocityX = this.traveler.velocityX * 5;
      this.travelerSource.velocityY = this.traveler.velocityY * 5;
      this.player.setPosition(x, y);
    }

    for (const [index, ember] of this.embers.entries()) {
      const age = (this.elapsed * (0.16 + (index % 5) * 0.008) + index * 0.147) % 1;
      ember.setPosition(480 + (index % 7) * 38 + Math.sin(age * 8 + index) * age * 45, 445 - age * 320);
      ember.setScale(Math.max(0.05, Math.sin(age * Math.PI) * intensity));
    }
  }

  private configureLaboratoryObstacle(kind: 'Bar' | 'Moving circle' | 'Off'): void {
    const obstacle = this.laboratoryObstacle;
    const graphic = this.laboratoryObstacleVisual;

    if (!obstacle || !graphic) {
      return;
    }

    obstacle.enabled = kind !== 'Off';
    obstacle.kind = kind === 'Moving circle' ? 'circle' : 'box';
    obstacle.x = 600;
    obstacle.y = kind === 'Moving circle' ? 285 : 220;
    obstacle.velocityX = 0;
    obstacle.velocityY = 0;
    graphic.clear();
    graphic.visible = obstacle.enabled;
    graphic.setPosition(obstacle.x, obstacle.y);

    if (kind === 'Moving circle') {
      graphic.drawCircle(0, 0, obstacle.radius);
    } else {
      graphic.drawRectangle(-90, -10, 180, 20);
    }
  }

  private updateOptics(dt: number, intensity: number): void {
    if (this.optical && this.lens && this.swirl) {
      const radius = this.panel.values.radius;
      const portal = this.mode === 'arcane-portal';
      const x = 600 + (portal ? Math.sin(this.elapsed * 0.42) * 130 : 0);
      const y = 275 + (portal ? Math.sin(this.elapsed * 0.63) * 24 : 0);
      this.optical.x = this.lens.x = this.swirl.x = x;
      this.optical.y = this.lens.y = this.swirl.y = y;
      this.optical.radius = radius;
      this.optical.intensity = intensity * (this.mode === 'black-hole' ? 2.2 : 1.7);
      this.optical.time = this.elapsed;
      this.lens.radius = radius * (this.mode === 'black-hole' ? 2.2 : 1.1);
      this.lens.strength = intensity * (this.mode === 'black-hole' ? 100 : this.mode === 'energy-shield' ? 17 : 28);
      this.swirl.radius = radius * 1.45;
      this.swirl.strength = intensity * (portal ? 35 + Math.sin(this.elapsed) * 6 : this.mode === 'black-hole' ? 16 : 3);
    }

    if (this.qualificationSourceCount !== null) {
      return;
    }

    this.pulseTime += dt;

    if (this.pulseTime > (this.mode === 'shockwave-impact-lab' ? 0.72 : 1.3)) {
      this.pulseTime = 0;

      if (this.mode === 'shockwave-impact-lab') {
        const side = Math.floor(this.elapsed / 0.72) % 2;
        this.launchWave(side ? 425 : 780, side ? 245 : 315, 32);
      } else if (this.mode === 'energy-shield' && this.optical) {
        const angle = this.elapsed * 2.3;
        const x = this.optical.x + Math.cos(angle) * this.optical.radius * 0.75;
        const y = this.optical.y + Math.sin(angle) * this.optical.radius * 0.75;
        this.optical.impact(x, y, 1.1);
        this.launchWave(x, y, 13);
      }
    }
  }

  private makeWavePool(): void {
    for (let i = 0; i < (this.mode === 'shockwave-impact-lab' ? 32 : 12); i++) {
      const source = this.field.add(
        new DistortionSource({ kind: 'wave', x: 600, y: 260, radius: 1, strength: 0, thickness: 0.06, falloff: 1 }),
      );
      source.enabled = false;
      const marker = circle(4, 0xffdd9b);
      marker.visible = false;
      this.accents.addChild(marker);
      this.waves.push({ source, marker, age: 100, strength: 0 });
    }
  }

  private launchWave(x: number, y: number, strength: number): void {
    const wave = this.waves[this.waveCursor]!;
    this.waveCursor = (this.waveCursor + 1) % this.waves.length;
    wave.age = 0;
    wave.strength = strength;
    wave.source.x = x;
    wave.source.y = y;
    wave.source.enabled = true;
    wave.marker.setPosition(x, y);
  }
}

/** Starts one native showcase. Shared composition is shipped as an example companion. */
export const startVfxExample = async (mode: VfxShowcase): Promise<void> => {
  class ShowcaseScene extends VfxScene {
    public constructor() {
      super(mode);
    }
  }

  const app = new Application({
    scenes: { ShowcaseScene },
    canvas: { width, height, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
    rendering: { color: { workingFormat: 'hdr', toneMapping: 'reinhard' } },
    clearColor: new Color(0x040a12),
  });

  await startExample(app, () => app.start(ShowcaseScene));
};
