import {
  Application,
  Color,
  FixedResolutionCanvasSizing,
  Graphics,
  Keyboard,
  Label,
  type Pointer,
  type RenderingContext,
  Scene,
  type Seconds,
  Texture,
  TextureFormat,
  Time,
} from '@codexo/exojs';
import {
  Camera3D,
  createBox3D,
  createCrystal3D,
  createCylinder3D,
  createSphere3D,
  type Geometry3D,
  InstancedMesh3D,
  LitMaterial3D,
  type Material3D,
  Mesh3D,
  Node3D,
  PointLight3D,
  SpatialEnvironment,
  SpatialView,
  Sprite3D,
  UnlitMaterial3D,
} from '@codexo/exojs/spatial';
import { ScreenSpaceLighting } from '@codexo/exojs/spatial/lighting';
import { FluidField, FluidRenderer, FluidSource } from '@codexo/exojs/vfx';
import { choice, demoPanel, slider, startExample, toggle } from '@examples/runtime';

export type LightingShowcaseKind = 'interior' | 'hd2d' | 'vfx' | 'outdoor';
export type LightingShowcaseMotion = 'static' | 'lights' | 'geometry' | 'camera' | 'combined';

const headings = {
  interior: ['The Chromatic Archive', 'Dynamic interior illumination'],
  hd2d: ['The Lantern Courtyard', 'Atmospheric HD-2D illumination'],
  vfx: ['The Ember Observatory', 'Native emissive fields and dynamic light'],
  outdoor: ['The Sunlit Clearing', 'Stylized outdoor illumination'],
} as const;

/** Small authored pixel character, rendered by Sprite3D with the native cutout material. */
const characterTexture = (): Texture => {
  const canvas = document.createElement('canvas');
  canvas.width = 24;
  canvas.height = 36;
  const paint = canvas.getContext('2d');

  if (paint === null) {
    throw new Error('Cannot create the character texture.');
  }

  paint.fillStyle = '#172d3a';
  paint.fillRect(6, 12, 12, 21);
  paint.fillStyle = '#e2ab72';
  paint.fillRect(8, 6, 8, 10);
  paint.fillStyle = '#e6bb55';
  paint.fillRect(5, 14, 14, 12);
  paint.fillStyle = '#9b5345';
  paint.fillRect(4, 3, 16, 5);
  paint.fillRect(8, 0, 9, 5);
  paint.fillStyle = '#bcded8';
  paint.fillRect(5, 31, 5, 4);
  paint.fillRect(14, 31, 5, 4);

  return new Texture(canvas);
};

/** Shared native scene for Playground controls and deterministic qualification workloads. */
export class AdvancedLightingScene extends Scene {
  public readonly world = new Node3D();
  public readonly camera = new Camera3D({ fovY: 0.65, near: 0.1, far: 80 });
  public readonly environment = new SpatialEnvironment();
  public readonly illumination = new ScreenSpaceLighting({
    quality: 'balanced',
    resolutionScale: 0.5,
    radius: 4,
    thickness: 0.18,
    intensity: 1,
    ambientOcclusion: 0.5,
    technique: 'ray-march',
  });
  public view!: SpatialView;
  public motion: LightingShowcaseMotion = 'combined';
  public playing = true;
  public deterministic = false;
  public elapsed = 0;
  public drawSubmissionMs = 0;
  public updateMs = 0;
  private readonly _kind: LightingShowcaseKind;
  private readonly _hud: boolean;
  private readonly _moving: Mesh3D[] = [];
  private readonly _emitters: Material3D[] = [];
  private readonly _lights: PointLight3D[] = [];
  private _fluid: FluidField | null = null;
  private _fire: FluidRenderer | null = null;
  private _character: Sprite3D | null = null;
  private _yaw = 0.32;
  private _pitch = 0.58;
  private _distance = 21;
  private _drag: number | null = null;
  private _lastX = 0;
  private _lastY = 0;
  private readonly _move = (pointer: Pointer): void => {
    if (pointer.id !== this._drag) {
      return;
    }

    this._yaw -= (pointer.x - this._lastX) * 0.006;
    this._pitch = Math.min(1.35, Math.max(0.1, this._pitch + (pointer.y - this._lastY) * 0.005));
    this._lastX = pointer.x;
    this._lastY = pointer.y;
  };
  private readonly _up = (): void => {
    this._drag = null;
  };
  private readonly _wheel = (_x: number, y: number): void => {
    this._distance = Math.min(36, Math.max(10, this._distance * Math.exp(y * 0.001)));
  };

  public constructor(kind: LightingShowcaseKind = 'interior', hud = true) {
    super();
    this._kind = kind;
    this._hud = hud;
  }

  public override init(): void {
    this.track(this.world);
    this.track(this.camera);
    this.track(this.illumination);
    this.attachComponentRoot(this.world);
    this.environment.sun.direction.set(-0.4, 0.85, 0.6);
    this.environment.sunIntensity = this._kind === 'hd2d' ? 1.6 : 0.55;
    this.environment.sunColor = [1, 0.84, 0.64];
    this.environment.ambientIntensity = this._kind === 'hd2d' ? 0.3 : 0.12;
    this.environment.skyAmbient = [0.35, 0.46, 0.65];
    this.environment.groundAmbient = [0.12, 0.15, 0.18];
    this.environment.shadowEnabled = true;
    this.environment.shadowExtent = 15;
    this.environment.fogColor = [0.035, 0.055, 0.085];
    this.environment.fogStart = 14;
    this.environment.fogEnd = 40;
    this.environment.fogDensity = this._kind === 'hd2d' ? 0.38 : 0;

    if (this._kind === 'outdoor') {
      this.environment.sun.direction.set(-0.65, 0.9, 0.35);
      this.environment.sunIntensity = 1.05;
      this.environment.sunColor = [1, 0.9, 0.72];
      this.environment.ambientIntensity = 0.24;
      this.environment.skyAmbient = [0.42, 0.62, 0.86];
      this.environment.groundAmbient = [0.15, 0.22, 0.11];
      this.environment.fogColor = [0.2, 0.31, 0.4];
      this.environment.fogStart = 20;
      this.environment.fogEnd = 50;
      this.environment.fogDensity = 0.2;
      this._pitch = 0.62;
      this._distance = 24;
    }

    this.view = this.track(
      new SpatialView(this.world, this.camera, {
        width: this.app.width,
        height: this.app.height,
        environment: this.environment,
        illumination: this.illumination,
        format: TextureFormat.Rgba16F,
        shadowMapSize: 1024,
        clear: new Color(this._kind === 'outdoor' ? 0x739bb5 : 0x121c2b),
        present: false,
      }),
    );
    this.view.display.width = this.app.width;
    this.view.display.height = this.app.height;
    this.root.addChild(this.view.display);
    this._buildWorld();
    this.camera.setOrbit(this._yaw, this._pitch, this._distance, 0, 1.2, 0);

    if (this._hud) {
      this._buildControls();
      this.view.display.interactive = true;
      this.view.display.onPointerDown.add(event => {
        if (event.button === 2) {
          this._drag = event.pointer.id;
          this._lastX = event.x;
          this._lastY = event.y;
        }
      });
      this.app.input.onPointerMove.add(this._move);
      this.app.input.onPointerUp.add(this._up);
      this.app.input.onPointerCancel.add(this._up);
      this.app.input.onMouseWheel.add(this._wheel);
    }
  }

  private _mesh(geometry: Geometry3D, material: Material3D, x: number, y: number, z: number): Mesh3D {
    const mesh = new Mesh3D(geometry, material).setPosition(x, y, z);
    this.world.addChild(mesh);

    return mesh;
  }

  private _buildWorld(): void {
    if (this._kind === 'outdoor') {
      this._buildOutdoorWorld();

      return;
    }

    const box = this.track(createBox3D(1, 1, 1, { aoBottom: 1 }));
    const stone = this.track(new LitMaterial3D({ color: 0xbbc5c6, specular: 0.05 }));
    const dark = this.track(new LitMaterial3D({ color: 0x29414a, specular: 0.15 }));
    const gold = this.track(new LitMaterial3D({ color: 0x9c7d52, specular: 0.3 }));
    this._mesh(box, dark, 0, -0.5, 0).setScale(13.2, 0.9, 11.2);
    const tiles = new InstancedMesh3D(box, stone, { initialCapacity: 120 });
    this.world.addChild(tiles);

    for (let z = 0; z < 10; z++) {
      for (let x = 0; x < 12; x++) {
        tiles.add({
          position: { x: x - 5.5, y: 0, z: z - 4.5 },
          scale: { x: 0.97, y: 0.12, z: 0.97 },
          color: (x + z) % 2 === 0 ? [0.9, 0.94, 1, 1] : [0.7, 0.75, 0.8, 1],
        });
      }
    }

    this._mesh(box, stone, 0, 2.5, -5).setScale(13, 5, 0.3);
    this._mesh(box, stone, -6.2, 2.5, 0).setScale(0.3, 5, 10);
    this._mesh(box, gold, 0, 0.3, -4.7).setScale(12.5, 0.18, 0.2);
    this._mesh(box, gold, -5.95, 0.3, 0).setScale(0.2, 0.18, 9.5);
    const column = this.track(createCylinder3D(0.25, 0.33, 4.8, 16));

    for (const x of [-5, -2.5, 0, 2.5, 5]) {
      this._mesh(column, stone, x, 2.4, -4.5);
      this._mesh(box, gold, x, 4.8, -4.5).setScale(0.8, 0.22, 0.8);
    }

    const colors = [0xf04c43, 0x47cbd9, 0xd7b65b];
    const linearColors: Array<[number, number, number]> = [
      [1, 0.14, 0.05],
      [0.03, 0.6, 1],
      [1, 0.6, 0.18],
    ];

    for (let index = 0; index < 3; index++) {
      const x = -3.8 + index * 3.8;
      const emissive = this.track(new LitMaterial3D({ color: colors[index], emissive: 3, specular: 0 }));
      this._emitters.push(emissive);
      this._mesh(box, dark, x, 2.5, -4.7).setScale(2.4, 3, 0.2);
      this._mesh(box, emissive, x, 2.5, -4.54).setScale(1.9, 2.5, 0.12);
      const lamp = new PointLight3D({ position: { x, y: 2, z: -2.8 }, color: linearColors[index], intensity: 1.8, radius: 6 });
      this.environment.pointLights.push(lamp);
      this._lights.push(lamp);
    }

    const sphere = this.track(createSphere3D(0.65, 24, 16));
    const crystal = this.track(createCrystal3D(0.65, 1.9, 6));

    for (let index = 0; index < 6; index++) {
      const x = -3.8 + (index % 3) * 3.8;
      const z = index < 3 ? -1.5 : 2;
      this._mesh(box, dark, x, 0.45, z).setScale(1.8, 0.7, 1.6);
      const object = this._mesh(index % 2 === 0 ? sphere : crystal, stone, x, index % 2 === 0 ? 1.45 : 1.7, z);
      this._moving.push(object);
    }

    // Thin geometry and a mirrored/nonuniform instance expose the gather's difficult cases.
    this._mesh(box, gold, 1.4, 1.3, 0.3).setScale(0.045, 2.5, 2.2);
    this._mesh(crystal, stone, 4.7, 1.1, 3.5).setScale(-0.8, 0.9, 1.3);

    if (this._kind === 'hd2d') {
      this.camera.projection = 'orthographic';
      this.camera.orthoHeight = 14;
      this._pitch = 0.72;
      const character = new Sprite3D(this.track(characterTexture()), {
        width: 1.1,
        height: 1.65,
        billboard: 'cylindrical',
        material: this.track(new LitMaterial3D({ transparency: 'cutout', cullMode: 'none', specular: 0 })),
      });
      character.setPosition(-1.5, 0.08, 2.8);
      this.world.addChild(character);
      this._character = character;
      const greenery = this.track(new LitMaterial3D({ color: 0x527f63, specular: 0 }));
      const crown = this.track(createSphere3D(1, 12, 8));

      for (let index = 0; index < 5; index++) {
        this._mesh(crown, greenery, -4.6 + index * 2.4, 0.65, 4.4).setScale(0.85, 0.7, 0.7);
      }
    }

    if (this._kind === 'vfx') {
      this._buildFire();
    }
  }

  private _buildOutdoorWorld(): void {
    const box = this.track(createBox3D(1, 1, 1, { aoBottom: 1 }));
    const earth = this.track(new LitMaterial3D({ color: 0x65594b, specular: 0 }));
    const grass = this.track(new LitMaterial3D({ color: 0x789760, specular: 0 }));
    const stone = this.track(new LitMaterial3D({ color: 0xa5aaa0, specular: 0.06 }));
    const bark = this.track(new LitMaterial3D({ color: 0x70513b, specular: 0 }));
    const foliage = this.track(new LitMaterial3D({ color: 0x32674f, specular: 0 }));
    const tips = this.track(new LitMaterial3D({ color: 0x6a8b4b, specular: 0 }));
    this._mesh(box, earth, 0, -0.5, 0).setScale(15.2, 1, 13.2);
    this._mesh(box, grass, 0, 0.05, 0).setScale(15, 0.1, 13);
    const path = new InstancedMesh3D(box, stone, { initialCapacity: 18, label: 'outdoor-flagstones' });
    this.world.addChild(path);

    for (let row = 0; row < 6; row++) {
      for (let column = 0; column < 3; column++) {
        path.add({
          position: { x: (column - 1) * 1.1 + Math.sin(row * 0.8) * 0.55, y: 0.16, z: -4.3 + row * 1.6 },
          scale: { x: 0.94, y: 0.12, z: 1.25 },
          color: (row + column) % 2 === 0 ? [0.95, 0.94, 0.88, 1] : [0.76, 0.82, 0.8, 1],
        });
      }
    }

    // Low terraces leave the clearing open to the sky on every side.
    this._mesh(box, stone, -4.4, 0.32, 1.5).setScale(2.8, 0.5, 2.4);
    this._mesh(box, grass, -4.4, 0.61, 1.5).setScale(2.7, 0.08, 2.3);
    this._mesh(box, stone, 4.5, 0.4, -1.2).setScale(2.4, 0.66, 2.6);
    this._mesh(box, grass, 4.5, 0.77, -1.2).setScale(2.3, 0.08, 2.5);
    const trunk = this.track(createCylinder3D(0.21, 0.14, 1.4, 8));
    const crown = this.track(createCylinder3D(1.15, 0.06, 2.4, 8));
    const trees = [
      [-5.7, -3.9, 1.05],
      [-5.6, 3.1, 0.88],
      [-3.1, -5.2, 1.15],
      [3.7, -5.1, 1.1],
      [5.8, -3.4, 0.96],
      [5.8, 3.1, 0.84],
    ] as const;

    for (const [x, z, scale] of trees) {
      this._mesh(trunk, bark, x, 0.1 + 0.7 * scale, z).setScale(scale, scale, scale);
      this._mesh(crown, foliage, x, 0.1 + 1.9 * scale, z).setScale(scale, scale, scale);
      this._mesh(crown, tips, x, 0.1 + 2.8 * scale, z).setScale(scale * 0.72, scale * 0.75, scale * 0.72);
    }

    const rock = this.track(createCrystal3D(0.85, 1.4, 6));
    const rocks = [
      [-3.7, -1.7],
      [-2.2, -0.4],
      [3.9, 1.6],
      [1.7, 1.8],
      [2.8, -3.1],
      [-4.4, 3.8],
      [0.8, 4.5],
      [-0.5, -4.8],
    ] as const;

    for (const [index, [x, z]] of rocks.entries()) {
      this._mesh(rock, stone, x, 0.35, z)
        .setScale(0.8 + (index % 3) * 0.2, 0.65 + (index % 2) * 0.15, 0.7 + (index % 4) * 0.1)
        .setRotationEuler(index * 0.7);
    }

    const shrub = this.track(createSphere3D(1, 10, 6));
    const shrubs = new InstancedMesh3D(shrub, tips, { initialCapacity: 12, label: 'outdoor-shrubs' });
    this.world.addChild(shrubs);

    for (let index = 0; index < 12; index++) {
      const angle = (index / 12) * Math.PI * 2;
      shrubs.add({
        position: { x: Math.sin(angle) * 6.6, y: 0.45, z: Math.cos(angle) * 5.7 },
        scale: { x: 0.45 + (index % 3) * 0.1, y: 0.35, z: 0.4 },
      });
    }

    const patches = [
      { x: -3.2, z: -0.8, color: 0xf04c43, light: [1, 0.14, 0.05] },
      { x: 2.8, z: 0.9, color: 0x47cbd9, light: [0.03, 0.6, 1] },
      { x: 0.2, z: 3.9, color: 0xd7b65b, light: [1, 0.6, 0.18] },
    ] as const;

    for (const patch of patches) {
      const emissive = this.track(new LitMaterial3D({ color: patch.color, emissive: 3, specular: 0 }));
      this._emitters.push(emissive);
      this._mesh(box, stone, patch.x, 0.2, patch.z).setScale(1.5, 0.2, 0.8);
      this._mesh(box, emissive, patch.x, 0.32, patch.z).setScale(1.25, 0.04, 0.65);
      const lamp = new PointLight3D({
        position: { x: patch.x, y: 1.2, z: patch.z },
        color: [...patch.light],
        intensity: 1.8,
        radius: 4.5,
      });
      this.environment.pointLights.push(lamp);
      this._lights.push(lamp);
    }
  }

  private _buildFire(): void {
    // Keep the source in front of the central display prop. Its dense base is
    // about 0.7 world units above the floor, just above the brazier rim.
    const support = this.track(new LitMaterial3D({ color: 0x7d6152, specular: 0.12 }));
    const stem = this.track(createCylinder3D(0.18, 0.34, 0.5, 16));
    const bowl = this.track(createCylinder3D(0.55, 0.3, 0.2, 20));
    this._mesh(stem, support, 0, 0.31, 3.8);
    this._mesh(bowl, support, 0, 0.58, 3.8);
    const fluid = this.track(
      new FluidField({
        width: 64,
        height: 64,
        bounds: { x: 0, y: 0, width: 160, height: 160 },
        pressureIterations: 12,
        densityDissipation: 0.8,
        temperatureDissipation: 1.5,
        buoyancy: 85,
        vorticity: 10,
      }),
    );
    fluid.addSource(new FluidSource({ x: 80, y: 136, radius: 17, density: 3, temperature: 7, velocityY: -30, color: [1, 0.2, 0.025] }));
    const fire = this.track(new FluidRenderer(fluid, { mode: 'fire', resolution: 0.8, exposure: 2.4, detail: 0.25 }));
    const surface = new Sprite3D(fire.texture, {
      width: 3.4,
      height: 3.4,
      billboard: 'cylindrical',
      material: this.track(new UnlitMaterial3D({ transparency: 'cutout', emissive: 1.2, castShadow: false, cullMode: 'none' })),
    });
    surface.setPosition(0, 0.2, 3.8);
    this.world.addChild(surface);
    this._fluid = fluid;
    this._fire = fire;
  }

  private _buildControls(): void {
    const [heading, subtitle] = headings[this._kind];
    const title = new Label(heading, { fontFamily: 'Georgia', fontSize: 35, fillColor: new Color(0xffefd7) });
    title.setPosition(26, 22);
    const caption = new Label(subtitle, { fontSize: 13, fillColor: new Color(0xb9d7db) });
    caption.setPosition(29, 66);
    const rule = new Graphics();
    rule.fillColor = new Color(0xd9b87a);
    rule.drawRectangle(29, 89, 84, 2);
    this.ui.addChild(title, caption, rule);
    const panel = demoPanel({
      scene: this,
      title: 'Illumination',
      hint: 'Right-drag orbit. Wheel zoom. Space pauses. Screen-space light cannot see hidden emitters.',
      controls: {
        indirect: toggle('Indirect light', true),
        technique: choice('Gather', ['Diffuse rays', 'Visibility bitmask (experimental)'] as const),
        quality: choice('Quality', ['low', 'balanced', 'high'] as const, 'balanced'),
        resolution: choice('Lighting scale', ['0.25', '0.5', '1'] as const, '0.5'),
        occlusion: slider('Ambient occlusion', { min: 0, max: 1, step: 0.1, value: 0.5 }),
        moving: toggle('Motion', true),
      },
      onChange: (_key, _value, values) => {
        this.illumination.enabled = values.indirect;
        this.illumination.technique = values.technique === 'Diffuse rays' ? 'ray-march' : 'visibility-bitmask';
        this.illumination.quality = values.quality;
        this.illumination.resolutionScale = Number(values.resolution);
        this.illumination.ambientOcclusion = values.occlusion;
        this.playing = values.moving;
      },
      actions: {
        'Camera cut': () => {
          this._yaw += 0.8;
        },
      },
    });
    this.inputs.onTrigger(Keyboard.Space, () => panel.step('moving'));
    let nextStatus = 0;
    this.systems.add({
      postFrame: () => {
        if (this.app.frameCount < nextStatus) {
          return;
        }

        nextStatus = this.app.frameCount + 20;
        const stats = this.app.backend.stats;
        panel.status(
          `${this.app.backend.backendType} | ${this.view.texture.width} x ${this.view.texture.height} output | CPU submit ${this.drawSubmissionMs.toFixed(2)} ms | GPU frame ${stats.gpuFrameTimeMs === null ? 'unavailable' : `${stats.gpuFrameTimeMs.toFixed(2)} ms`}`,
        );
      },
    });
    this.app.backend.setGpuTimingEnabled(true);
  }

  public setFrame(frame: number): void {
    this.elapsed = frame / 60;
    this._animate();

    if (this.deterministic && this.playing) {
      this._fluid?.update(Time.seconds(1 / 60));
    }
  }

  private _animate(): void {
    const time = this.elapsed;

    if (this.motion === 'lights' || this.motion === 'combined') {
      for (const [index, light] of this._lights.entries()) {
        light.position.z = -2.8 + Math.sin(time * 0.8 + index) * 0.7;
        light.intensity = 1.8 + Math.sin(time * 1.3 + index) * 0.7;
      }

      for (const [index, emitter] of this._emitters.entries()) {
        emitter.emissive = 2.6 + Math.sin(time * 0.65 + index) * 1.2;
      }
    }

    if (this.motion === 'geometry' || this.motion === 'combined') {
      for (const [index, object] of this._moving.entries()) {
        object.setRotationEuler(time * 0.3 + index, 0, 0);
      }

      if (this._character !== null) {
        this._character.position.x = Math.sin(time * 0.6) * 2.5;
      }
    }

    const yaw = this._yaw + (this.motion === 'camera' || this.motion === 'combined' ? Math.sin(time * 0.15) * 0.12 : 0);
    this.camera.setOrbit(yaw, this._pitch, this._distance, 0, 1.2, 0);
  }

  public override update(delta: Seconds): void {
    if (this.deterministic) {
      this.updateMs = 0;

      return;
    }

    const started = performance.now();

    if (this.playing) {
      this.elapsed += Math.min(delta, 1 / 20);
    }

    this._animate();

    if (this._fluid !== null && this.playing) {
      this._fluid.update(delta);
    }

    this.updateMs = performance.now() - started;
  }

  public override draw(context: RenderingContext): void {
    const started = performance.now();

    if (this._fluid !== null && this._fire !== null) {
      this._fluid.execute(context.backend);
      this._fire.time = this.elapsed;
      this._fire.prepareTexture(context.backend);
    }

    this.view.render(context);
    context.render(this.root);
    this.drawSubmissionMs = performance.now() - started;
  }

  public override destroy(): void {
    this.app.input.onPointerMove.remove(this._move);
    this.app.input.onPointerUp.remove(this._up);
    this.app.input.onPointerCancel.remove(this._up);
    this.app.input.onMouseWheel.remove(this._wheel);
    super.destroy();
  }
}

export const startLightingShowcase = async (kind: LightingShowcaseKind): Promise<Application> => {
  class Showcase extends AdvancedLightingScene {
    public constructor() {
      super(kind);
    }
  }

  const requested = new URLSearchParams(location.search).get('backend');
  const app = new Application({
    scenes: { Showcase },
    backend: { type: requested === 'webgl2' || requested === 'webgpu' ? requested : 'auto' },
    canvas: { width: 1280, height: 720, pixelRatio: 1, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
    rendering: { color: { workingFormat: 'hdr', toneMapping: 'reinhard' } },
    clearColor: Color.black,
  });
  await startExample(app, () => app.start(Showcase));

  return app;
};
