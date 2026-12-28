import { Application, Color, FixedResolutionCanvasSizing, Scene, type Seconds, Time } from '@codexo/exojs';
import { Keyboard } from '@codexo/exojs/input';
import {
  AlphaNormals,
  AlphaOccluder,
  DensityMedium,
  FieldEmission,
  PointLight,
  PolygonOccluder,
  RadianceLighting,
} from '@codexo/exojs/lighting/2d';
import { Container, Graphics, type RenderingContext, Sprite, Texture } from '@codexo/exojs/rendering';
import { Label } from '@codexo/exojs/ui';
import { FluidField, FluidRenderer, FluidSource } from '@codexo/exojs/vfx';
import { choice, demoPanel, startExample, toggle } from '@examples/runtime';

export interface RadianceShowcaseOptions {
  readonly hud?: boolean;
  readonly lights?: number;
  readonly occluders?: number;
  readonly raster?: 'none' | 'sparse' | 'dense' | 'mixed';
  readonly normals?: boolean;
  readonly bounce?: boolean;
  readonly fields?: boolean;
  readonly medium?: boolean;
  readonly sprites?: number;
  readonly lightResolution?: number;
  readonly probeSpacing?: number;
  readonly motion?: RadianceShowcaseMotion;
}

export type RadianceShowcaseMotion = 'static' | 'lights' | 'geometry' | 'camera' | 'combined';

const silhouette = (): Texture => {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 64;
  const paint = canvas.getContext('2d');

  if (paint === null) {
    throw new Error('Cannot create the raster silhouette.');
  }

  paint.fillStyle = '#b7c8cf';
  paint.beginPath();

  for (let point = 0; point < 16; point++) {
    const angle = (point / 16) * Math.PI * 2;
    const radius = point % 2 === 0 ? 29 : 14;
    const x = 32 + Math.cos(angle) * radius;
    const y = 32 + Math.sin(angle) * radius;

    if (point === 0) {
      paint.moveTo(x, y);
    } else {
      paint.lineTo(x, y);
    }
  }

  paint.closePath();
  paint.fill();
  paint.globalCompositeOperation = 'destination-out';
  paint.fillRect(29, 0, 5, 64);

  return new Texture(canvas);
};

/** Fixed scene data shared by the native rooms example and matched baseline/candidate measurements. */
export class RadianceRoomsNextScene extends Scene {
  public lighting!: RadianceLighting;
  public readonly world = new Container();
  public readonly lights: PointLight[] = [];
  public moving = true;
  public deterministic = false;
  public motion: RadianceShowcaseMotion;
  public elapsed = 0;
  public drawSubmissionMs = 0;
  public updateMs = 0;
  private readonly _options: RadianceShowcaseOptions;
  private readonly _casters: Array<{ sprite: Sprite; raster: boolean }> = [];
  private readonly _walls: Array<{ graphic: Graphics; width: number; height: number }> = [];
  private _normalSource!: AlphaNormals;
  private _fluid: FluidField | null = null;
  private _fluidDisplay: FluidRenderer | null = null;
  private _emission: FieldEmission | null = null;
  private _medium: DensityMedium | null = null;
  private _bounce: boolean;
  private _normals: boolean;
  private _lightResolution: number;

  public constructor(options: RadianceShowcaseOptions = {}) {
    super();
    this._options = options;
    this._bounce = options.bounce ?? true;
    this._normals = options.normals ?? true;
    this._lightResolution = options.lightResolution ?? 1;
    this.motion = options.motion ?? 'combined';
  }

  /** The native field producer, exposed for the shared qualification scene. */
  public get field(): FluidField | null {
    return this._fluid;
  }

  public override init(): void {
    this.root.addChild(this.world);
    this.world.setScale(this.app.width / 1280);
    const floor = new Graphics();
    floor.fillColor = new Color(0x687a80);
    floor.drawRectangle(-150, -150, 1580, 1020);
    floor.fillColor = new Color(0x4d6269);

    for (let x = 0; x < 1280; x += 48) {
      floor.drawRectangle(x, 0, 1, 720);
    }

    for (let y = 0; y < 720; y += 48) {
      floor.drawRectangle(0, y, 1280, 1);
    }

    this.world.addChild(floor);
    this._wall(60, 110, 1160, 14, 0x7d8f8e);
    this._wall(60, 650, 1160, 14, 0x7d8f8e);
    this._wall(60, 110, 14, 554, 0x7d8f8e);
    this._wall(1206, 110, 14, 554, 0x7d8f8e);
    this._wall(470, 110, 10, 210, 0xc65342);
    this._wall(470, 415, 10, 235, 0xc65342);
    this._wall(830, 110, 4, 210, 0x46a6b0);
    this._wall(830, 415, 4, 235, 0x46a6b0);
    const shape = this.track(silhouette());
    this._normalSource = new AlphaNormals(shape);
    this.track(this._normalSource.texture);
    const count = this._options.occluders ?? 24;
    const columns = Math.ceil(Math.sqrt(count * 2));
    const rows = Math.ceil(count / columns);
    const representation = this._options.raster ?? 'mixed';

    for (let index = 0; index < count; index++) {
      const object = new Sprite(shape)
        .setAnchor(0.5)
        .setPosition(135 + ((index % columns) * 990) / columns, 180 + (Math.floor(index / columns) * 400) / rows);
      object.setScale(count > 40 ? 0.35 : 0.62);
      object.tint = new Color(index % 3 === 0 ? 0xe9a15c : index % 3 === 1 ? 0x74c3cc : 0xbd99da);
      this.world.addChild(object);
      const raster =
        representation === 'dense' || (representation === 'mixed' && index % 2 === 0) || (representation === 'sparse' && index < 3);
      this._casters.push({ sprite: object, raster });
    }

    for (let index = 0; index < (this._options.sprites ?? 0); index++) {
      const mote = new Sprite(Texture.white).setPosition(80 + ((index * 97) % 1110), 140 + ((index * 53) % 490));
      mote.width = mote.height = 3 + (index % 4);
      mote.tint = new Color(index % 2 === 0 ? 0x899aa1 : 0x576a73);
      this.world.addChild(mote);
    }

    const countLights = this._options.lights ?? 8;

    for (let index = 0; index < countLights; index++) {
      const lamp = new PointLight({
        color: new Color(index % 3 === 0 ? 0xffc577 : index % 3 === 1 ? 0x72ddf0 : 0xdd9cff),
        radius: 600,
        intensity: 1.4,
        softness: 0.22,
      });
      this.world.addChild(lamp);
      this.lights.push(lamp);
    }

    if (this._options.fields !== false || this._options.medium === true) {
      this._buildField();
    }

    this._buildLighting();
    this.setFrame(0);

    if (this._options.hud !== false) {
      this._buildControls();
    }
  }

  private _wall(x: number, y: number, width: number, height: number, color: number): void {
    const graphic = new Graphics();
    graphic.fillColor = new Color(color);
    graphic.drawRectangle(0, 0, width, height);
    graphic.setPosition(x, y);
    this.world.addChild(graphic);
    this._walls.push({ graphic, width, height });
  }

  private _buildField(): void {
    const scale = this.app.width / 1280;
    const fluid = this.track(
      new FluidField({
        width: 48,
        height: 48,
        bounds: { x: 900 * scale, y: 380 * scale, width: 180 * scale, height: 200 * scale },
        pressureIterations: 12,
        buoyancy: 40,
        densityDissipation: 0.65,
      }),
    );
    fluid.addSource(new FluidSource({ x: 990 * scale, y: 545 * scale, radius: 22 * scale, temperature: 4, density: 2, velocityY: -35 }));
    this._fluid = fluid;
    this._fluidDisplay = this.track(new FluidRenderer(fluid, { mode: 'fire', resolution: 0.5, exposure: 2.2 }));
    this._emission = new FieldEmission(fluid.scalars, { color: [1, 0.28, 0.035], intensity: 2, radius: 160 * scale, samples: 8 });
    this._medium = new DensityMedium(fluid.scalars, { extinction: 0.009, samples: 8, scattering: 0.12 });
  }

  private _buildLighting(): void {
    if (this.lighting !== undefined) {
      this.systems.remove(this.lighting);
      this.lighting.destroy();
    }

    this.lighting = this.systems.add(
      new RadianceLighting({
        ambient: new Color(0x080c12),
        lightResolution: this._lightResolution,
        probeSpacing: this._options.probeSpacing ?? 2,
        bounce: this._bounce ? 0.7 : 0,
        ...(this._emission === null || this._options.fields === false ? {} : { fieldEmission: this._emission }),
        ...(this._medium === null || this._options.medium !== true ? {} : { densityMedium: this._medium }),
      }),
    );

    for (const lamp of this.lights) {
      this.lighting.add(lamp);
    }

    for (const { graphic, width, height } of this._walls) {
      this.lighting.occludeFrom(
        new PolygonOccluder(
          [
            { x: 0, y: 0 },
            { x: width, y: 0 },
            { x: width, y: height },
            { x: 0, y: height },
          ],
          { node: graphic },
        ),
      );
    }

    for (const { sprite, raster } of this._casters) {
      this.lighting.occludeFrom(
        raster
          ? new AlphaOccluder(sprite)
          : new PolygonOccluder(
              [
                { x: -27, y: -27 },
                { x: 27, y: -27 },
                { x: 27, y: 27 },
                { x: -27, y: 27 },
              ],
              { node: sprite },
            ),
      );

      if (this._normals) {
        this.lighting.normalsFrom(sprite, this._normalSource);
      }
    }
  }

  private _buildControls(): void {
    const heading = new Label('Radiance Rooms / Next', { fontFamily: 'Georgia', fontSize: 33, fillColor: new Color(0xffedcf) });
    heading.setPosition(32, 24);
    const caption = new Label('Colored bounce. Raster silhouettes. Thin walls. Live field emission.', {
      fontSize: 13,
      fillColor: new Color(0xc0dbdd),
    });
    caption.setPosition(34, 69);
    this.ui.addChild(heading, caption);

    const toggleMotion = (): void => {
      this.moving = !this.moving;
    };

    const panel = demoPanel({
      scene: this,
      title: 'Radiance transport',
      layout: 'bar',
      controls: {
        bounce: toggle('Colored bounce', this._bounce),
        normals: toggle('Normals', this._normals),
        quality: choice('Field resolution', ['1', '0.5'] as const, '1'),
        debug: choice('View', ['lit', 'light', 'mask', 'normals'] as const),
      },
      actions: { 'Play / Pause': toggleMotion },
      hint: 'Space pauses. Lower field resolution is a separate quality setting; retained transport does not change ray sampling.',
      onChange: (_key, _value, values) => {
        const changed =
          values.bounce !== this._bounce || values.normals !== this._normals || Number(values.quality) !== this._lightResolution;
        this._bounce = values.bounce;
        this._normals = values.normals;
        this._lightResolution = Number(values.quality);

        if (changed) {
          this._buildLighting();
        }

        this.lighting.debug = values.debug === 'lit' ? null : values.debug;
      },
    });

    // Keep browser-default capture while dispatching the shortcut in native key order.
    this.inputs.onStart(Keyboard.Space);

    const handleSpace = (channel: number): void => {
      if (channel === Keyboard.Space && this.app.scenes.currentScene === this && !this.paused && this.app.interaction.focused === null) {
        toggleMotion();
      }
    };

    this.app.input.onKeyDown.add(handleSpace);
    this.track({ destroy: () => this.app.input.onKeyDown.remove(handleSpace) });
    this.app.backend.setGpuTimingEnabled(true);
    let nextStatus = 0;
    this.systems.add({
      postFrame: () => {
        if (this.app.frameCount >= nextStatus) {
          nextStatus = this.app.frameCount + 20;
          const gpu = this.app.backend.stats.gpuFrameTimeMs;
          panel.status(
            `${this.lights.length} lights | ${this._casters.length} casters | ${this.app.width} x ${this.app.height} view | DPR ${this.app.pixelRatio} | field scale ${this._lightResolution} | GPU frame ${gpu === null ? 'unavailable' : `${gpu.toFixed(2)} ms`}`,
          );
        }
      },
    });
  }

  public setFrame(frame: number): void {
    this.elapsed = frame / 60;
    this._animate();

    if (this.deterministic && this.moving) {
      this._fluid?.update(Time.seconds(1 / 60));
    }
  }

  private _animate(): void {
    const lightTime = this.motion === 'lights' || this.motion === 'combined' ? this.elapsed : 0;

    for (let index = 0; index < this.lights.length; index++) {
      const lamp = this.lights[index];
      lamp.setPosition(
        150 + (index % 3) * 355 + Math.sin(lightTime * 0.7 + index * 2.4) * 65,
        265 + (Math.floor(index / 3) % 2) * 240 + Math.cos(lightTime * 0.5 + index) * 55,
      );
    }

    if (this._casters[0] !== undefined) {
      this._casters[0].sprite.rotation = this.motion === 'geometry' || this.motion === 'combined' ? this.elapsed * 30 : 0;
    }

    const cameraTime = this.motion === 'camera' ? this.elapsed : 0;
    const view = this.app.rendering.view;
    view.center.set(this.app.width / 2 + Math.sin(cameraTime * 0.65) * 90, this.app.height / 2 + Math.sin(cameraTime * 0.45) * 45);
    view.rotation = Math.sin(cameraTime * 0.35) * 7;
    view.setZoom(1 + Math.sin(cameraTime * 0.4) * 0.08);
  }

  public override update(delta: Seconds): void {
    if (this.deterministic) {
      this.updateMs = 0;

      return;
    }

    const started = performance.now();

    if (this.moving) {
      this.elapsed += Math.min(delta, 1 / 20);
      this._animate();
      this._fluid?.update(delta);
    }

    this.updateMs = performance.now() - started;
  }

  public override draw(context: RenderingContext): void {
    const started = performance.now();
    this._fluid?.execute(context.backend);
    context.render(this.root);

    if (this._fluidDisplay !== null) {
      this._fluidDisplay.time = this.elapsed;
      this._fluidDisplay.render(context);
    }

    this.drawSubmissionMs = performance.now() - started;
  }
}

export const startRadianceShowcase = async (): Promise<Application> => {
  const requested = new URLSearchParams(location.search).get('backend');
  const app = new Application({
    scenes: { RadianceRoomsNextScene },
    backend: { type: requested === 'webgl2' || requested === 'webgpu' ? requested : 'auto' },
    canvas: { width: 1280, height: 720, pixelRatio: 1, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
    rendering: { color: { workingFormat: 'hdr', toneMapping: 'reinhard' } },
    clearColor: Color.black,
  });
  await startExample(app, () => app.start(RadianceRoomsNextScene));

  return app;
};
