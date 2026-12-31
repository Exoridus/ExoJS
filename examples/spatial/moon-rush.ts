import { Application, Color, FixedResolutionCanvasSizing, Scene, type Seconds } from '@codexo/exojs';
import { Keyboard } from '@codexo/exojs/input';
import { SpatialEnvironment } from '@codexo/exojs/lighting/3d';
import { DataTexture, type RenderingContext, TextureFormat } from '@codexo/exojs/rendering';
import {
  Camera3D,
  createBox3D,
  createSphere3D,
  DeformedMesh3D,
  Geometry3D,
  Material3D,
  Mesh3D,
  Node3D,
  PoseAtlas3D,
  SkinWeights3D,
  SpatialView,
} from '@codexo/exojs/rendering/3d';
import { SkeletonDefinition3D, SkeletonPose3D } from '@codexo/exojs/skeleton/3d';
import { Button, Label } from '@codexo/exojs/ui';
import { startExample } from '@examples/runtime';
import { spatialBackend } from '@examples/spatial-showcase';

// Every shell is modeled in its joint's own bind space. Rigid panels use one
// nonzero influence, so all ten articulated parts travel in one skinned mesh.
const buildSuit = (scene: Scene) => {
  const vertices: number[] = [];
  const indices: number[] = [];
  const joints: number[] = [];
  const weights: number[] = [];
  const box = createBox3D();
  const dome = createSphere3D(0.5, 10, 6);

  const panel = (joint: number, shape: Geometry3D, color: number, x: number, y: number, z: number, w: number, h: number, d: number) => {
    const base = vertices.length / 12;
    const v = shape.vertices;
    const linear = new Float32Array(4);
    new Color(color).writeLinear(linear, 0);

    for (let i = 0; i < v.length; i += 12) {
      const nx = v[i + 3] / w,
        ny = v[i + 4] / h,
        nz = v[i + 5] / d;
      const length = Math.hypot(nx, ny, nz);
      vertices.push(
        x + w * v[i],
        y + h * v[i + 1],
        z + d * v[i + 2],
        nx / length,
        ny / length,
        nz / length,
        0,
        0,
        linear[0],
        linear[1],
        linear[2],
        1,
      );
      joints.push(joint, 0, 0, 0);
      weights.push(1, 0, 0, 0);
    }

    for (const i of shape.indices) {
      indices.push(base + i);
    }
  };

  const porcelain = 0xffeed6,
    glass = 0x142035,
    orange = 0xff521c,
    light = 0x6dffff;
  panel(0, dome, orange, 0, 0.22, 0, 0.58, 0.75, 0.48);
  panel(0, box, glass, 0, 0.03, 0, 0.5, 0.14, 0.41);
  panel(0, box, porcelain, 0, 0.32, -0.23, 0.52, 0.55, 0.22);
  panel(0, box, glass, 0, 0.29, 0.23, 0.27, 0.19, 0.04);
  panel(0, box, light, 0, 0.31, 0.255, 0.16, 0.038, 0.016);
  panel(1, dome, porcelain, 0, 0.17, 0, 0.88, 0.78, 0.82);
  panel(1, dome, glass, 0, 0.14, 0.135, 0.84, 0.56, 0.66);
  panel(1, box, glass, 0.29, 0.51, 0, 0.035, 0.32, 0.035);
  panel(1, dome, orange, 0.29, 0.69, 0, 0.11, 0.11, 0.11);

  for (const side of [-1, 1]) {
    const hip = side === 1 ? 2 : 6;
    panel(1, box, light, side * 0.138, 0.15, 0.447, 0.052, 0.13, 0.035);
    panel(1, box, orange, side * 0.43, 0.14, 0, 0.1, 0.31, 0.23);
    panel(hip, box, glass, 0, -0.16, 0, 0.16, 0.4, 0.17);
    panel(hip, box, porcelain, 0, -0.13, 0.025, 0.19, 0.23, 0.21);
    panel(hip + 1, box, orange, 0, -0.16, 0, 0.2, 0.3, 0.2);
    panel(hip + 1, box, glass, 0, -0.32, 0.06, 0.23, 0.14, 0.34);
    panel(hip + 1, box, porcelain, 0, -0.29, 0.14, 0.23, 0.084, 0.2);
    panel(hip + 2, box, porcelain, 0, -0.11, 0, 0.19, 0.32, 0.24);
    panel(hip + 2, box, glass, 0, -0.26, 0, 0.15, 0.14, 0.16);
    panel(hip + 3, box, orange, 0, -0.11, 0, 0.18, 0.22, 0.18);
    panel(hip + 3, dome, glass, 0, -0.26, 0, 0.22, 0.24, 0.24);
  }

  box.destroy();
  dome.destroy();

  return {
    geometry: scene.track(new Geometry3D(new Float32Array(vertices), new Uint16Array(indices), 'Orbital suit')),
    material: scene.track(new Material3D({ specular: 0.32 })),
    definition: scene.track(new SkeletonDefinition3D({ joints: Array.from({ length: 10 }, (_, i) => i) })),
    skin: scene.track(new SkinWeights3D({ joints, weights, influences: 4, jointCount: 10 })),
  };
};

const population = 96;
const lanes = 12;

class Runner {
  readonly mesh: DeformedMesh3D;
  readonly bones = Array.from({ length: 10 }, () => new Node3D());
  private phase: number;
  private readonly lane: number;
  private readonly offset: number;
  private readonly pace: number;

  constructor(
    scene: Scene,
    world: Node3D,
    individual: Node3D,
    grouped: Node3D,
    atlas: PoseAtlas3D,
    suit: ReturnType<typeof buildSuit>,
    readonly index: number,
  ) {
    this.lane = index % lanes;
    const distance = Math.abs(this.lane - 5.5);
    this.offset = Math.floor(index / lanes) * 3.14 + ((index * 0.73) % 0.86) + distance * distance * 0.13;
    this.phase = index * 2.39;
    this.pace = 0.82 + ((index * 13) % 9) * 0.045;
    const b = this.bones;
    b[0].addChild(b[1].setPosition(0, 0.62, 0));

    for (const hip of [2, 6]) {
      const sign = hip === 2 ? 1 : -1;
      b[0].addChild(b[hip].setPosition(0.15 * sign, 0, 0), b[hip + 2].setPosition(0.351 * sign, 0.45, 0));
      b[hip].addChild(b[hip + 1].setPosition(0, -0.33, 0));
      b[hip + 2].addChild(b[hip + 3].setPosition(0, -0.29, 0));
    }

    const pose = scene.track(new SkeletonPose3D(suit.definition, b));
    const skin = { pose, weights: suit.skin };
    const member = new DeformedMesh3D(suit.geometry, suit.material, { skin });

    if (!atlas.tryAdd(member)) {
      throw new Error('All suits must share one layout.');
    }

    // Only the draw proxies are duplicated. Both read this runner's one live skeleton.
    world.addChild(b[0]);
    const mesh = new DeformedMesh3D(suit.geometry, suit.material, { skin });
    individual.addChild(mesh);
    this.mesh = mesh;
    grouped.addChild(member);
  }

  // The simulation owns position and playback. The atlas only sees finished poses.
  step(time: number, dt: number): void {
    // Track the pack at 3.2 m/s. The outer moving walkways carry the pit crew.
    const crew = this.lane === 0 || this.lane === lanes - 1;
    const idle = crew && Math.floor(this.index / lanes) % 3 !== 1;
    const t = time * this.pace + this.index * 0.83;
    const z = -this.offset + (idle ? 0 : 0.72 * Math.sin(t));
    const run = crew ? 0 : 0.62 + 0.38 * Math.cos(t);
    this.phase += dt * (idle ? 2 : 5.8 + run * 4.3) * this.pace;
    const b = this.bones;
    const stride = Math.sin(this.phase);
    const bounce = idle ? 0.018 * Math.cos(t * 2) : 0.02 + run * 0.08 - (0.025 + run * 0.057) * Math.cos(this.phase * 2);
    b[0]
      .setPosition((this.lane - 5.5) * 1.52 + 0.205 * Math.sin(t * 0.6), 0.72 + bounce, z)
      .setRotationEuler(idle ? (this.lane === 0 ? 1 : -1) : 0.12 * stride, run * 0.22);
    b[1].setRotationEuler(0.29 * Math.sin(t), -0.18 * run, 0.07 * Math.cos(t));

    for (let hip = 2; hip <= 6; hip += 4) {
      const sign = hip === 2 ? 1 : -1;
      const step = sign * stride;
      b[hip].setRotationEuler(0, idle ? 0 : step * (0.39 + 0.47 * run) - 0.25 * run - 0.1);
      b[hip + 1].setRotationEuler(0, idle ? 0 : 0.14 + Math.max(0, sign * Math.cos(this.phase)) * (0.43 + 0.87 * run));
      b[hip + 2].setRotationEuler(0, -step * (idle ? 0.08 : 0.42 + run * 0.51) + 0.23, sign * 0.18);
      b[hip + 3].setRotationEuler(0, -0.42 - run * 0.88);
    }
  }
}

const mint = new Color(0x67f5d0);
const chalk = new Color(0xfafff7);
const muted = new Color(0xabb9d1);
const ink = new Color(0x0b1224);
const slate = new Color(0x263552);

class MoonRush extends Scene {
  private readonly world = this.track(new Node3D());
  private readonly individual = new Node3D();
  private readonly grouped = new Node3D();
  private readonly camera = this.track(new Camera3D({ fovY: 0.665, far: 180 }));
  private readonly atlas = this.track(new PoseAtlas3D(population));
  private readonly runners: Runner[] = [];
  private readonly markings = new Node3D();
  private view!: SpatialView;
  private useAtlas = true;
  private requestedAtlas = true;
  private time = 0;
  private frames = 0;
  private switched = false;
  private skipInterval = false;
  private paletteBytes = 0;
  private readonly rows: Array<{ button: Button; state: Label; values: Label[] }> = [];

  private saving!: Label;
  private readonly draws = [0, 0];
  private uploadBytes = 0;
  private samples = 0;
  private cpu = 0;
  private interval = 0;

  public override init(): void {
    const sky = new SpatialEnvironment();
    sky.sun.direction.set(-0.74, 0.67, 0.31);
    sky.sun.color = [1, 0.76, 0.58];
    sky.sun.intensity = 1.65;
    sky.ambientIntensity = 0.88;
    sky.shadowEnabled = true;
    sky.shadowExtent = 21;
    sky.fogColor = [0.065, 0.046, 0.19];
    sky.fogStart = 12;
    sky.fogEnd = 66;
    sky.fogDensity = 0.47;
    this.camera.setOrbit(0.105, 0.28, 12.7, 0, 1.36, -4.1);
    this.view = this.track(
      new SpatialView(this.world, this.camera, {
        environment: sky,
        width: 1280,
        height: 560,
        shadowMapSize: 1024,
        format: TextureFormat.Rgba8Srgb,
        present: false,
        clear: new Color(0x241d42),
      }),
    );
    this.root.addChild(this.view.display);
    this.world.addChild(this.individual, this.grouped, this.markings);
    this.buildPort();
    const suit = buildSuit(this);

    for (let i = 0; i < population; i++) {
      this.runners.push(new Runner(this, this.world, this.individual, this.grouped, this.atlas, suit, i));
    }

    // This fixed suit uses the native deformation palette image in slot 11.
    const image = this.runners[0].mesh.renderMaterial.textureBindings?.textures[11];

    if (image instanceof DataTexture) {
      this.paletteBytes = image.buffer.byteLength;
    }

    this.scoreboard();
    this.systems.add({ postFrame: () => this.measure() });
  }

  private scoreboard(): void {
    const text = (value: string, x: number, y: number, size: number, color = muted) => {
      const label = new Label(value, { fontSize: size, fontWeight: '700', fillColor: color });
      label.setPosition(x, y);
      this.ui.addChild(label);

      return label;
    };

    text('MOON RUSH', 32, 19, 36, chalk);
    text(`${population} independent poses   /   ${this.app.backend.backendType.toUpperCase()}`, 34, 66, 18, mint);
    this.saving = text('Warming up…', 34, 93, 18, chalk);
    const x = [324, 500, 741, 926, 1095];
    text('Select renderer', 32, 574, 17);
    text('3D draws', x[0], 574, 17);
    text('Pose uploads', x[1], 574, 17);
    text('CPU prep', x[2], 574, 17);
    text('Frame', x[3], 574, 17);
    text('GPU total (est.)', x[4], 574, 17);

    for (const atlas of [false, true]) {
      const y = atlas ? 659 : 604;
      const button = new Button({
        label: atlas ? 'B    Pose atlas' : 'A    Individual',
        width: 200,
        height: 48,
        cornerRadius: 10,
        fontSize: 20,
        color: slate,
        hoverColor: new Color(0x415879),
        textColor: chalk,
      });
      button.setPosition(30, y);

      const choose = () => {
        this.requestedAtlas = atlas;
      };

      button.onClick.add(choose);
      this.inputs.onTrigger(atlas ? Keyboard.B : Keyboard.A, choose);
      this.ui.addChild(button);
      this.rows.push({ button, state: text('', 248, y + 14, 16), values: x.map(left => text('—', left, y + 8, 23)) });
    }
  }

  private select(atlas: boolean): void {
    this.useAtlas = this.grouped.visible = atlas;
    this.individual.visible = !atlas;
    this.samples = 0;
    this.cpu = this.interval = 0;

    for (const [index, row] of this.rows.entries()) {
      const live = index === Number(atlas);
      const fillColor = live ? mint : muted;
      row.button
        .setBackground(live ? mint : slate)
        .setBackground(live ? mint : new Color(0x415879), 'hover')
        .setFill({ color: live ? mint : slate, cornerRadius: 10 }, 'focused')
        .setBackground(live ? mint : slate, 'pressed')
        .setTextStyle({ fontWeight: '700', fillColor: live ? ink : chalk });
      row.state.text = live ? 'LIVE' : this.draws[index] ? 'LAST' : '';
      row.state.setTextStyle({ fillColor });

      for (const value of row.values) {
        value.setTextStyle({ fillColor });
      }
    }
  }

  private measure(): void {
    const stats = this.app.backend.stats;
    const m = this.view.metrics;
    this.frames++;

    // Frame intervals end at frame start. Drop both intervals touching a switch and
    // average complete frames through backend flush, including the overlay.
    if (!m || this.switched || this.skipInterval) {
      return;
    }

    this.samples++;
    this.cpu += stats.frameTimeMs;
    this.interval += stats.rawFrameDeltaMs;
    const i = Number(this.useAtlas);

    if (this.interval < 400 && this.frames !== 5 && this.frames !== 9) {
      return;
    }

    const values = this.rows[i].values;
    this.draws[i] = m.drawCalls;
    values[0].text = String(m.drawCalls);
    const bytes = this.uploadBytes;
    const writes = bytes / (this.useAtlas ? this.atlas.byteLength : this.paletteBytes);
    values[1].text =
      Number.isInteger(writes) && writes >= 0 && writes <= (this.useAtlas ? 1 : population)
        ? `${writes}  ·  ${(bytes / 1024).toFixed(0)} KiB`
        : '—';
    values[2].text = `${(this.cpu / this.samples).toFixed(2)} ms`;
    values[3].text = `${(this.interval / this.samples).toFixed(1)} ms`;
    values[4].text = `${(stats.gpuMemoryBytes / 1048576).toFixed(1)} MiB`;

    if (this.draws[0] && this.draws[1]) {
      this.saving.text = `Same motion   ·   B saves ${this.draws[0] - this.draws[1]} draws`;
    }

    this.samples = 0;
    this.interval = this.cpu = 0;
  }

  private buildPort(): void {
    const cube = this.track(createBox3D());
    const sphere = this.track(createSphere3D(1, 48, 32));
    const paint = (color: number, unlit = false) => this.track(new Material3D({ color, unlit, castShadow: false, specular: 0.07 }));
    const deck = paint(0x1d2b4a),
      edge = paint(0x465373),
      inkRail = paint(0x091530),
      gold = paint(0xff7846, true),
      ice = paint(0x61f5fb, true);

    const prop = (
      material: Material3D,
      x: number,
      y: number,
      z: number,
      w: number,
      h: number,
      d: number,
      parent = this.world,
      shape = cube,
    ) => {
      const part = new Mesh3D(shape, material).setScale(w, h, d).setPosition(x, y, z);
      parent.addChild(part);

      return part;
    };

    prop(deck, 0, -0.16, -24, 19, 0.3, 70);

    for (let i = -5; i <= 5; i++) {
      const x = i * 1.52;
      prop(Math.abs(i) === 5 ? ice : edge, x, 0, -24, 0.035, 0.01, 70);

      for (let j = 0; j < 20; j++) {
        prop(Math.abs(i) === 5 ? gold : edge, x + 0.09, 0, 9 - j * 3.2, 0.09, 0.018, 0.6, this.markings);
      }
    }

    for (const sign of [-1, 1]) {
      prop(inkRail, sign * 8.4, -0.01, -24, 1.53, 0.03, 70);
      prop(inkRail, sign * 9.4, 0.35, -24, 0.46, 0.78, 70);
      prop(ice, sign * 9.14, 0.58, -24, 0.05, 0.08, 70);

      for (let j = 0; j < 14; j++) {
        const z = 8 - j * 4.8;
        prop(edge, sign * 9.5, 0.83, z, 0.32, 1.9, 0.44);
        prop(gold, sign * 9.5, 1.84, z, 0.32, 0.18, 0.44);
        prop(gold, sign * 9.11, 0.58, 8 - j * 3.2, 0.07, 0.11, 1.1, this.markings);

        if ((j === 4 && sign === 1) || (j === 7 && sign === -1)) {
          prop(inkRail, sign * 10, 2, z, 0.57, 5, 1).setRotationEuler(0, 0, sign * 0.25);
          prop(ice, sign * 9.54, 3.54, z + 0.53, 0.15, 1.8, 0.06).setRotationEuler(0, 0, sign * 0.25);
        }
      }
    }

    // Vertex colours give the horizon its glow without another texture upload.
    const skyVertices: number[] = [];
    const skyIndices: number[] = [];

    for (const [y, color] of [
      [-64, 0x241d42],
      [-8, 0xa44669],
      [-1, 0xc65866],
      [2, 0x603775],
      [6, 0x181845],
      [13, 0x080d23],
    ]) {
      const offset = skyVertices.length / 12;
      const tint = new Float32Array(4);
      new Color(color).writeLinear(tint, 0);

      for (const x of [-120, 120]) {
        skyVertices.push(x, y, -102, 0, 0, 1, 0, 0, tint[0], tint[1], tint[2], 1);
      }

      if (offset) {
        skyIndices.push(offset - 2, offset - 1, offset, offset, offset - 1, offset + 1);
      }
    }

    const sky = this.track(new Geometry3D(new Float32Array(skyVertices), new Uint16Array(skyIndices), 'Dawn'));
    this.world.addChild(new Mesh3D(sky, paint(0xffffff, true)));
    prop(paint(0xffba70, true), 9, 1.4, -72, 6.5, 6.5, 6.5, this.world, sphere);
    prop(paint(0xffedb5, true), 9, 1.4, -72, 13, 0.25, 8.5, this.world, sphere).setRotationEuler(0, 0, 0.21);

    for (let i = 0; i < 78; i++) {
      const x = (i - 42) * 1.6;
      const h = 0.4 + ((i * 37) % 17) * 0.405;
      const z = -26 - ((i * 17) % 19);

      if (Math.abs(x) < 12 || (x < 0 && h > 4.6)) {
        continue;
      }

      prop(i % 3 === 0 ? inkRail : deck, x, h / 2 - 11, z, 1.42, h + 14, 2);
      prop(i % 4 === 0 ? gold : ice, x, h - 4.39, z + 1.02, 1.19, 0.12, 0.06);
      prop(i % 4 === 0 ? gold : ice, x - 0.4, h - 5.3, z + 1.02, 0.12, 1.24, 0.06);
    }

    for (let i = 0; i < 120; i++) {
      prop(ice, ((i * 67) % 149) - 74, 1 + ((i * 37) % 27), -90, 0.14, 0.14, 0.14);
    }
  }

  public override update(delta: Seconds): void {
    const dt = Math.min(delta, 0.065);
    this.time += dt;
    this.markings.setPosition(0, 0, -((this.time * 3.2) % 3.2));

    for (const runner of this.runners) {
      runner.step(this.time, dt);
    }
  }

  public override draw(context: RenderingContext): void {
    // Prime the atlas, then sample four frames per path with both palettes resident.
    // Switching thereafter never removes atlas members or restarts the race.
    const atlas = this.frames < 9 ? this.frames === 0 || this.frames >= 5 : this.requestedAtlas;
    this.skipInterval = this.switched;
    this.switched = this.frames === 0 || this.useAtlas !== atlas;

    if (this.switched) {
      this.select(atlas);
    }

    const before = context.stats.textureUploadBytes;
    this.view.render(context);
    const m = this.view.metrics;

    if (m) {
      // In this untextured scene, after warmup the only content images that
      // change are the palettes. WebGL also streams instance data via textures.
      this.uploadBytes =
        context.stats.textureUploadBytes -
        before -
        m.textureUploadedBytes -
        (context.backend.backendType === 'webgl2' ? m.instanceUploadedBytes : 0);
    }

    context.render(this.root);
  }
}

export const app = new Application({
  backend: { type: spatialBackend() },
  scenes: { MoonRush },
  canvas: { width: 1280, height: 720, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
  clearColor: ink,
});
await startExample(app, () => app.start(MoonRush));
