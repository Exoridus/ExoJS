import { Application, Color, FixedResolutionCanvasSizing, type Seconds } from '@codexo/exojs';
import {
  createSpatialAnimationController,
  LimbAnchor3D,
  MotionWarp3D,
  PoseModifierStack3D,
  type PosePass3D,
  RootMotion3D,
  SpatialAnimationClip,
  SpatialModelAnimationTarget,
  TwoBoneIk3D,
} from '@codexo/exojs/animation';
import { Keyboard } from '@codexo/exojs/input';
import { Vector3 } from '@codexo/exojs/math';
import { CharacterController3D, CharacterTraversal3D, PhysicsBody3D, PhysicsWorld3D, type TraversalKind3D } from '@codexo/exojs/physics/3d';
import { Graphics } from '@codexo/exojs/rendering';
import { createBox3D, createCylinder3D, createSphere3D, LitMaterial3D, Node3D, UnlitMaterial3D } from '@codexo/exojs/rendering/3d';
import { Label } from '@codexo/exojs/ui';
import { startExample } from '@examples/runtime';
import { spatialBackend, SpatialShowcaseScene } from '@examples/spatial-showcase';

const dt = 1 / 60;
const v = (x = 0, y = 0, z = 0) => new Vector3(x, y, z);
const clamp = (t: number) => Math.min(1, Math.max(0, t));
// One authored take in meters. The neutral ledge is 0.97 m high, 1.05 m from the start to the exit.
const times = [0, 0.16, 0.34, 0.54, 0.66, 0.85, 1.04, 1.2];
const climb = new SpatialAnimationClip({
  channels: [
    {
      nodeIndex: 0,
      path: 'translation',
      itemSize: 3,
      times,
      values: [0, 0, 0, 0, 0.01, 0, 0, 0.35, 0, 0.03, 1.05, 0, 0.19, 1.19, 0, 0.76, 1.19, 0, 1.05, 1.05, 0, 1.05, 0.97, 0],
    },
    ...[1, 2].map(nodeIndex => ({
      nodeIndex,
      path: 'rotation' as const,
      itemSize: 4,
      times,
      values: [-0.18, 1.34, 1.19, 0.52, 0.11, -0.51, -0.63, -0.23].flatMap(a => [0, 0, Math.sin(a / 2), Math.cos(a / 2)]),
    })),
  ],
});
const warpWindow = { begin: 0.12, end: 0.81, maxCorrection: 0.35, maxCorrectionSpeed: 0.85, maxSpeed: 5 };
const warp = new MotionWarp3D(climb, 0, warpWindow);
const gripWindow = { begin: 0.03, hold: 0.16, release: 0.37, end: 0.53 };
const stepWindow = { begin: 0.82, hold: 0.99, release: 1.13, end: 1.2 };
const stages: ReadonlyArray<[TraversalKind3D, number, number, number, number]> = [
  ['mantle', -1.86, -0.96, 0, climb.duration],
  ['vault', 6.32, 7.88, 0.84, 0.83],
  ['jump', 9.36, 11.44, 0.84, 0.94],
  ['mantle', 12.46, 13.66, 1.96, climb.duration],
  ['grab', 15.84, 16.98, 4.1, 1.75],
];

class Sunbreak extends SpatialShowcaseScene {
  protected override readonly viewOptions = { samples: 4 as const };
  private readonly world = new PhysicsWorld3D();
  private readonly body = new CharacterController3D(this.world, {
    position: v(0, 0.92),
    radius: 0.23,
    halfHeight: 0.66,
    stepHeight: 0.22,
    snapDistance: 0.12,
  });
  private readonly motion = new CharacterTraversal3D(this.body, {
    distance: 2.5,
    drop: 1,
    jumpHeight: 0.79,
    vaultHeight: 0.96,
    mantleHeight: 2.25,
    hangHeight: 1.81,
    reach: 0.85,
    clearance: 0.065,
  });
  private readonly actor = new Node3D();
  private readonly joint = new Node3D();
  private readonly pelvis = new Node3D();
  private readonly rootMotion = new RootMotion3D(this.joint);
  private stack!: PoseModifierStack3D;
  private readonly anchors: LimbAnchor3D[] = [];
  private readonly binds: Array<() => void> = [];
  private readonly slider = new Node3D().setPosition(-1.3, 0.055, 0);
  private readonly tracks = new Graphics();
  private readonly timingLabels = [new Label('Root'), new Label('Grip'), new Label('Boot')];
  private readonly cursor = new Graphics();
  private readonly gesture = new Label('');
  private readonly launch = v();
  private readonly raw = v();
  private sampleClimb!: (time: number) => void;
  private landing = 0;
  private ready = 0;
  private rejected = false;
  private lean = 0;
  private crouch = 0;
  private readonly savePose: Array<() => void> = [];
  private readonly pose: Array<(phase: number) => void> = [];
  private restart!: () => void;
  private advance!: (walking: boolean) => void;
  private stage = 0;
  private auto = true;
  private walking = true;
  private contacts = true;
  private diagnostics = false;
  private dwell = 0;
  private accumulator = 0;
  private stride = 0;
  private sole = 0;
  private fall = 0;
  private readonly cube = createBox3D();
  private readonly ball = createSphere3D(1, 16, 10);
  private readonly colors = new Map<number, LitMaterial3D>();

  private paint(color: number): LitMaterial3D {
    let material = this.colors.get(color);

    if (!material) {
      material = this.material(new LitMaterial3D({ color, specular: 0.1 }));
      this.colors.set(color, material);
    }

    return material;
  }

  private part(parent: Node3D, color: number, x: number, y: number, z: number, w: number, h: number, d: number, round = false) {
    return this.mesh(round ? this.ball : this.cube, this.paint(color), x, y, z, parent).setScale(w, h, d);
  }

  protected override buildWorld(): void {
    this.track(this.world);
    this.geometry(this.cube);
    this.geometry(this.ball);
    this.spatialRoot.addChild(this.actor);
    this.actor.addChild(this.joint);
    this.joint.addChild(this.pelvis);
    this.distance = 5.2;
    this.minimumDistance = 3.6;
    this.maximumDistance = 16;
    this.pitch = 0.26;
    this.yaw = -0.39;
    this.view.clear = new Color(0x284867);
    this.atmosphere.skyAmbient = [0.65, 0.83, 1];
    this.atmosphere.groundAmbient = [0.36, 0.27, 0.25];
    this.atmosphere.ambientIntensity = 0.8;
    this.atmosphere.sun.direction.set(-0.56, 0.76, 0.32);
    this.atmosphere.sun.color = [1, 0.79, 0.53];
    this.atmosphere.sun.intensity = 1.25;
    this.atmosphere.shadowExtent = 6;
    this.atmosphere.fogStart = 6;
    this.atmosphere.fogEnd = 42;
    this.atmosphere.fogDensity = 0.86;
    this.atmosphere.fogColor = [0.13, 0.33, 0.52];
    this.range();
    this.trail();
    this.courier();
    this.status.setPosition(16, 12);
    this.status.setTextStyle({ fontSize: 16, fontWeight: '700', fillColor: new Color(0xffedc8) });
    this.ui.addChild(this.status);
    const tools = this.buildDiagnostics();

    const inspect = () => {
      this.diagnostics = !this.diagnostics;

      for (const tool of tools) {
        tool.visible = this.diagnostics;
      }

      this.refresh();
    };

    const compare = (): void => {
      this.contacts = !this.contacts;
      this.refresh();
    };

    this.view.display.onPointerTap.add(event => {
      if (event.button === 0) {
        if (event.y < 105) {
          inspect();
        } else if (this.diagnostics && event.y > 580) {
          if (this.motion.active) {
            this.interrupt();
          } else {
            this.select(0, true);
          }
        } else if (this.diagnostics && (event.x < 320 || event.x > 960)) {
          this.select(event.x < 320 ? 0 : 3);
        } else if (!this.auto && this.playing && (this.motion.hanging || this.awaitingAction())) {
          this.act();
        } else {
          compare();
        }
      }
    });
    this.inputs.onStart(Keyboard.I, compare);
    this.inputs.onStart(Keyboard.Space, () => {
      this.playing = !this.playing;
    });
    this.inputs.onStart(Keyboard.C, () => {
      this.camera.projection = this.camera.projection === 'perspective' ? 'orthographic' : 'perspective';
      this.camera.orthoHeight = 2 * this.distance * Math.tan(this.camera.fovY / 2);
    });
    this.inputs.onStart(Keyboard.M, () => {
      this.auto = !this.auto;
      this.dwell = 0;
    });
    this.inputs.onStart(Keyboard.T, inspect);
    this.inputs.onStart(Keyboard.One, () => this.select(0));
    this.inputs.onStart(Keyboard.Two, () => this.select(3));
    this.inputs.onStart(Keyboard.Three, () => this.select(0, true));
    this.inputs.onStart(Keyboard.D, () => {
      this.walking = !this.walking;
    });
    this.inputs.onStart(Keyboard.E, () => this.act());
    this.inputs.onStart(Keyboard.R, () => {
      this.accumulator = 0;
      this.reset();
    });
    this.inputs.onStart(Keyboard.X, () => this.interrupt());
    this.reset();
  }

  private interrupt(): void {
    if (this.motion.active) {
      this.motion.cancel();

      for (const slot of this.anchors) {
        slot.bind(null);
      }

      this.stack.transition(0.18);
      this.restart();
      this.fall = dt;
    }
  }

  private buildDiagnostics() {
    this.tracks.fillColor = new Color(0x102236, 0.88);
    this.tracks.drawRectangle(10, 38, 278, 76);
    const tools = [this.tracks, this.cursor];
    this.ui.addChild(...tools);
    this.cursor.fillColor = Color.white;
    this.cursor.drawRectangle(0, 40, 2, 70);
    const labels = this.timingLabels;

    for (const [i, timing] of [warpWindow, gripWindow, stepWindow].entries()) {
      const y = 49 + i * 23;
      this.tracks.fillColor = new Color(0x405569);
      this.tracks.drawRectangle(74, y, 198, 8);
      this.tracks.fillColor = new Color(i === 0 ? 0xffbe64 : 0x249589);
      this.tracks.drawRectangle(74 + 165 * timing.begin, y, 165 * (timing.end - timing.begin), 8);

      if ('hold' in timing) {
        this.tracks.fillColor = new Color(0x76ffe1);
        this.tracks.drawRectangle(74 + 165 * timing.hold, y, 165 * (timing.release - timing.hold), 8);
      }

      const label = labels[i]!;
      label.setPosition(20, y - 5);
      label.setTextStyle({ fontSize: 14, fillColor: Color.white });
      this.ui.addChild(label);
    }

    this.gesture.setTextStyle({ fontSize: 14, fontWeight: '700', fillColor: Color.white });
    this.ui.addChild(this.gesture);
    const items = [...tools, ...labels, this.gesture];

    for (const item of items) {
      item.visible = false;
    }

    return items;
  }

  private select(index: number, blocked = false): void {
    this.accumulator = 0;
    this.reset(index);
    this.playing = true;
    this.ready = 0;
    this.auto = true;
    this.act(blocked);

    if (this.rejected) {
      this.auto = false;
    }
  }

  private range(): void {
    const root = this.spatialRoot;
    const peak = this.geometry(createCylinder3D(1, 0.08, 1, 7));
    const pine = this.geometry(createCylinder3D(1, 0.02, 1, 8));

    for (let i = 0; i < 38; i++) {
      const h = 7 + 5 * Math.sin(i * 72.4) ** 2;
      this.mesh(peak, this.paint(i % 2 ? 0x487490 : 0x284465), (i % 19) * 4 - 29, h / 2 - 5, -30 + 12 * (i % 2)).setScale(7, h, 7);
    }

    for (let i = 0; i < 65; i++) {
      const x = i * 0.89 - 20;
      const y = -3 + 2 * Math.cos(i * 0.26) + 0.5 * Math.sin(i * 71);
      const z = -9 - 3 * Math.cos(i);
      this.part(root, 0x253650, x, y - 4, z, 2, 8, 2).setRotationEuler(i);
      const size = 1.3 + 2.6 * Math.sin(i * 15) ** 2;

      for (let j = 0; j < 3; j++) {
        this.mesh(pine, this.paint(j === 2 ? 0x377673 : 0x215663), x, y + size * (0.32 + j * 0.18), z).setScale(
          size * (0.22 - j * 0.035),
          size * 0.63,
          size * (0.22 - j * 0.035),
        );
      }
    }

    const moon = this.material(new UnlitMaterial3D({ color: 0xffe6ad, castShadow: false }));
    this.mesh(this.ball, moon, 17, 5, -20).setScale(1.46);
    const cable = this.paint(0x293d49);

    for (const y of [2.6, 2.77]) {
      this.mesh(this.cube, cable, 5, y, -6).setScale(60, 0.023, 0.023).setRotationEuler(0, 0, 0.115);
    }

    for (const x of [-8, 2, 12, 22]) {
      const y = 2.6 + Math.tan(0.115) * (x - 5);
      this.part(root, 0x243b46, x, y - 5.3, -6, 0.22, 11, 0.24);
      this.part(root, 0x243b46, x, y + 0.05, -6, 1, 0.22, 0.52);
      this.part(root, 0xbd4328, x + 2, y - 0.72, -6, 1.32, 1.15, 0.88);
      this.part(root, 0x172d40, x + 2, y - 0.62, -6, 1.35, 0.53, 0.9);
      this.part(root, 0x263645, x + 2, y, -6, 0.1, 0.6, 0.1);
    }
  }

  private trail(): void {
    const root = this.spatialRoot;

    const deck = (left: number, right: number, y: number, rail = false) => {
      const x = (left + right) / 2,
        w = right - left;
      this.world.add(new PhysicsBody3D({ type: 'static', shape: { type: 'box', halfExtents: v(w / 2, 3, 1.18) }, position: v(x, y - 3) }));
      this.part(root, 0x304550, x, y - 3.08, 0, w, 5.83, 2.3);
      this.part(root, 0x708086, x, y - 0.14, 0, w, 0.09, 2.38);
      this.part(root, 0xb3a38e, x, y - 0.05, 0, w - 0.008, 0.1, 2.36);

      for (const side of [-1, 1]) {
        this.part(root, 0xe96726, x, y + 0.003, side * 1.04, w - 0.025, 0.008, 0.075);
        this.part(root, 0x273945, x, y - 0.24, side * 1.17, w, 0.07, 0.07);
      }

      for (let j = left + 0.15; j < right; j += 0.65) {
        this.part(root, 0x596a76, j, y + 0.002, 0, 0.009, 0.005, 1.99);
        this.part(root, 0x647783, j, y - 0.92, 1.15, 0.13, 1.4, 0.09);
      }

      if (rail) {
        this.part(root, 0xa94928, x, y + 0.77, -1.09, w, 0.058, 0.06);

        for (let j = left + 0.1; j < right; j += 1.2) {
          this.part(root, 0x334651, j, y + 0.4, -1.09, 0.05, 0.79, 0.05);
        }
      }
    };

    deck(-6, -1.32, -0.82, true);
    deck(-1.32, 1, 0, true);
    root.addChild(this.slider);
    this.part(this.slider, 0x263645, 0, 0, 0, 0.1, 0.09, 1.24);

    for (const z of [-0.24, 0.24]) {
      this.part(this.slider, 0xffc15b, 0, 0, z, 0.12, 0.11, 0.27);
    }

    deck(1, 1.7, 0.08);
    deck(1.7, 2.45, 0.02);
    deck(2.45, 3.2, 0.12);

    for (let i = 0; i < 4; i++) {
      deck(3.2 + i * 0.46, 3.66 + i * 0.46, 0.3 + i * 0.18);
    }

    deck(5.04, 10, 0.84, true);
    deck(10.85, 13, 0.84);
    deck(13, 16.4, 1.96, true);
    deck(16.4, 23, 4.1, true);
    this.world.add(new PhysicsBody3D({ type: 'static', shape: { type: 'box', halfExtents: v(0.18, 0.4, 1.13) }, position: v(7, 1.24) }));
    this.part(root, 0xf07429, 7, 1.24, 0, 0.36, 0.8, 2.26);
    this.part(root, 0x254557, 7, 1.2, 0, 0.37, 0.45, 2.27);

    for (const [x, y] of [
      [-1.32, 0],
      [6.82, 1.64],
      [10, 0.84],
      [13, 1.96],
      [16.4, 4.1],
      [20, 4.1],
    ] as const) {
      this.part(root, 0xff862e, x, y - 0.065, 0, 0.07, 0.13, 2.39);
      this.part(root, 0x2a4150, x, y + 1.23, -1.13, 0.037, 2.46, 0.037);

      for (let i = 0; i < 7; i++) {
        this.part(
          root,
          i === 2 ? 0xffdda2 : 0xec4a23,
          x - 0.065 - i * 0.125,
          y + 2.2 + 0.07 * Math.sin(i),
          -1.13,
          0.13,
          0.43 - 0.036 * i,
          0.025,
        );
      }
    }
  }

  private courier(): void {
    const suit = 0xf36322,
      ink = 0x17293b,
      ivory = 0xffe6bb;
    const torso = this.pelvis;
    this.part(torso, ink, 0, 0.12, 0, 0.17, 0.22, 0.194, true);
    this.part(torso, suit, 0.034, 0.33, 0, 0.191, 0.28, 0.237, true);
    this.part(torso, ink, -0.194, 0.318, 0, 0.183, 0.411, 0.338);
    this.part(torso, 0x388785, -0.244, 0.31, 0, 0.14, 0.322, 0.35);
    this.part(torso, ivory, -0.274, 0.35, 0, 0.095, 0.038, 0.36);
    this.part(torso, 0xe13922, 0.043, 0.55, 0, 0.193, 0.085, 0.195, true);
    this.part(torso, 0xd93920, -0.26, 0.5, 0, 0.47, 0.057, 0.127).setRotationEuler(0, 0, 0.21);
    this.part(torso, ivory, 0.064, 0.75, 0, 0.24, 0.221, 0.224, true);
    this.part(torso, ink, 0.155, 0.75, 0, 0.202, 0.152, 0.215, true);
    this.mesh(this.ball, this.material(new UnlitMaterial3D({ color: 0x54f8ed })), 0.314, 0.747, 0, torso).setScale(0.053, 0.038, 0.139);
    const arms: Node3D[] = [];
    const joints = [this.pelvis];
    const passes: PosePass3D[] = [];
    const level: Array<() => void> = [];
    const marker = this.material(new UnlitMaterial3D({ color: 0x00ffca }));

    for (const side of [-1, 1]) {
      this.part(torso, ink, 0.014, 0.731, side * 0.213, 0.091, 0.088, 0.036, true);
      this.part(torso, suit, 0.014, 0.731, side * 0.241, 0.056, 0.057, 0.019, true);

      for (const leg of [true, false]) {
        const upper = new Node3D().setPosition(leg ? 0 : 0.048, leg ? 0 : 0.428, side * (leg ? 0.107 : 0.241));
        const length = leg ? 0.443 : 0.352;
        const lower = new Node3D().setPosition(0, -length, 0);
        const tip = new Node3D().setPosition(0, -length, 0);
        torso.addChild(upper);
        upper.addChild(lower);
        lower.addChild(tip);

        if (!leg) {
          arms.push(upper);
        }

        this.part(upper, leg ? ink : suit, 0, -length * 0.43, 0, 0.098, length * 0.69, 0.093, true);
        this.part(upper, leg ? 0x32465a : ivory, 0, -length * 0.64, 0, 0.101, 0.048, 0.095, true);
        this.part(lower, ink, 0, -0.045, 0, 0.082, 0.14, 0.078, true);
        this.part(lower, leg ? 0x475967 : suit, 0, -length * 0.51, 0, 0.083, length * 0.49, 0.081, true);
        this.part(lower, ivory, 0, -length * 0.66, 0, 0.087, 0.042, 0.084, true);
        this.part(tip, ink, leg ? 0.043 : 0, leg ? -0.018 : 0, 0, leg ? 0.154 : 0.074, 0.082, 0.078, true);

        if (leg) {
          this.part(tip, suit, 0.05, -0.083, 0, 0.258, 0.037, 0.14);
        }

        const animated = upper.rotation.clone();
        const target = v(),
          pole = v(),
          ray = v(),
          down = v(0, -1);
        const dot = this.mesh(this.ball, marker, 0, 0, 0).setScale(0.053);
        const ik = new TwoBoneIk3D(upper, lower, tip);
        const slot = (leg ? 'boot' : 'glove') + side;
        const anchor = new LimbAnchor3D(slot, ik, [{ slot, ...(leg ? stepWindow : gripWindow) }]);
        this.anchors.push(anchor);
        joints.push(upper, lower, tip);
        passes.push({ stage: 'contact', modifier: anchor });
        const point = v(),
          bend = v();
        this.binds.push(() => {
          const route = this.motion.active!;
          const { landing, grip } = route;
          const z = upper.position.z;

          if (leg) {
            point.set(landing.x + 0.09 * side, landing.y + 0.102, z);
            bend.set(landing.x + 1, landing.y + 0.46, z);
            anchor.bind({ point, pole: bend, maxBend: 2.85 });
          } else {
            point.set(grip!.x, grip!.y + 0.055, z);
            bend.set(point.x - 0.6, point.y - 0.32, z * 2.7);
            anchor.bind(this.stage === 0 ? { frame: this.slider, point: v(0, 0, z), pole: bend } : { point, pole: bend });
          }
        });

        if (!leg) {
          this.savePose.push(() => animated.copy(upper.rotation));
        }

        this.pose.push(phase => {
          const { x } = this.body.position;
          const t = (phase + (side === 1 ? 0.5 : 0)) % 1;
          const wave = this.ready > 0 ? 0 : Math.cos(t * Math.PI * 2);
          const action = this.motion.active;
          const grip = action?.grip;
          const progress = this.motion.progress;
          const tuck = action ? Math.sin(progress * Math.PI) : 0;
          const z = upper.position.z;
          let weight: number;

          if (leg) {
            const swing = clamp(2 * t - 1);
            const lift = this.ready > 0 ? 0 : Math.sin(swing * Math.PI);
            const brace = action?.kind === 'grab' && progress < 0.6;
            upper.setRotationEuler(0, 0, 0.22 + 0.38 * wave + 0.68 * tuck - this.lean);

            if (brace) {
              upper.setRotationEuler(0, 0, 0.21 + side * 0.11);
            }

            lower.setRotationEuler(0, 0, brace ? -0.64 : -0.45 - 0.48 * lift - 0.7 * tuck);
            const stride = this.ready > 0 ? side * 0.075 : t < 0.5 ? 0.32 - t * 1.28 : -0.32 + 0.64 * swing;
            ray.set(x + stride, this.sole + 0.36, z);
            const ground = this.body.probe(ray, down, 0.83);
            target.set(ray.x, (ground?.point.y ?? this.sole) + 0.102 + lift * 0.19, z);
            pole.set(x + 1, this.sole + 0.45, z);
            weight = action || !ground ? 0 : 1;

            if (this.crouch > 0) {
              const lip = grip?.x ?? x;
              const foot = Math.min(x - 0.12 + side * 0.12, lip - 0.24);
              target.set(foot, this.sole + 0.13 + side * 0.055, z);
              pole.set(x + 1, this.sole + 0.45, z + side * 0.5);
              weight = this.crouch;
            }
          } else {
            upper.rotation.copy(animated);

            if (this.ready > 0) {
              upper.setRotationEuler(0, 0, -0.23);
            }

            lower.setRotationEuler(0, 0, 0.5);
            target.set(grip?.x ?? x, grip ? grip.y + 0.05 : 0, z);
            pole.set(x - 0.42, this.sole + 1.05, z * 2.7);
            weight = grip ? clamp(progress * 6) * clamp((0.69 - progress) * 5) : 0;
          }

          if (action?.kind === 'mantle') {
            if (leg && this.contacts) {
              // Fold the unplanted boot clear of the wall before its authored plant.
              const forward = clamp((progress - 0.44) * 4);
              const tuckHeight = Math.sin(Math.PI * progress);
              target.set(x - 0.16 * (1 - forward) + side * 0.09, this.sole + 0.102 + 0.092 * tuckHeight, z);
              pole.set(x + 1, this.sole + 0.45, z + side * 0.22);
              ik.solve({ target, pole });
            }

            dot.visible = this.diagnostics;
            dot.position.copy(point);

            if (!leg && this.stage === 0) {
              dot.position.z += this.slider.position.z;
            }

            return;
          }

          if (this.contacts && weight > 0) {
            ik.solve({ target, pole, weight });
          }

          dot.visible = this.diagnostics && weight > 0;
          dot.position.copy(target);
        });

        if (leg) {
          level.push(() =>
            tip.setRotationEuler(
              0,
              0,
              -2 * Math.atan2(torso.rotation.z, torso.rotation.w) -
                2 * (Math.atan2(upper.rotation.z, upper.rotation.w) + Math.atan2(lower.rotation.z, lower.rotation.w)),
            ),
          );
        }
      }
    }

    passes.push({
      stage: 'finish',
      modifier: {
        apply: () => {
          for (const align of level) {
            align();
          }
        },
      },
    });
    this.stack = new PoseModifierStack3D(joints, passes);
    const strideTimes = [0, 0.2, 0.4, 0.6, 0.8];
    const walk = new SpatialAnimationClip({
      loop: true,
      channels: [{ nodeIndex: 0, path: 'translation', itemSize: 3, times: [0, 0.8], values: [0, 0, 0, 1.28, 0, 0] }],
    });
    const swing = new SpatialAnimationClip({
      loop: true,
      channels: arms.map((_, i) => ({
        nodeIndex: 1 + i,
        path: 'rotation',
        itemSize: 4,
        times: strideTimes,
        values: strideTimes.flatMap(time => {
          const half = -0.13 + (i === 0 ? 1 : -1) * 0.255 * Math.cos((time * Math.PI * 2) / 0.8);

          return [0, 0, Math.sin(half), Math.cos(half)];
        }),
      })),
    });
    const target = this.track(new SpatialModelAnimationTarget([this.joint, ...arms], new Map(), 'fixed'));
    const animator = this.track(
      createSpatialAnimationController({
        clock: 'fixed',
        target,
        states: { walk, climb },
        layers: { shoulders: { states: { swing }, initial: 'swing', mask: ['nodes/1', 'nodes/2'], weight: 0.9 } },
      }),
    );

    this.sampleClimb = time => {
      if (animator.state() !== 'climb') {
        animator.play('climb', { fade: 0 });
        animator.setLayerWeight('shoulders', 0).update(dt);
      }

      animator.seek(time).evaluate();
      this.raw.copy(this.joint.position);
      this.rootMotion.reset();

      for (const save of this.savePose) {
        save();
      }
    };

    this.restart = () => {
      animator.play('walk', { restart: true, fade: 0 });
      animator.setLayerWeight('shoulders', 0.9).update(dt);
      animator.seek(0).seek(0, 'shoulders').evaluate();
      this.rootMotion.reset();

      for (const save of this.savePose) {
        save();
      }

      this.stride = 0;
    };

    const cycle = v();

    const evaluate = () => {
      const before = animator.info()?.loops ?? 0;
      animator.update(dt);
      cycle.x = 1.28 * ((animator.info()?.loops ?? 0) - before);
    };

    const delta = v();

    this.advance = walking => {
      if (!walking) {
        return;
      }

      const shift = this.rootMotion.sample(evaluate, cycle);

      for (const save of this.savePose) {
        save();
      }

      const limit = stages[this.stage]?.[1] ?? 19.5;
      delta.set(Math.min(limit - this.body.position.x, shift.x), -0.003, 0);
      this.body.move(delta, dt);
      this.stride = animator.info()?.progress ?? 0;
    };
  }

  private reset(index = -1): void {
    this.stack.reset();

    for (const slot of this.anchors) {
      slot.bind(null);
    }

    this.ready = index === -1 ? 0.42 : 0;
    this.landing = 0;
    this.rejected = false;
    this.motion.cancel();
    this.stage = this.dwell = this.fall = this.sole = 0;
    this.walking = true;
    this.restart();
    this.stage = Math.max(0, index);
    this.sole = index === 3 ? 0.84 : -0.82;
    this.body.teleport(v(index === -1 ? -3.42 : stages[index]![1], this.sole + 0.92));
    this.body.move(v(0, -0.08), dt);
    this.refresh();
  }

  private awaitingAction(): boolean {
    const stage = stages[this.stage];

    return !!stage && this.body.position.x >= stage[1] - 0.001 && !this.motion.active && !this.fall;
  }

  private act(blocked = false): void {
    if (this.motion.hanging) {
      this.motion.climb();

      return;
    }

    const stage = stages[this.stage];

    if (stage && this.awaitingAction()) {
      const exit = v(stage[2] + (blocked ? 3 : 0), stage[3]);
      const matched = stage[0] === 'mantle';
      this.rejected = !(matched ? this.motion.startWarped('mantle', exit, warp) : this.motion.start(stage[0], exit, stage[4]));

      if (!this.rejected) {
        this.stack.transition(0.14);

        if (matched) {
          this.launch.set(this.body.position.x, this.sole, 0);

          for (const bind of this.binds) {
            bind();
          }
        }
      }

      this.dwell = 0;
    }
  }

  private tick(): void {
    this.world.step(dt);
    const stage = stages[this.stage];

    if (this.ready > 0 || this.landing > 0) {
      this.ready = Math.max(0, this.ready - dt);
      this.landing = Math.max(0, this.landing - dt);

      if (!this.ready && !this.landing) {
        this.stack.transition(0.16);
      }

      this.refresh(dt);

      return;
    }

    const walking = this.walking && !this.fall && !this.motion.active && this.body.position.x < (stage?.[1] ?? 19.5) - 0.001;
    this.advance(walking);

    if (this.fall) {
      this.fall += dt;
      this.body.move(v(0, -9.81 * this.fall * dt), dt);

      if (this.fall > 0.85) {
        this.reset();
      }
    } else if (this.motion.active) {
      const matched = this.motion.active.kind === 'mantle';
      const outcome = this.motion.step(dt);

      if (outcome !== 'running') {
        this.stack.transition(0.15);

        if (matched) {
          this.restart();
          this.landing = outcome === 'complete' ? 0.19 : 0;
        }
      }

      if (outcome === 'complete') {
        this.stage++;
        this.dwell = 0;
      }

      if (outcome === 'failed') {
        this.fall = dt;
      }

      if (this.motion.hanging && this.auto && (this.dwell += dt) > 1.3) {
        this.act();
      }
    } else if (this.walking && !walking && this.auto && (this.dwell += dt) > (stage ? 0.25 : 1.3)) {
      if (stage) {
        this.act();
      } else {
        this.reset();
      }
    }

    const y = this.body.position.y - this.body.centerHeight;
    this.sole += (y - this.sole) * (this.motion.active ? 1 : 0.38);
    this.refresh(dt);
  }

  private refresh(delta = 0): void {
    const matched = this.motion.active?.kind === 'mantle';
    const time = matched ? this.motion.progress * climb.duration : 0;
    this.slider.position.z = this.stage === 0 ? 0.11 * Math.sin((time * Math.PI * 2) / climb.duration) : 0;
    this.stack.evaluate(this.contacts ? time : 0, delta, () => {
      if (matched) {
        this.sampleClimb(time);
      }

      this.samplePose();

      if (matched && !this.contacts) {
        this.actor.position.copy(this.launch).add(this.raw);
      }
    });
  }

  private layoutTiming(): void {
    const time = this.motion.active?.kind === 'mantle' ? this.motion.progress * climb.duration : 0;
    this.gesture.text = this.motion.active ? '← Low    ↓ Cancel    High →' : '← Low    ↓ Too far    High →';
    this.gesture.setPosition(12, 720 / this.ui.uiScale - 26);
    const scale = Math.min(1, 1280 / (this.ui.uiScale * 780));
    this.tracks.setScale(scale).setPosition(0, 32 * (1 - scale));

    for (const [index, label] of this.timingLabels.entries()) {
      label.setScale(Math.max(0.7, scale)).setPosition(20 * scale, 32 + (12 + 23 * index) * scale);
    }

    this.cursor.setScale(scale).setPosition((74 + time * 165) * scale, 32 * (1 - scale));
  }

  private samplePose(): void {
    this.actor.setPosition(this.body.position.x, this.sole, 0);
    const t = this.motion.active ? Math.sin(this.motion.progress * Math.PI) : 0;
    const p = this.motion.progress;
    const kind = this.motion.active?.kind;
    this.crouch =
      kind === 'vault'
        ? clamp(p * 4) * clamp((0.69 - p) * 4)
        : kind === 'mantle'
          ? clamp(p * 3) * clamp((0.84 - p) * 3)
          : kind === 'grab'
            ? clamp((p - 0.34) * 4) * clamp((0.94 - p) * 4)
            : 0;
    this.lean = -0.86 * this.crouch;
    const offset = kind === 'grab' ? -0.134 * clamp(p * 6) * clamp((0.69 - p) * 5) : 0;
    this.pelvis
      .setPosition(
        offset,
        0.893 -
          (kind === 'mantle' ? 0.085 * clamp((p - 0.72) * 10) * clamp((1 - p) * 9) : 0) -
          0.08 * Math.sin((Math.PI * this.landing) / 0.19) +
          0.029 * Math.cos(4 * Math.PI * this.stride) -
          0.02 * t -
          0.53 * this.crouch,
        0,
      )
      .setRotationEuler(0, 0, this.lean);

    for (const solve of this.pose) {
      solve(this.stride);
    }
  }

  private hint(): string {
    if (this.rejected) {
      return 'Out of reach · Tap to retry';
    }

    if (this.diagnostics) {
      return this.contacts ? 'Matched · Tap to compare' : 'Raw pose · Same collision route';
    }

    if (!this.playing) {
      return this.contacts ? 'Paused · Matched' : 'Paused · Raw';
    }

    if (!this.auto && this.motion.hanging) {
      return 'Tap or E to climb';
    }

    if (!this.auto && this.awaitingAction()) {
      return `Tap or E to ${stages[this.stage]![0]}`;
    }

    if (!this.contacts) {
      return 'Raw · Tap to restore';
    }

    if (!this.walking && !this.motion.active) {
      return 'D to walk';
    }

    if (!this.auto && !this.motion.active) {
      return this.stage === stages.length ? 'Summit · R to restart' : 'Manual · M for auto';
    }

    return this.elapsed < 2.5 ? 'Tap to compare · T for targets' : '';
  }

  protected override stepWorld(delta: number): void {
    this.accumulator += delta;

    while (this.accumulator >= dt) {
      this.tick();
      this.accumulator -= dt;
    }
  }

  public override update(delta: Seconds): void {
    super.update(delta);

    if (this.diagnostics) {
      this.layoutTiming();
    }

    const x = this.body.position.x;
    this.camera.setOrbit(this.yaw, this.pitch, this.distance, x + 0.57, this.sole + 1.02, 0);
    this.atmosphere.shadowTarget.set(x, this.sole, 0);
    this.status.text = this.hint();
    this.status.visible = this.status.text.length > 0;
  }
}

export const createApplication = () =>
  new Application({
    backend: { type: spatialBackend() },
    scenes: { Sunbreak },
    canvas: { width: 1280, height: 720, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
    clearColor: Color.black,
  });
export const app = createApplication();
await startExample(app, () => app.start(Sunbreak));
