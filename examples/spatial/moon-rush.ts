import {
  Application,
  Button,
  Color,
  FixedResolutionCanvasSizing,
  Keyboard,
  Label,
  type RenderingContext,
  Scene,
  type Seconds,
  TextureFormat,
} from '@codexo/exojs';
import {
  Camera3D,
  createBox3D,
  createSphere3D,
  Geometry3D,
  Material3D,
  Mesh3D,
  Node3D,
  SpatialEnvironment,
  SpatialView,
} from '@codexo/exojs/spatial';
import { DeformedMesh3D, PoseAtlas3D, SkeletonDefinition3D, SkeletonPose3D, SkinWeights3D } from '@codexo/exojs/spatial/animation';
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
  const dome = createSphere3D(0.5, 12, 8);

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
    suit: ReturnType<typeof buildSuit>,
    readonly index: number,
  ) {
    this.lane = index % 8;
    this.offset = Math.floor(index / 8) * 5.5 + ((this.lane * 3.7) % 5.5);
    this.phase = index * 2.39;
    this.pace = 0.88 + ((index * 13) % 9) * 0.03;
    const b = this.bones;
    b[0].addChild(b[1].setPosition(0, 0.62, 0));

    for (const hip of [2, 6]) {
      const sign = hip === 2 ? 1 : -1;
      b[0].addChild(b[hip].setPosition(0.15 * sign, 0, 0), b[hip + 2].setPosition(0.351 * sign, 0.45, 0));
      b[hip].addChild(b[hip + 1].setPosition(0, -0.33, 0));
      b[hip + 2].addChild(b[hip + 3].setPosition(0, -0.29, 0));
    }

    const pose = scene.track(new SkeletonPose3D(suit.definition, b));
    this.mesh = new DeformedMesh3D(suit.geometry, suit.material, { skin: { pose, weights: suit.skin } });
    world.addChild(b[0], this.mesh);
  }

  // The simulation owns position and playback. The atlas only sees finished poses.
  step(time: number, dt: number, rows: number): void {
    const side = this.lane === 0 || this.lane === 7;
    const speed = side ? 0 : 1.55 + ((this.lane * 7) % 5) * 0.59;
    const t = time * this.pace + this.index * 0.83;
    const travel = speed * time + 0.78 * Math.sin(t);
    const span = rows * 5.5;
    const z = 11 - ((((this.offset - 6 - travel) % span) + span) % span);
    const run = side ? 0 : Math.min(1, Math.max(0, (speed + 0.78 * this.pace * Math.cos(t) - 1.6) / 2.2));
    this.phase += dt * (side ? 2 : 5.8 + run * 4.3) * this.pace;
    const b = this.bones;
    const stride = Math.sin(this.phase);
    const bounce = side ? 0.018 * Math.cos(t * 2) : 0.02 + run * 0.08 - (0.025 + run * 0.057) * Math.cos(this.phase * 2);
    b[0]
      .setPosition((this.lane - 3.5) * 1.62, 0.72 + bounce, side ? 3.5 - this.offset : z)
      .setRotationEuler(side ? (this.lane === 0 ? 1 : -1) : 0.12 * stride, run * 0.22);
    b[1].setRotationEuler(0.29 * Math.sin(t), -0.18 * run, 0.07 * Math.cos(t));

    for (let hip = 2; hip <= 6; hip += 4) {
      const sign = hip === 2 ? 1 : -1;
      const step = sign * stride;
      b[hip].setRotationEuler(0, side ? 0 : step * (0.39 + 0.47 * run) - 0.25 * run - 0.1);
      b[hip + 1].setRotationEuler(0, side ? 0 : 0.14 + Math.max(0, sign * Math.cos(this.phase)) * (0.43 + 0.87 * run));
      b[hip + 2].setRotationEuler(0, -step * (side ? 0.08 : 0.42 + run * 0.51) + 0.23, sign * 0.18);
      b[hip + 3].setRotationEuler(0, -0.42 - run * 0.88);
    }
  }
}

class MoonRush extends Scene {
  private readonly world = this.track(new Node3D());
  private readonly camera = this.track(new Camera3D({ fovY: 0.73, far: 180 }));
  private readonly atlas = this.track(new PoseAtlas3D(32));
  private readonly runners: Runner[] = [];
  private readonly stats = new Label('', { fontSize: 16, fontWeight: '700', fillColor: new Color(0x87f6ee) });
  private view!: SpatialView;
  private useAtlas = true;
  private count = 32;
  private time = 0;
  private speed = 1;
  private playbackPaused = false;
  private diagnostics = false;
  private overhead = false;

  public override init(): void {
    const sky = new SpatialEnvironment();
    sky.sun.direction.set(-0.74, 0.67, 0.31);
    sky.sun.color = [1, 0.76, 0.58];
    sky.sun.intensity = 1.65;
    sky.ambientIntensity = 0.82;
    sky.shadowEnabled = true;
    sky.shadowExtent = 15;
    sky.fogColor = [0.35, 0.18, 0.32];
    sky.fogStart = 10;
    sky.fogEnd = 65;
    sky.fogDensity = 0.8;
    this.view = this.track(
      new SpatialView(this.world, this.camera, {
        environment: sky,
        width: 1280,
        height: 720,
        format: TextureFormat.Rgba8Srgb,
        present: false,
        clear: new Color(0x241d42),
      }),
    );
    this.root.addChild(this.view.display);
    this.buildPort();
    const suit = buildSuit(this);

    for (let i = 0; i < 64; i++) {
      this.runners.push(new Runner(this, this.world, suit, i));
    }

    this.bindGroup();
    const title = new Label('MOON RUSH', { fontSize: 40, fontWeight: '900', fillColor: new Color(0xfff0d7) });
    title.setPosition(38, 30);
    this.stats.setPosition(40, 84);
    this.ui.addChild(title, this.stats);

    const control = (x: number, label: string, action: () => string) => {
      const button = new Button({
        label,
        width: 152,
        height: 44,
        fontSize: 17,
        cornerRadius: 22,
        color: new Color(0x181931, 0.93),
        hoverColor: new Color(0x484370),
        textColor: new Color(0xfff4da),
      });
      button.setPosition(x, 643);

      const toggle = () => {
        button.label = action();
      };

      button.onClick.add(toggle);
      this.ui.addChild(button);

      return toggle;
    };

    this.inputs.onTrigger(
      Keyboard.A,
      control(38, 'Atlas on', () => {
        this.useAtlas = !this.useAtlas;
        this.bindGroup();

        return this.useAtlas ? 'Atlas on' : 'Individual';
      }),
    );
    this.inputs.onTrigger(
      Keyboard.C,
      control(202, '32 runners', () => {
        this.count = this.count === 64 ? 16 : this.count * 2;
        this.bindGroup();

        return `${this.count} runners`;
      }),
    );
    this.inputs.onTrigger(
      Keyboard.V,
      control(366, 'Track view', () => {
        this.overhead = !this.overhead;

        return this.overhead ? 'Aerial view' : 'Track view';
      }),
    );
    this.inputs.onTrigger(
      Keyboard.Space,
      control(1090, 'Pause', () => {
        this.playbackPaused = !this.playbackPaused;

        return this.playbackPaused ? 'Resume' : 'Pause';
      }),
    );
    control(530, 'Show stats', () => {
      this.diagnostics = !this.diagnostics;

      return this.diagnostics ? 'Hide stats' : 'Show stats';
    });
    control(926, 'Real time', () => {
      this.speed = this.speed === 0.25 ? 1 : 0.25;

      return this.speed === 1 ? 'Real time' : 'Slow motion';
    });
  }

  private bindGroup(): void {
    for (const runner of this.runners) {
      const active = runner.index < this.count;
      runner.mesh.visible = active;

      if (active && this.useAtlas) {
        this.atlas.tryAdd(runner.mesh);
      } else {
        this.atlas.remove(runner.mesh);
      }
    }
  }

  private buildPort(): void {
    const cube = this.track(createBox3D());
    const sphere = this.track(createSphere3D(1, 40, 26));
    const paint = (color: number, unlit = false) => this.track(new Material3D({ color, unlit, castShadow: false, specular: 0.07 }));
    const deck = paint(0x243451),
      edge = paint(0x475777),
      ink = paint(0x12182e),
      gold = paint(0xff9743, true),
      ice = paint(0x61f5fb, true);

    const prop = (material: Material3D, x: number, y: number, z: number, w: number, h: number, d: number, shape = cube) => {
      const part = new Mesh3D(shape, material).setScale(w, h, d).setPosition(x, y, z);
      this.world.addChild(part);

      return part;
    };

    prop(deck, 0, -0.16, -15, 14, 0.3, 62);

    for (let lane = -4; lane <= 4; lane++) {
      prop(edge, lane * 1.62, 0, -15, 0.055, 0.01, 62);

      for (let j = 0; j < 20; j++) {
        prop(lane % 3 === 0 ? gold : edge, lane * 1.62, 0.012, 10 - j * 2.6, 0.085, 0.01, 0.64);
      }
    }

    for (const sign of [-1, 1]) {
      prop(ink, sign * 7, 0.16, -15, 0.52, 0.55, 62);
      prop(ice, sign * 6.71, 0.38, -15, 0.04, 0.066, 62);

      for (let j = 0; j < 12; j++) {
        const z = 8 - j * 4.2;
        prop(edge, sign * 7, 0.91, z, 0.31, 1.8, 0.36);
        prop(gold, sign * 7, 1.89, z, 0.27, 0.16, 0.32);

        if (j % 3 === 0 && j > 3) {
          prop(ink, sign * 8, 2, z, 0.58, 8, 0.74).setRotationEuler(0, 0, 0.26 * sign);
          prop(ice, sign * 7.33, 4.6, z + 0.39, 0.09, 2.4, 0.05).setRotationEuler(0, 0, 0.26 * sign);
        }
      }
    }

    prop(ink, 0, -8, -24, 160, 1, 125);
    prop(paint(0xff9a62, true), 5, 4, -58, 9, 9, 9, sphere);

    for (let i = 0; i < 55; i++) {
      const h = 3 + ((i * 37) % 17) * 0.36;
      const x = (i - 27) * 1.85;
      const z = (Math.abs(x) < 8 ? -50 : -28) - ((i * 17) % 19);
      prop(i % 3 === 0 ? ink : deck, x, h / 2 - 10, z, 1.72, h + 16, 2);
      prop(i % 4 === 0 ? gold : ice, x, h - 2.25, z + 1.02, 1.48, 0.12, 0.05);
    }

    for (let i = 0; i < 115; i++) {
      prop(ice, ((i * 67) % 149) - 74, 2 + ((i * 37) % 35), -85, 0.095, 0.095, 0.095);
    }
  }

  public override update(delta: Seconds): void {
    const dt = this.playbackPaused ? 0 : Math.min(delta, 0.065) * this.speed;
    this.time += dt;

    for (let i = 0; i < this.count; i++) {
      this.runners[i].step(this.time, dt, this.count / 8);
    }

    if (this.overhead) {
      this.camera.setOrbit(0.22, 0.92, 21, 0, 0, -4);
    } else {
      this.camera.setOrbit(0.22 + 0.085 * Math.sin(this.time * 0.3), 0.245, 8.8, 0, 1.12, 0);
    }

    const metrics = this.view.metrics;

    if (metrics) {
      this.stats.text = !this.diagnostics
        ? 'ORBITAL RELAY    /    SECTOR  07'
        : `${this.count} independent poses    /    ${metrics.opaqueDrawCalls} scene draws    /    ${(this.atlas.byteLength / 1024).toFixed(
            0,
          )} KiB atlas`;
    }
  }

  public override draw(context: RenderingContext): void {
    this.view.render(context);
    context.render(this.root);
  }
}

export const app = new Application({
  backend: { type: spatialBackend() },
  scenes: { MoonRush },
  canvas: { width: 1280, height: 720, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
  clearColor: Color.black,
});
await startExample(app, () => app.start(MoonRush));
