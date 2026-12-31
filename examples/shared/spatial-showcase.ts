import { Color, Scene, type Seconds } from '@codexo/exojs';
import { type InteractionEvent, Keyboard, type Pointer } from '@codexo/exojs/input';
import { SpatialEnvironment } from '@codexo/exojs/lighting/3d';
import { type ColorTextureFormat, Graphics, type RenderingContext, Texture, TextureFormat, WrapModes } from '@codexo/exojs/rendering';
import {
  Camera3D,
  createBox3D,
  createCylinder3D,
  createSphere3D,
  Geometry3D,
  type Material3D,
  Mesh3D,
  Node3D,
  type SpatialPickOptions,
  type SpatialPickResult,
  SpatialView,
  type SpatialViewOptions,
} from '@codexo/exojs/rendering/3d';
import { Button, Label } from '@codexo/exojs/ui';
import { unitsPerCssPixel } from '@examples/runtime';

/** Explicit native backend selection for reproducible Playground captures; ordinary visits use auto. */
export const spatialBackend = (): 'auto' | 'webgl2' | 'webgpu' => {
  const requested = new URLSearchParams(location.search).get('backend');

  return requested === 'webgl2' || requested === 'webgpu' ? requested : 'auto';
};

/** Deterministic authored textures; no external image/network or experimental renderer dependencies. */
export const surfaceTexture = (kind: 'stone' | 'wood' | 'roof' | 'grass'): Texture => {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 64;
  const ctx = canvas.getContext('2d');

  if (ctx === null) {
    throw new Error('Canvas texture authoring is unavailable.');
  }

  const palettes = {
    stone: ['#9ca5a1', '#667875', '#c4c5b0'],
    wood: ['#745339', '#3f332d', '#a0794c'],
    roof: ['#416d79', '#213b49', '#71a2a3'],
    grass: ['#57765a', '#354c42', '#8d9a64'],
  };
  const palette = palettes[kind];
  ctx.fillStyle = palette[0] ?? '#777';
  ctx.fillRect(0, 0, 64, 64);

  for (let index = 0; index < 460; index++) {
    const x = (index * 37 + index * index * 3) % 64;
    const y = (index * 19 + Math.floor(index / 7) * 11) % 64;
    ctx.globalAlpha = 0.13 + (index % 4) * 0.04;
    ctx.fillStyle = palette[(index % 2) + 1] ?? '#999';
    ctx.fillRect(x, y, kind === 'wood' ? 1 : 2, kind === 'wood' ? 12 : 2);
  }

  ctx.globalAlpha = 0.5;
  ctx.fillStyle = palette[1] ?? '#333';

  if (kind === 'stone' || kind === 'roof') {
    for (let y = 0; y < 64; y += kind === 'roof' ? 8 : 16) {
      ctx.fillRect(0, y, 64, 1);

      for (let x = y % 32 === 0 ? 0 : 16; x < 64; x += 32) {
        ctx.fillRect(x, y, 1, 16);
      }
    }
  }

  const image = new Texture(canvas);
  image.wrapMode = WrapModes.Repeat;

  return image;
};

export abstract class SpatialShowcaseScene extends Scene {
  protected readonly spatialRoot = new Node3D();
  protected readonly camera = new Camera3D({ fovY: 0.68, near: 0.15, far: 180 });
  protected readonly atmosphere = new SpatialEnvironment();
  protected readonly spatialFormat: ColorTextureFormat = TextureFormat.Rgba8Srgb;
  protected view!: SpatialView;
  protected readonly status = new Label('', { fontSize: 13, fillColor: new Color(0xc8d7cb) });
  protected elapsed = 0;
  protected playing = true;
  protected yaw = 0.64;
  protected pitch = 0.56;
  protected distance = 33;
  protected minimumDistance = 12;
  protected maximumDistance = 65;
  protected targetY = 1;
  protected readonly pickOptions: SpatialPickOptions = {};
  protected readonly viewOptions: Partial<SpatialViewOptions> = {};
  protected readonly heading?: string;
  protected readonly subtitle?: string;
  protected readonly instructions?: string;
  private readonly sceneButtons: Button[] = [];
  private orbitPointer: number | null = null;
  private previousX = 0;
  private previousY = 0;
  private statusClock = 0;
  private readonly onMove = (pointer: Pointer): void => {
    if (pointer.id !== this.orbitPointer) {
      return;
    }

    this.yaw -= (pointer.x - this.previousX) * 0.006;
    this.pitch = Math.min(1.25, Math.max(0.15, this.pitch + (pointer.y - this.previousY) * 0.004));
    this.previousX = pointer.x;
    this.previousY = pointer.y;
  };
  private readonly onUp = (): void => {
    this.orbitPointer = null;
  };
  private readonly onWheel = (_x: number, y: number): void => {
    this.distance = Math.max(this.minimumDistance, Math.min(this.maximumDistance, this.distance * Math.exp(y * 0.001)));

    if (this.camera.projection === 'orthographic') {
      this.camera.orthoHeight = 2 * this.distance * Math.tan(this.camera.fovY / 2);
    }
  };
  private readonly onDown = (event: InteractionEvent): void => {
    if (event.button === 2) {
      this.orbitPointer = event.pointer.id;
      this.previousX = event.x;
      this.previousY = event.y;
    } else if (event.button === 0) {
      this.onPick(this.view.pickFromDisplay(event.x, event.y, false, this.pickOptions));
    }
  };

  public override init(): void {
    this.track(this.spatialRoot);
    this.track(this.camera);
    this.attachComponentRoot(this.spatialRoot);
    this.atmosphere.sun.direction.set(-0.45, 0.85, 0.5);
    this.atmosphere.sun.color = [1, 0.86, 0.66];
    this.atmosphere.sun.intensity = 1.4;
    this.atmosphere.shadowEnabled = true;
    this.atmosphere.shadowExtent = 22;
    this.atmosphere.ambientIntensity = 0.55;
    this.atmosphere.fogColor = [0.12, 0.22, 0.24];
    this.atmosphere.fogStart = 25;
    this.atmosphere.fogEnd = 85;
    this.atmosphere.fogDensity = 0.55;
    this.view = this.track(
      new SpatialView(this.spatialRoot, this.camera, {
        width: 1280,
        height: 720,
        format: this.spatialFormat,
        environment: this.atmosphere,
        clear: new Color(0x567d84),
        present: false,
        shadowMapSize: 1024,
        ...this.viewOptions,
      }),
    );
    this.root.addChild(this.view.display);
    this.view.display.interactive = true;
    this.view.display.onPointerDown.add(this.onDown);
    this.app.input.onPointerMove.add(this.onMove);
    this.app.input.onPointerUp.add(this.onUp);
    this.app.input.onPointerCancel.add(this.onUp);
    this.app.input.onMouseWheel.add(this.onWheel);

    if (this.heading) {
      this.buildHud(this.heading);
    }

    this.buildWorld();
    this.camera.setOrbit(this.yaw, this.pitch, this.distance, 0, this.targetY, 0);
  }

  private buildHud(title: string): void {
    const backdrop = new Graphics();
    backdrop.fillColor = new Color(0x101f25, 0.88);
    backdrop.drawRectangle(0, 654, 1280, 66);
    this.ui.addChild(backdrop);
    const eyebrow = new Label('EXOJS   /   NATIVE SPATIAL', { fontSize: 12, fontWeight: '700', fillColor: new Color(0xe4c891) });
    eyebrow.setPosition(30, 25);
    const heading = new Label(title, { fontFamily: 'Georgia', fontSize: 36, fillColor: new Color(0xfff0d4) });
    heading.setPosition(28, 44);
    const subtitle = new Label(this.subtitle ?? '', { fontSize: 14, fillColor: new Color(0xe0e8dd) });
    subtitle.setPosition(30, 91);
    const instructions = new Label(`${this.instructions ?? ''} · Space pause`, { fontSize: 12, fillColor: new Color(0xc8d7cb) });
    instructions.setPosition(30, 682);
    this.status.setPosition(30, 661);
    this.ui.addChild(eyebrow, heading, subtitle, instructions, this.status);
    const pause = this.command('Pause', 1038, () => {
      this.playing = !this.playing;
      pause.label = this.playing ? 'Pause' : 'Resume';
    });
    this.inputs.onStart(Keyboard.Space, () => {
      // Space controls playback even while a canvas button holds keyboard focus.
      this.app.interaction.blur();
      this.playing = !this.playing;
      pause.label = this.playing ? 'Pause' : 'Resume';
    });
    this.command('Camera', 1142, () => {
      this.camera.projection = this.camera.projection === 'perspective' ? 'orthographic' : 'perspective';
      this.camera.orthoHeight = 2 * this.distance * Math.tan(this.camera.fovY / 2);
    });
  }

  /** A centered row of scene actions, sized for the displayed canvas. */
  protected action(label: string, run: () => void): Button {
    const button = new Button({
      label,
      width: 100,
      height: 44,
      fontSize: 15,
      cornerRadius: 8,
      color: new Color(0x192a40),
      hoverColor: new Color(0x2d516c),
      textColor: Color.white,
    });
    button.onClick.add(run);
    this.sceneButtons.push(button);
    this.ui.addChild(button);

    return button;
  }

  protected command(label: string, x: number, action: () => void): Button {
    const button = new Button({
      label,
      width: 94,
      height: 32,
      color: new Color(0x2d464b),
      hoverColor: new Color(0x46656b),
      textColor: new Color(0xf5ebd7),
      fontSize: 13,
      cornerRadius: 4,
    });
    button.setPosition(x, 671);
    button.onClick.add(action);
    this.ui.addChild(button);

    return button;
  }

  protected geometry<T extends Geometry3D>(geometry: T): T {
    return this.track(geometry);
  }

  protected material<T extends Material3D>(material: T): T {
    return this.track(material);
  }

  protected mesh(geometry: Geometry3D, material: Material3D, x: number, y: number, z: number, parent = this.spatialRoot): Mesh3D {
    const mesh = new Mesh3D(geometry, material);
    mesh.setPosition(x, y, z);
    parent.addChild(mesh);

    return mesh;
  }

  protected abstract buildWorld(): void;
  protected stepWorld(_delta: number): void {
    // Static scenes do not need a simulation step.
  }

  protected onPick(hit: SpatialPickResult | null): void {
    if (hit !== null) {
      this.status.text = `${hit.node.name || 'Spatial object'} · exact triangle ${hit.triangle ?? '—'} · distance ${hit.distance.toFixed(2)}`;
      this.statusClock = -2;
    }
  }

  protected beforeSpatial(_context: RenderingContext): void {
    // Scenes with live native render textures prepare them here.
  }

  public override update(delta: Seconds): void {
    const dt = this.playing ? Math.min(delta, 1 / 20) : 0;
    this.elapsed += dt;
    this.stepWorld(dt);
    this.camera.setOrbit(this.yaw, this.pitch, this.distance, 0, this.targetY, 0);

    if (!this.heading) {
      const k = Math.min(unitsPerCssPixel(this.app, this.app.canvas as HTMLCanvasElement), 1280 / (108 * this.sceneButtons.length + 8));

      this.ui.uiScale = k;

      for (let index = 0; index < this.sceneButtons.length; index++) {
        this.sceneButtons[index]!.setPosition(640 / k + 108 * (index - this.sceneButtons.length / 2) + 4, 720 / k - 52);
      }

      return;
    }

    this.statusClock += delta;

    if (this.statusClock > 0.3) {
      this.statusClock = 0;
      const metrics = this.view.metrics;

      if (metrics !== null) {
        const visibility =
          metrics.visibilityCounts === 'gpu-pending'
            ? 'visible count stays on the device'
            : `${metrics.visibleInstances.toLocaleString()} visible`;
        this.status.text = `${this.app.backend.backendType.toUpperCase()}  ·  ${visibility}  ·  ${metrics.drawCalls} draws  ·  ${(metrics.instanceUploadedBytes / 1024).toFixed(1)} KiB instance updates  ·  shared scene preparation`;
      }
    }
  }

  public override draw(context: RenderingContext): void {
    this.beforeSpatial(context);
    this.view.render(context);
    context.render(this.root);
  }

  public override destroy(): void {
    this.app.input.onPointerMove.remove(this.onMove);
    this.app.input.onPointerUp.remove(this.onUp);
    this.app.input.onPointerCancel.remove(this.onUp);
    this.app.input.onMouseWheel.remove(this.onWheel);
    super.destroy();
  }
}

export interface VillageGeometry {
  readonly box: Geometry3D;
  readonly wall: Geometry3D;
  readonly gable: Geometry3D;
  readonly stem: Geometry3D;
  readonly crown: Geometry3D;
}

/** Shared scene-owned resources let every cottage and tree use native geometry batching. */
export const createVillageGeometry = (scene: Scene): VillageGeometry => {
  const vertex = (x: number, y: number, z: number, nz: number, u: number, v: number): number[] => [x, y, z, 0, 0, nz, u, v, 1, 1, 1, 1];
  const vertices = new Float32Array([
    ...vertex(-1.2, 1.1, 1, 1, 0, 1),
    ...vertex(1.2, 1.1, 1, 1, 1, 1),
    ...vertex(0, 2.1, 1, 1, 0.5, 0),
    ...vertex(-1.2, 1.1, -1, -1, 0, 1),
    ...vertex(0, 2.1, -1, -1, 0.5, 0),
    ...vertex(1.2, 1.1, -1, -1, 1, 1),
  ]);

  return {
    box: scene.track(createBox3D()),
    wall: scene.track(createBox3D(2.4, 2.2, 2)),
    gable: scene.track(new Geometry3D(vertices, new Uint16Array([0, 1, 2, 3, 4, 5]), 'Cottage gables')),
    stem: scene.track(createCylinder3D(0.13, 0.09, 1.5, 6)),
    crown: scene.track(createSphere3D(1, 10, 7)),
  };
};

/** Ordinary spatial wall meshes directly parent their roof, doors, windows and gables. */
export const villageHouse = (
  parent: Node3D,
  x: number,
  z: number,
  scale: number,
  wall: Material3D,
  roof: Material3D,
  wood: Material3D,
  glass: Material3D,
  geometry: VillageGeometry,
): Node3D => {
  const body = new Mesh3D(geometry.wall, wall);
  body.setPosition(x, 1.1 * scale, z).setScale(scale);
  parent.addChild(body);
  body.name = 'Riverside cottage';
  const gable = new Mesh3D(geometry.gable, wall);
  body.addChild(gable);

  for (const sign of [-1, 1]) {
    const panel = new Mesh3D(geometry.box, roof);
    panel
      .setScale(1.6, 0.18, 2.6)
      .setPosition(sign * 0.67, 1.62, 0)
      .setRotationEuler(0, 0, -sign * 0.65);
    body.addChild(panel);
    const beam = new Mesh3D(geometry.box, wood);
    beam.setScale(0.13, 2.3, 0.15).setPosition(sign * 1.12, 0, 1.025);
    body.addChild(beam);
    const window = new Mesh3D(geometry.box, glass);
    window.setScale(0.42, 0.62, 0.07).setPosition(sign * 0.65, 0.25, 1.03);
    body.addChild(window);
    const sill = new Mesh3D(geometry.box, wood);
    sill.setScale(0.62, 0.12, 0.28).setPosition(sign * 0.65, -0.12, 1.12);
    body.addChild(sill);
    const shutter = new Mesh3D(geometry.box, wood);
    shutter.setScale(0.14, 0.7, 0.11).setPosition(sign * 0.96, 0.25, 1.05);
    body.addChild(shutter);
  }

  const door = new Mesh3D(geometry.box, wood);
  door.setScale(0.65, 1.4, 0.1).setPosition(0, -0.4, 1.04);
  body.addChild(door);
  const step = new Mesh3D(geometry.box, wall);
  step.setScale(0.92, 0.18, 0.65).setPosition(0, -1.02, 1.25);
  body.addChild(step);
  const chimney = new Mesh3D(geometry.box, wall);
  chimney.setScale(0.38, 1.2, 0.45).setPosition(0.6, 2.1, -0.5);
  body.addChild(chimney);

  return body;
};

export const gardenTree = (
  parent: Node3D,
  x: number,
  y: number,
  z: number,
  scale: number,
  trunk: Material3D,
  leaves: Material3D,
  geometry: VillageGeometry,
): void => {
  const stem = new Mesh3D(geometry.stem, trunk);
  stem.setPosition(x, y + 0.75 * scale, z).setScale(scale);
  parent.addChild(stem);

  for (const [dx, dy, dz, size] of [
    [-0.42, 1.85, 0.1, 0.82],
    [0.42, 2.05, 0.18, 0.86],
    [0, 2.7, -0.12, 0.72],
  ]) {
    const crown = new Mesh3D(geometry.crown, leaves);
    crown.setPosition(x + (dx ?? 0) * scale, y + (dy ?? 0) * scale, z + (dz ?? 0) * scale);
    crown.setScale((size ?? 1) * scale, (size ?? 1) * scale * 1.15, (size ?? 1) * scale);
    parent.addChild(crown);
  }
};
