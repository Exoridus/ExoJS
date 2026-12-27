import { Application, Color, FixedResolutionCanvasSizing, Keyboard, type Seconds } from '@codexo/exojs';
import { CharacterController3D, CharacterTraversal3D, PhysicsBody3D, PhysicsWorld3D, type TraversalKind3D } from '@codexo/exojs/physics/3d';
import { createBox3D, createCylinder3D, createSphere3D, LitMaterial3D, Node3D, UnlitMaterial3D, Vector3 } from '@codexo/exojs/spatial';
import {
  createSpatialAnimationController,
  RootMotion3D,
  SpatialAnimationClip,
  SpatialModelAnimationTarget,
  TwoBoneIk3D,
} from '@codexo/exojs/spatial/animation';
import { startExample } from '@examples/runtime';
import { spatialBackend, SpatialShowcaseScene } from '@examples/spatial-showcase';

const dt = 1 / 60;
const v = (x = 0, y = 0, z = 0) => new Vector3(x, y, z);
const clamp = (t: number) => Math.min(1, Math.max(0, t));
const stages: ReadonlyArray<[TraversalKind3D, number, number, number, number]> = [
  ['vault', 6.32, 7.88, 0.84, 0.83],
  ['jump', 9.36, 11.44, 0.84, 0.94],
  ['mantle', 12.46, 13.55, 1.96, 1.05],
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
    this.distance = 6.9;
    this.minimumDistance = 3.6;
    this.maximumDistance = 16;
    this.pitch = 0.2;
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

    const compare = (): void => {
      this.contacts = !this.contacts;
      this.refresh();
    };

    this.view.display.onPointerTap.add(event => {
      if (event.button === 0) {
        if (!this.auto && this.playing && (this.motion.hanging || this.awaitingAction())) {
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
    this.inputs.onStart(Keyboard.T, () => {
      this.diagnostics = !this.diagnostics;
      this.refresh();
    });
    this.inputs.onStart(Keyboard.D, () => {
      this.walking = !this.walking;
    });
    this.inputs.onStart(Keyboard.E, () => this.act());
    this.inputs.onStart(Keyboard.R, () => this.reset());
    this.inputs.onStart(Keyboard.X, () => {
      if (this.motion.active) {
        this.motion.cancel();
        this.fall = dt;
      }
    });
    this.reset();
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

    deck(-4, 1, 0, true);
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

        if (!leg) {
          this.savePose.push(() => animated.copy(upper.rotation));
        }

        this.pose.push(phase => {
          const { x } = this.body.position;
          const t = (phase + (side === 1 ? 0.5 : 0)) % 1;
          const wave = Math.cos(t * Math.PI * 2);
          const action = this.motion.active;
          const grip = action?.grip;
          const progress = this.motion.progress;
          const tuck = action ? Math.sin(progress * Math.PI) : 0;
          const z = upper.position.z;
          let weight: number;

          if (leg) {
            const swing = clamp(2 * t - 1);
            const lift = Math.sin(swing * Math.PI);
            const brace = action?.kind === 'grab' && progress < 0.6;
            upper.setRotationEuler(0, 0, 0.22 + 0.38 * wave + 0.68 * tuck - this.lean);

            if (brace) {
              upper.setRotationEuler(0, 0, 0.21 + side * 0.11);
            }

            lower.setRotationEuler(0, 0, brace ? -0.64 : -0.45 - 0.48 * lift - 0.7 * tuck);
            const stride = t < 0.5 ? 0.32 - t * 1.28 : -0.32 + 0.64 * swing;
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
            lower.setRotationEuler(0, 0, 0.5);
            target.set(grip?.x ?? x, grip ? grip.y + 0.05 : 0, z);
            pole.set(x - 0.42, this.sole + 1.05, z * 2.7);
            weight = grip ? clamp(progress * 6) * clamp((0.69 - progress) * 5) : 0;
          }

          if (this.contacts && weight > 0) {
            ik.solve({ target, pole, weight });
          }

          if (leg) {
            tip.setRotationEuler(
              0,
              0,
              -this.lean - 2 * (Math.atan2(upper.rotation.z, upper.rotation.w) + Math.atan2(lower.rotation.z, lower.rotation.w)),
            );
          }

          dot.visible = this.diagnostics && weight > 0;
          dot.position.copy(target);
        });
      }
    }

    const times = [0, 0.2, 0.4, 0.6, 0.8];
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
        times,
        values: times.flatMap(time => {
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
        states: { walk },
        layers: { shoulders: { states: { swing }, initial: 'swing', mask: ['nodes/1', 'nodes/2'], weight: 0.9 } },
      }),
    );

    this.restart = () => {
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

  private reset(): void {
    this.motion.cancel();
    this.stage = this.dwell = this.fall = this.sole = 0;
    this.walking = true;
    this.restart();
    this.body.teleport(v(0, 0.92));
    this.body.move(v(0, -0.08), dt);
    this.refresh();
  }

  private awaitingAction(): boolean {
    const stage = stages[this.stage];

    return !!stage && this.body.position.x >= stage[1] - 0.001 && !this.motion.active && !this.fall;
  }

  private act(): void {
    if (this.motion.hanging) {
      this.motion.climb();

      return;
    }

    const stage = stages[this.stage];

    if (stage && this.awaitingAction()) {
      this.motion.start(stage[0], v(stage[2], stage[3]), stage[4]);
      this.dwell = 0;
    }
  }

  private tick(): void {
    this.world.step(dt);
    const stage = stages[this.stage];
    const walking = this.walking && !this.fall && !this.motion.active && this.body.position.x < (stage?.[1] ?? 19.5) - 0.001;
    this.advance(walking);

    if (this.fall) {
      this.fall += dt;
      this.body.move(v(0, -9.81 * this.fall * dt), dt);

      if (this.fall > 0.85) {
        this.reset();
      }
    } else if (this.motion.active) {
      const outcome = this.motion.step(dt);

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
    this.refresh();
  }

  private refresh(): void {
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
      .setPosition(offset, 0.893 + 0.029 * Math.cos(4 * Math.PI * this.stride) - 0.02 * t - 0.53 * this.crouch, 0)
      .setRotationEuler(0, 0, this.lean);

    for (const solve of this.pose) {
      solve(this.stride);
    }
  }

  private hint(): string {
    if (!this.playing) {
      return this.contacts ? 'Paused · IK on' : 'Paused · IK off';
    }

    if (!this.auto && this.motion.hanging) {
      return 'Tap or E to climb';
    }

    if (!this.auto && this.awaitingAction()) {
      return `Tap or E to ${stages[this.stage]![0]}`;
    }

    if (!this.contacts) {
      return 'IK off · Tap to restore';
    }

    if (!this.walking && !this.motion.active) {
      return 'D to walk';
    }

    if (!this.auto && !this.motion.active) {
      return this.stage === stages.length ? 'Summit · R to restart' : 'Manual · M for auto';
    }

    return this.elapsed < 2.5 ? 'Tap to compare IK' : '';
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
    const x = this.body.position.x;
    this.camera.setOrbit(this.yaw, this.pitch, this.distance, x + 0.67, this.sole + 1.05, 0);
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
