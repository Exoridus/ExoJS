// One playable figure: runtime asset, materials, detail levels, animation states and everything that reacts to the world.
import { type Application, type Scene } from '@codexo/exojs';
import { createSpatialAnimationController, type SpatialAnimationClip } from '@codexo/exojs/animation/3d';
import { Loader } from '@codexo/exojs/assets';
import { GltfAssetType, type GltfInstance, type GltfModel } from '@codexo/exojs/gltf';
import type { Vector3 } from '@codexo/exojs/math';
import { CapsuleShape3D, PhysicsBody3D, type PhysicsWorld3D } from '@codexo/exojs/physics/3d';
import type { Node3D } from '@codexo/exojs/spatial';
import type { PbrEnvironment, PbrMaterial3D } from '@codexo/exojs/spatial/pbr';
import { MeshoptDecoder } from 'meshoptimizer';

import { CAST, type FigureInfo, type Gait, GEAR, type GearInfo, LAYER, type Motion } from './cast.js';
import { type FeetCourse, Footwork, type FootworkOptions, sampleFeet } from './footwork.js';
import { clamp, Cloth, ease, FootPlacement, Gaze, Joints, Pendulum, Q, reach, spreadTwist, V, wrap } from './pose.js';
import { type FigureCapsules, type SurfaceKind, SurfaceShaders } from './shading.js';
import type { Clip, Probe, Quat, Vec3 } from './types.js';

export { CAST, GEAR };
export const LID_TRAVEL = 0.95;

type ModelAsset = FigureInfo['model'];
type Finish = NonNullable<FigureInfo['finishes']>[string];
type SceneLoader = Scene['loader'];

export interface Figure {
  model: GltfModel;
  clips: Clip[];
}

const SLOTS = ['baseColorTexture', 'normalTexture', 'metallicRoughnessTexture', 'occlusionTexture', 'emissiveTexture'] as const;
const textures = (m: PbrMaterial3D) => Object.fromEntries(SLOTS.filter(k => m[k]).map(k => [k, m[k]]));

/** Loads and owns what the figures and places of one scene share: models, transcoding lanes, shaders and foot courses. */
export class Library {
  readonly shaders = new SurfaceShaders();
  readonly courses = new Map<string, Map<string, FeetCourse>>();
  private readonly gltf = new GltfAssetType(MeshoptDecoder);
  private readonly models = new Map<string, Promise<GltfModel>>();
  private readonly plain = new Map<PbrMaterial3D, { textures: object; shader: PbrMaterial3D['shader'] }>();
  private readonly extra: Loader[];
  private readonly idle: Array<Loader | SceneLoader>;
  private readonly waiting: Array<(lane: Loader | SceneLoader) => void> = [];

  constructor(
    private readonly app: Application,
    readonly loader: SceneLoader,
  ) {
    // The engine transcodes textures in one worker per loader, one texture after the other, so files go to a few loaders side by side.
    const lanes = Math.max(1, Math.min(4, (navigator.hardwareConcurrency ?? 2) - 2));
    this.extra = Array.from({ length: lanes - 1 }, () => new Loader());
    this.idle = [loader, ...this.extra];
  }

  /** One file per loader at a time, which also keeps its worker below the limit of 32 queued textures. */
  private async inLane<T>(job: (lane: Loader | SceneLoader) => Promise<T>): Promise<T> {
    const lane = this.idle.pop() ?? (await new Promise<Loader | SceneLoader>(resolve => this.waiting.push(resolve)));

    // Only the application tells its own loader what the GPU can sample; without that a loader unpacks to four bytes a texel.
    if (lane instanceof Loader) {
      lane.variants.profile = this.app.loader.variants.profile;
    }

    try {
      return await job(lane);
    } finally {
      const next = this.waiting.shift();

      if (next) {
        next(lane);
      } else {
        this.idle.push(lane);
      }
    }
  }

  /** Loads a GLB once. kind picks the surface shader per material name. */
  loadModel(asset: ModelAsset, kind: (material: string) => SurfaceKind = () => 'figure'): Promise<GltfModel> {
    let pending = this.models.get(asset.source);

    if (!pending) {
      pending = this.inLane(async lane => (await lane.load({ type: this.gltf, source: asset.source })) as GltfModel).then(model => {
        model.materials.forEach((m, i) => {
          const name = model.materialDefinitions[i].name ?? '';
          m.shader = this.shaders.get(kind(name));

          if (/shade/.test(name)) {
            m.castShadow = false;
            m.receiveShadow = false;
          }

          if (/eyes/.test(name)) {
            m.castShadow = false;
          }
        });

        return model;
      });
      this.models.set(asset.source, pending);
      // A failed load must not stay cached, or it could never be asked for again.
      pending.catch(() => this.models.delete(asset.source));
    }

    return pending;
  }

  async loadFigure(id: string): Promise<Figure> {
    const info = CAST[id];
    const [model, clips] = await Promise.all([
      this.loadModel(info.model, n => (/^eyes/.test(n) ? 'eye' : /shade/.test(n) ? 'prop' : n === 'mantis' ? 'chitin' : 'figure')),
      this.loader.load(info.clips),
    ]);

    return { model, clips: clips as Clip[] };
  }

  /** Changes the surface of a loaded model to an alternative texture set, or back with null. */
  async dress(model: GltfModel, finish: Finish | null): Promise<void> {
    const other = finish ? textures((await this.loadModel(finish.model, () => 'prop')).materials[0]) : null;

    for (const [i, { name }] of model.materialDefinitions.entries()) {
      if (/^eye/.test(name ?? '')) {
        continue;
      }

      const m = model.materials[i];
      let plain = this.plain.get(m);

      if (!plain) {
        this.plain.set(m, (plain = { textures: textures(m), shader: m.shader }));
      }

      Object.assign(m, plain.textures, other, { shader: finish ? this.shaders.get(finish.surface) : plain.shader });
    }
  }

  /** The scene releases what its own loader read; the other lanes and the shaders are released here. */
  destroy(): void {
    for (const lane of this.extra) {
      lane.destroy();
    }

    this.shaders.destroy();
    this.models.clear();
    this.courses.clear();
    this.plain.clear();
  }
}

const quat = ([x, y, z]: Vec3): Quat => {
  const d = Math.PI / 180;

  return Q.mul(Q.axis([0, 0, 1], z * d), Q.mul(Q.axis([0, 1, 0], y * d), Q.axis([1, 0, 0], x * d)));
};

const FINGER = /^(thumb|index|middle|ring|pinky)_/,
  UPPER = /^(spine_0[23]|neck|head|clavicle|upperarm|lowerarm|hand|thumb|index|middle|ring|pinky)/;

export interface FigureWorld {
  heading: number;
  ground: number;
  /** Ground below a point. Without it the figure does not react to the world. */
  probe?: Probe;
  plant?: number;
  look?: Vec3 | null;
  gaze?: number;
  wind?: Vec3;
  turnRate?: number;
  speed?: number;
  action: boolean;
}

interface Blend {
  t: number;
  T: number;
  pose: Map<string, { from: Quat; last?: Quat }>;
  pelvis: Vector3;
}

export class Character {
  readonly id: string;
  readonly model: GltfModel;
  readonly info: FigureInfo;
  readonly clips: Map<string, Clip>;
  readonly root: GltfInstance;
  readonly nodes: Map<string, Node3D>;
  readonly joints: Joints;
  readonly restPelvis: Vec3;
  readonly levels: Node3D[][];
  readonly fine: Node3D[];
  readonly hidden = new Set<string>();
  level = -1;
  readonly faces: string[];
  expression: Record<string, number> = { smile: 0, frown: 0, brow_up: 0, brow_down: 0, squint: 0 };
  mood: Record<string, number> = { ...this.expression };
  blink = 0;
  nextBlink = 1.5;
  rate = 1;
  state: string | null = null;
  frozen = false;
  gait: Gait = 'walk';
  sector: 'f' | 'b' | 'l' | 'r' = 'f';
  twist = 0;
  lean = 0;
  idleTime = 0;
  time = 0;
  readonly feet: FootPlacement;
  readonly gaze: Gaze;
  readonly cloth: Cloth;
  readonly gear = new Map<string, Gear>();
  readonly hold: Record<string, number> = { l: 0, r: 0 };
  private readonly gripped: Record<string, number> = {};
  readonly staffWalk: { phase: number; stride: number; heading: number; wrist: Vec3 } = {
    phase: 0,
    stride: 0,
    heading: 0,
    wrist: [0, 0, 0],
  };
  overlay: { name: string; left: number } | null = null;
  blend: Blend | null = null;
  readonly controller: ReturnType<typeof createSpatialAnimationController<{ rate: number }>>;
  readonly claws: Array<{ n: string; tips: Vec3[]; rest: Quat; back: Quat }>;
  readonly footwork: Footwork;
  tempo = 1;
  surge = 0;
  tune: FigureInfo;
  sunk = 0;
  private readonly defaults: FootworkOptions;
  readonly courses: Map<string, FeetCourse>;
  motion?: string;
  light?: PbrEnvironment;
  lastSpeed?: number;
  dead = false;
  raiseLantern = false;

  constructor(id: string, { model, clips }: Figure, courses: Map<string, Map<string, FeetCourse>>) {
    this.id = id;
    this.model = model;
    this.info = CAST[id];
    this.clips = new Map(clips.map(c => [c.name, c]));
    this.root = model.instantiate({ name: this.info.title, loop: false });

    if (this.root.animator) {
      this.root.removeComponent(this.root.animator);
    }

    this.nodes = new Map(this.root.nodes.map((n): [string, Node3D] => [n.name ?? '', n]));
    this.joints = new Joints(this.root, this.nodes);
    const hip = this.joints.node('pelvis').position;
    this.restPelvis = [hip.x, hip.y, hip.z];
    this.levels = [0, 1, 2].map(l => this.root.nodes.filter(n => n.name?.endsWith(`_lod${l}`)));
    this.fine = ['eyes', 'eye_shade'].flatMap(n => this.nodes.get(n) ?? []);
    this.setLevel(0);
    const morph = model.meshes.find(m => m.targetNames.length);
    this.faces = ['head_lod0', 'head_lod1'].filter(n => this.nodes.has(n) && morph);
    this.feet = new FootPlacement(
      this.joints,
      ['l', 'r'].map(s => [`thigh_${s}`, `calf_${s}`, `foot_${s}`]),
      this.info.sole,
    );
    this.gaze = new Gaze(this.joints, this.info.chain);
    this.cloth = new Cloth(this.joints, this.info.strands);
    this.controller = this.buildController();
    // Taken before any clip is played: back turns a rotation of the joint into the turn away from the rest pose.
    this.claws = Object.entries(this.info.claws ?? {}).map(([n, tips]) => {
      const rest = this.joints.rotation(n);

      return { n, tips, rest, back: Q.inv(rest) };
    });
    this.footwork = new Footwork(
      this.joints,
      ['l', 'r'].map(s => [`thigh_${s}`, `calf_${s}`, `foot_${s}`, `ball_${s}`]),
      this.info.stride,
    );
    this.tune = { ...this.info, suffix: '' };
    this.defaults = {
      fast: this.footwork.fast,
      soft: this.footwork.soft,
      stretch: this.footwork.stretch,
      far: this.footwork.far,
      lift: this.footwork.lift,
      tolerance: this.footwork.tolerance,
      limit: this.footwork.limit,
      sway: this.footwork.sway,
      pace: this.footwork.pace,
      unwind: this.footwork.unwind,
    };
    let course = courses.get(id);

    if (!course) {
      courses.set(id, (course = this.sampleCourses()));
    }

    this.courses = course;
    this.setMotion(this.info.motion);
  }

  /** Course of the feet in every clip that stands or travels. Taken once per kind of figure, before it is placed. */
  sampleCourses(): Map<string, FeetCourse> {
    const out = new Map<string, FeetCourse>(),
      legs = this.footwork.legs;

    for (const [n, { seconds, extras: e }] of this.clips) {
      if (e.contact || n === this.info.idle || n === 'crouch_idle') {
        const a = ((e.heading ?? 0) * Math.PI) / 180,
          v = e.speed ?? 0;
        out.set(
          n,
          sampleFeet(this.joints, legs, seconds, t => this.pose(n, t), [Math.sin(a) * v, Math.cos(a) * v]),
        );
      }
    }

    this.pose(this.info.idle, 0);
    this.state = null;
    this.frozen = false;

    return out;
  }

  /** Chooses one of the movement sets of a figure, see motions in cast.js. */
  setMotion(key: string | undefined): void {
    const m: Motion | undefined = key === undefined ? undefined : this.info.motions?.[key];

    if (!m) {
      return;
    }

    this.motion = key;
    this.tune = { ...this.info, suffix: '', ...m };
    this.state = null;
    this.frozen = false;
    this.sunk = 0;
    Object.assign(this.footwork, this.defaults, this.info.stride, m.stride, { coast: 1 / (this.tune.stop ?? 6) });
    this.footwork.reset();
    this.play(this.info.idle, 0.2);
  }

  /** The clip of the chosen movement set, or the shared one. */
  named(n: string): string {
    return this.clips.has(n + this.tune.suffix) ? n + this.tune.suffix : n;
  }

  buildController() {
    const index = new Map(this.root.nodes.map((n, i) => [i, n.name ?? ''])),
      named = (f: (name: string) => boolean) => (p: string) => f(index.get(+p.split('/')[1]) ?? '');
    const states: Record<string, { clip: SpatialAnimationClip; loop?: boolean; speed?: (p: { rate: number }) => number }> = {},
      upper: typeof states = {},
      clip = (n: string): SpatialAnimationClip => this.model.animations.find(a => a.name === n)!;

    for (const [n, c] of this.clips) {
      if (n === 'grip') {
        continue;
      }

      states[n] = { clip: clip(n), loop: c.extras.loop, speed: p => p.rate };
      upper[`up_${n}`] = { clip: clip(n), loop: c.extras.loop };
    }

    const layers: Record<string, { states: typeof states; mask: (path: string) => boolean; initial: string | null; weight: number }> = {
      upper: { states: upper, mask: named(n => UPPER.test(n)), initial: null, weight: 1 },
    };

    if (this.clips.has('grip')) {
      for (const s of ['l', 'r']) {
        layers[`grip_${s}`] = {
          states: { [`grip_${s}`]: { clip: clip('grip'), loop: true } },
          mask: named(n => FINGER.test(n) && n.endsWith(`_${s}`)),
          initial: `grip_${s}`,
          weight: 0,
        };
      }
    }

    return createSpatialAnimationController({
      target: this.root.animationTarget,
      states,
      initial: this.info.idle,
      fade: 0.2,
      parameters: { rate: 1 },
      layers,
    });
  }

  // --- Presentation ---------------------------------------------------------------------------------------------------
  setLevel(level: number): void {
    if (level === this.level) {
      return;
    }

    this.level = level;
    this.levels.forEach((nodes, i) => {
      for (const n of nodes) {
        n.visible = i === level && !this.hidden.has((n.name ?? '').split('_lod')[0]);
      }
    });

    for (const n of this.fine) {
      n.visible = level < 2;
    }

    for (const g of this.gear?.values() ?? []) {
      g.setLevel(level);
    }
  }

  show(part: string, visible: boolean): void {
    this.hidden[visible ? 'delete' : 'add'](part);
    const l = this.level;
    this.level = -1;
    this.setLevel(l);
  }

  setEnvironment(light: PbrEnvironment): void {
    this.light = light;

    for (const m of this.model.materials) {
      m.environment = light;
    }

    for (const g of this.gear.values()) {
      g.setEnvironment(light);
    }
  }

  setShape(name: string, value: number): void {
    for (const n of this.faces) {
      this.root.setMorphWeight(n, name, value);
    }
  }

  /** Facial shapes from 0 to 1. The blinks also roll the lid shells over the eyeballs. */
  face(values: Record<string, number>): void {
    for (const [k, v] of Object.entries(values)) {
      this.setShape(k, v);

      if (k.startsWith('blink')) {
        this.lid(k.slice(-1), v);
      }
    }
  }

  lid(side: string, v: number): void {
    const n = `lid_${side}`;

    if (this.joints.has(n)) {
      this.joints.setLocal(n, Q.mul(this.joints.restOf(n), Q.axis([1, 0, 0], LID_TRAVEL * v)));
    }
  }

  contact(capsules: FigureCapsules, strength = 0.55): void {
    for (const [a, b, radius, share] of this.info.limbs) {
      const p = this.joints.position(a),
        q = this.joints.position(b);
      capsules.add({ x: p[0], y: p[1], z: p[2] }, { x: q[0], y: q[1], z: q[2] }, radius, strength * share);
    }
  }

  // --- Animation ------------------------------------------------------------------------------------------------------
  has(name: string): boolean {
    return this.clips.has(name);
  }

  clipOf(name: string): Clip {
    const clip = this.clips.get(name);

    if (!clip) {
      throw new Error(`${this.info.title} has no clip named ${name}.`);
    }

    return clip;
  }

  clip(...names: string[]): string {
    return names.find(n => this.clips.has(n)) ?? names[names.length - 1];
  }

  progress(): number {
    return this.controller.info()?.progress ?? 0;
  }

  get fidgets(): string[] {
    return this.info.fidgets ?? ['idle_look'];
  }

  /** Freezes one moment of a clip. */
  pose(name: string, time: number): void {
    if (this.state !== name || !this.frozen) {
      this.controller.play(name, { fade: 0, force: true, restart: true });
    }

    this.state = name;
    this.frozen = true;
    this.controller.seek(time).evaluate();
    this.settleRoot();
  }

  play(name: string, fade = 0.2, options: { restart?: boolean; at?: number } = {}): void {
    if (this.state === name && !options.restart) {
      return;
    }

    const from = this.clips.get(this.state ?? '')?.extras,
      to = this.clipOf(name).extras,
      at = this.progress();
    this.controller.play(name, { fade, force: true, restart: options.restart });

    // Gaits change over at the same step.
    if (from?.contact && to.contact) {
      this.controller.seek(((at - from.contact[0] + to.contact[0] + 2) % 1) * this.clipOf(name).seconds);
    } else if (options.at) {
      this.controller.seek(options.at);
    }

    this.state = name;
    this.frozen = false;
  }

  /** Loops for standing and moving. angle: direction of travel relative to the heading, left positive. aim: the speed asked for, zero lets the feet make for their standing place. */
  locomote(speed: number, angle: number, crouch: boolean, dt: number, aim = speed): void {
    const I = this.info,
      s = I.speeds;

    if (speed < (aim ? 0.12 : (s.walk + s.run) / 2)) {
      this.twist = ease(this.twist, 0, 8, dt);
      this.idleTime += dt;
      this.controller.set('rate', (this.tempo = 1));
      this.gait = 'walk';
      const fidget = this.fidgets;

      if (!crouch && this.idleTime > 9 && this.state === I.idle) {
        this.idleTime = -this.clipOf(fidget[0]).seconds;
        this.play(fidget[Math.floor(Math.random() * fidget.length)], 0.5);

        return;
      }

      if (fidget.includes(this.state ?? '') && !crouch && this.controller.info() && !this.controller.info()!.completed) {
        return;
      }

      this.play(crouch ? this.clip('crouch_idle', I.idle) : I.idle, I.settle);

      return;
    }

    this.idleTime = 0;
    const up = (s.walk + s.run) / 2,
      top = (s.run + s.sprint) / 2,
      k = this.gait === 'walk' ? 1.12 : 0.88,
      k2 = this.gait === 'sprint' ? 0.94 : 1.06;
    // Speeding up goes straight into the gait it leads to.
    const pace = Math.max(speed, aim);
    this.gait = pace < up * k && !(this.gait === 'sprint' && pace > up) ? 'walk' : pace < top * k2 ? 'run' : 'sprint';
    const a = Math.abs(angle),
      keep = 0.18;

    if (
      this.sector === 'f'
        ? a > 1 + keep
        : this.sector === 'b'
          ? a < 2.2 - keep
          : a < 1 - keep || a > 2.2 + keep || Math.sign(angle) !== (this.sector === 'l' ? 1 : -1)
    ) {
      this.sector = a < 1 ? 'f' : a > 2.2 ? 'b' : angle > 0 ? 'l' : 'r';
    }

    const d = this.sector,
      g = this.gait;
    const name = this.named(
      crouch
        ? this.clip(`crouch_${d}`, 'crouch_f', `walk_${d}`)
        : d === 'f'
          ? g === 'walk'
            ? I.walk
            : `${g}_f`
          : this.clip(`${g === 'sprint' ? 'run' : g}_${d}`, `walk_${d}`),
    );
    const c = this.clipOf(name).extras;
    // Out of a stand the rear foot goes first.
    const course = this.courses.get(name),
      way = this.root.rotation,
      front = Q.rot([way.x, way.y, way.z, way.w], [Math.sin(angle), 0, Math.cos(angle)]);
    this.play(
      name,
      crouch ? 0.3 : 0.22,
      this.clips.get(this.state ?? '')?.extras.contact || !course
        ? {}
        : {
            at:
              this.footwork.entry(course, front, [this.root.position.x, 0, this.root.position.z], 2 * Math.atan2(way.y, way.w)) *
              course.seconds,
          },
    );
    this.controller.set('rate', (this.tempo = clamp(speed / c.speed!, 0.55, 2.2)));
    this.twist = ease(this.twist, clamp(wrap(angle - (c.heading! * Math.PI) / 180), -0.8, 0.8), 10, dt);
  }

  /** One-shot on the upper body while the legs keep going. */
  gesture(name: string, fade = 0.12): void {
    if (this.has(name)) {
      this.controller.play(`up_${name}`, { fade, force: true, restart: true });
      this.controller.setLayerWeight('upper', 1, fade);
      this.overlay = { name, left: this.clipOf(name).seconds };
    }
  }

  /** The root track drives the capsule instead of the figure. */
  settleRoot(): void {
    const n = this.joints.node('root'),
      r = this.joints.restOf('root');
    n.position.set(0, 0, 0);
    n.rotation.set(...r);
  }

  /** Keeps the pose of this instant and fades from it into whatever plays next. */
  capture(time: number): void {
    this.blend = {
      t: 0,
      T: time,
      pose: new Map(
        [...this.nodes]
          .filter(([n]) => !/lod|^eye|^socket/.test(n))
          .map(([n]): [string, { from: Quat }] => [n, { from: this.joints.local(n) }]),
      ),
      pelvis: this.joints.node('pelvis').position.clone(),
    };
  }

  /** After the root has been moved or turned: keeps the captured pelvis at this place and rotation in the world. */
  rebase(place: Vec3, rotation: Quat): void {
    const j = this.joints,
      base = j.node('pelvis').parent!,
      m = base.getWorldMatrix().elements,
      at = Q.rot(Q.inv(j.nodeRotation(base)), V.sub(place, [m[12], m[13], m[14]]));
    // The captured pose already contains everything that is laid over the clips, so these start again from nothing.
    this.hold.l = this.hold.r = this.twist = this.lean = this.gaze.weight = this.feet.weight = this.feet.drop = 0;
    this.blend!.pelvis.set(...at);
    this.blend!.pose.set('pelvis', { from: Q.unit(Q.mul(Q.inv(j.nodeRotation(base)), rotation)) });
  }

  /**
   * Advances the figure after its root has been placed.
   * world: { heading, ground, probe(point) -> { y, normal }, plant, look, wind, turnRate, speed }
   */
  update(dt: number, world: FigureWorld): void {
    const j = this.joints;
    this.time += dt;

    if (this.overlay && (this.overlay.left -= dt) < 0.18) {
      this.controller.stop('upper', 0.18);
      this.overlay = null;
    }

    this.controller.update(this.frozen ? 0 : dt);
    this.settleRoot();

    if (this.blend) {
      const b = this.blend,
        u = clamp((b.t += dt) / b.T, 0, 1),
        k = 1 - u * u * (3 - 2 * u),
        p = j.node('pelvis').position;

      // Which way round a joint turns is decided once. Deciding again per picture makes wide turns flip halfway.
      for (const [n, e] of b.pose) {
        let to = j.local(n);
        const near = e.last ?? e.from,
          side = to[0] * near[0] + to[1] * near[1] + to[2] * near[2] + to[3] * near[3];

        if (side < 0) {
          to = to.map(v => -v) as Quat;
        }

        e.last = to;
        j.setLocal(n, Q.unit(to.map((v, i) => v + (e.from[i] - v) * k)));
      }

      p.set(p.x + (b.pelvis.x - p.x) * k, p.y + (b.pelvis.y - p.y) * k, p.z + (b.pelvis.z - p.z) * k);

      if (u >= 1) {
        this.blend = null;
      }
    }

    const front: Vec3 = [Math.sin(world.heading), 0, Math.cos(world.heading)];

    if (world.action) {
      this.twist = ease(this.twist, 0, 8, dt);
    }

    if (!this.frozen) {
      // Hips follow the direction of travel, the chest keeps the heading.
      if (Math.abs(this.twist) > 0.01) {
        j.turn('pelvis', Q.axis([0, 1, 0], this.twist));
        j.turn('spine_01', Q.axis([0, 1, 0], -this.twist * 0.5));
        j.turn('spine_03', Q.axis([0, 1, 0], -this.twist * 0.5));
      }

      const bank = this.tune.bank ?? 1;
      this.lean = ease(this.lean, clamp((world.turnRate ?? 0) * (world.speed ?? 0) * 0.018 * bank, -0.2 * bank, 0.2 * bank), 6, dt);

      if (Math.abs(this.lean) > 0.004) {
        j.turn('pelvis', Q.axis(front, -this.lean));
      }

      // The body leans into setting off and against stopping.
      const s = world.speed ?? 0,
        more = this.tune.surge ?? 1,
        change = world.action || !world.probe || dt === 0 ? 0 : (s - (this.lastSpeed ?? s)) / dt;
      this.lastSpeed = s;
      this.surge = ease(this.surge, clamp(change * 0.02 * more, -0.07 * more, 0.09 * more), 7, dt);
      this.sunk = ease(this.sunk, clamp(-change * (this.tune.sink ?? 0), 0, 0.09), 8, dt);

      if (Math.abs(this.surge) > 0.003) {
        j.turn('spine_01', Q.axis([front[2], 0, -front[0]], this.surge));
      }

      if (this.blend) {
        this.cloth.reset();
      }
    }

    // Idle fidgets move the head themselves.
    this.gaze.update(dt, world.heading, this.fidgets.includes(this.state ?? '') ? null : world.look, world.gaze ?? 0.8);
    const course = world.probe && world.plant && !world.action && !this.frozen && !this.blend && this.courses.get(this.state ?? ''),
      at = this.root.position;

    if (course && this.sunk > 0.002) {
      this.footwork.hips([0, 0, 0], this.sunk);
    }

    if (course) {
      this.footwork.update(
        dt,
        { root: [at.x, 0, at.z], yaw: world.heading + this.twist, ground: world.ground },
        course,
        this.progress(),
        this.tempo,
      );
    } else if (world.probe) {
      this.footwork.leave(this.blend || this.frozen ? null : dt);
    }

    if (world.probe) {
      this.feet.update(dt, world.ground, world.probe, world.plant ?? 0);
    }

    if (world.probe) {
      this.keepClawsUp(world);
    }

    this.holdGear(dt, world, front);
    this.updateFace(dt);
    this.cloth.update(dt, world.wind ?? [0, 0, 0]);

    for (const g of this.gear.values()) {
      g.update(dt, !world.action);
    }

    if (world.probe && !course) {
      this.footwork.watch(dt);
    }
  }

  /** Blending two clips joint by joint, and moving a foot by code, can point a claw into the ground: it then lies down as much flatter as needed. */
  keepClawsUp(world: FigureWorld): void {
    const j = this.joints;

    for (const c of this.claws) {
      const p = j.position(c.n),
        floor = world.probe?.(p)?.y ?? world.ground,
        q = j.rotation(c.n);

      const height = (r: Quat): number => {
        const d = Q.mul(r, c.back);

        return p[1] + Math.min(...c.tips.map(t => Q.rot(d, t)[1])) - floor;
      };

      if (height(q) > -0.002) {
        continue;
      }

      const d = Q.mul(q, c.back),
        flat = Q.mul(Q.unit([0, d[1], 0, d[3]]), c.rest);
      let less = 0,
        more = 1;

      for (let i = 0; i < 6; i++) {
        const half = (less + more) / 2;

        if (height(Q.mix(q, flat, half)) > -0.002) {
          more = half;
        } else {
          less = half;
        }
      }

      j.setRotation(c.n, Q.mix(q, flat, more));
    }
  }

  updateFace(dt: number): void {
    if (!this.faces.length) {
      return;
    }

    this.nextBlink -= dt;

    if (this.nextBlink < 0) {
      this.blink = 1;
      this.nextBlink = Math.random() < 0.15 ? 0.3 : 2 + Math.random() * 4;
    }

    this.blink = Math.max(0, this.blink - dt / 0.24);
    const close = this.blink > 0 ? Math.sin(Math.PI * Math.min(1, (1 - this.blink) * 1.15)) ** 0.7 : 0,
      g = this.gaze,
      j = this.joints;

    for (const [k, v] of Object.entries(this.expression)) {
      const w = ease(this.mood[k], v, 8, dt);

      if (Math.abs(w - this.mood[k]) > 1e-4 || dt === 0) {
        this.mood[k] = w;
        this.setShape(k, w);
      }
    }

    const shut = clamp(Number.isFinite(close) ? close : 0, 0, 1),
      down = clamp(g.eye[1] * 0.55 + 0.02, 0, 0.3);

    for (const s of ['l', 'r']) {
      j.setLocal(`eye_${s}`, Q.mul(j.restOf(`eye_${s}`), Q.mul(Q.axis([0, 1, 0], g.eye[0]), Q.axis([1, 0, 0], g.eye[1]))));
      this.setShape(`blink_${s}`, Math.max(shut, this.dead ? 0.9 : 0));
      this.lid(s, Math.max(shut, down, this.dead ? 0.92 : 0));
    }
  }

  // --- Equipment --------------------------------------------------------------------------------------------------------
  equip(id: string, model: GltfModel): Gear {
    const g = new Gear(id, model, this);
    this.gear.set(id, g);

    if (this.light) {
      g.setEnvironment(this.light);
    }

    g.setLevel(this.level);

    return g;
  }

  holdGear(dt: number, world: FigureWorld, front: Vec3): void {
    const j = this.joints,
      dead = this.dead;
    const grip = (s: string): boolean => [...this.gear.values()].some(g => g.place === 'held' && g.info.hand === s && g.node.visible);

    for (const s of ['l', 'r']) {
      if (this.clips.has('grip')) {
        const w = grip(s) ? 1 : 0;

        if (this.gripped[s] !== w) {
          this.gripped[s] = w;
          this.controller.setLayerWeight(`grip_${s}`, w, 0.15);
        }
      }
    }

    const staff = this.gear.get('staff'),
      lantern = this.gear.get('lantern'),
      calm = !world.action && !dead && !this.frozen;
    const side: Vec3 = [front[2], 0, -front[0]],
      chest = j.has('spine_03') && j.position('spine_03');
    // The staff is a third leg: its tip stands on the ground as long as the left foot, then swings ahead. The hand moves little, so the elbow never locks.
    const useStaff = staff?.place === 'held' && staff.node.visible && calm && (world.plant ?? 0) > 0 && (world.speed ?? 0) < 2.4;
    this.hold.r = ease(this.hold.r, useStaff ? 1 : 0, 9, dt);

    if (this.hold.r > 0.01) {
      const clip = this.clips.get(this.state ?? ''),
        e = clip?.extras,
        w = this.staffWalk,
        p = this.root.position,
        length = 1.14;

      if (e?.contact) {
        w.phase = (this.progress() - e.contact[0] + 1) % 1;
        w.heading = (e.heading! * Math.PI) / 180;
      }

      w.stride = ease(w.stride, e?.contact ? e.speed! * clip!.seconds * clamp((world.speed ?? 0) / 0.8, 0, 1) : 0, 8, dt);
      const u = w.phase,
        v = u * 2 - 1,
        along = u < 0.5 ? 1 - 4 * u : ((-8 * v + 12) * v - 2) * v - 1,
        lift = u < 0.5 ? 0 : 0.018 * Math.sin(Math.PI * v) ** 2 * Math.min(1, w.stride);
      const way = V.add(V.mul(front, Math.cos(w.heading)), V.mul(side, Math.sin(w.heading))),
        base = V.add([p.x, world.ground, p.z], V.add(V.mul(side, -0.36), V.mul(front, 0.2)));
      const tip = V.mul(way, (along / 4 - 0.06) * w.stride),
        sway = V.dot(V.sub(j.position('upperarm_r'), [p.x, 0, p.z]), side) + 0.18,
        hand = V.add(V.mul(way, Math.cos(u * Math.PI * 2) * 0.03 * w.stride), V.mul(side, clamp(sway, -0.06, 0.06))),
        shaft = V.sub(hand, tip);
      shaft[1] = Math.sqrt(length ** 2 - shaft[0] ** 2 - shaft[2] ** 2);
      const at = V.add(base, V.add(hand, [0, shaft[1] + lift, 0])),
        turn = () => this.orientHand('r', V.unit(shaft), V.unit(V.add(V.mul(side, 1), V.mul(front, 0.69))), this.hold.r);
      // The first turn only tells how far the shaft lies from the wrist.
      turn();

      if (useStaff) {
        const m = staff.node.getWorldMatrix().elements;
        w.wrist = V.sub(j.position('hand_r'), [m[12], m[13], m[14]]);
      }

      reach(j, 'upperarm_r', 'lowerarm_r', 'hand_r', V.add(at, w.wrist), this.hold.r, V.add(V.mul(side, 0.2), V.mul(front, -1.4)));
      turn();
      spreadTwist(j, 'r');
    }

    // The clips carry a piece the way clipTurn holds it. Where the arm is not steered, the wrist makes up the difference to the fitted grip.
    if (staff?.info.clipTurn && staff.place === 'held' && staff.node.visible && this.hold.r < 0.99) {
      const socket = j.local('socket_hand_r'),
        off = Q.mul(socket, Q.mul(Q.mul(quat(staff.info.clipTurn), Q.inv(staff.turn)), Q.inv(socket)));
      j.setRotation('hand_r', Q.mul(j.rotation('hand_r'), Q.mix([0, 0, 0, 1], off, 1 - this.hold.r)));
      spreadTwist(j, 'r');
    }

    const raise = lantern?.place === 'held' && lantern.node.visible && calm && this.raiseLantern && (world.speed ?? 0) < 4.4;
    this.hold.l = ease(this.hold.l, raise ? 1 : 0, 6, dt);

    if (this.hold.l > 0.01 && chest) {
      const at = V.add(chest, V.add(V.mul(side, 0.3), V.add(V.mul(front, 0.36), [0, 0.02, 0])));
      reach(j, 'upperarm_l', 'lowerarm_l', 'hand_l', at, this.hold.l, V.add([0, -1, 0], V.mul(side, 0.45)));
      this.orientHand('l', V.unit(V.add(V.mul(side, -0.9), V.mul(front, 0.3))), [0, -1, 0], this.hold.l);
      spreadTwist(j, 'l');
    }
  }

  /** Turns a hand so that its socket holds a shaft along `shaft` with the palm towards `palm`. */
  orientHand(s: string, shaft: Vec3, palm: Vec3, weight: number): void {
    const j = this.joints,
      hand = `hand_${s}`,
      socket = this.joints.local(`socket_hand_${s}`);
    const z = V.unit(V.sub(palm, V.mul(shaft, V.dot(palm, shaft)))),
      x = V.cross(shaft, z);
    // The shaft keeps its direction however the piece is turned in the hand.
    const held = [...this.gear.values()].find(g => g.place === 'held' && g.info.hand === s),
      goal = Q.mul(Q.mul(fromBasis(x, shaft, z), Q.inv(held?.turn ?? [0, 0, 0, 1])), Q.inv(socket));
    j.setRotation(hand, Q.mix(j.rotation(hand), goal, weight));
  }
}

const fromBasis = (x: Vec3, y: Vec3, z: Vec3): Quat => {
  const t = x[0] + y[1] + z[2];
  let q: Quat;

  if (t > 0) {
    const s = Math.sqrt(t + 1) * 2;
    q = [(y[2] - z[1]) / s, (z[0] - x[2]) / s, (x[1] - y[0]) / s, s / 4];
  } else if (x[0] > y[1] && x[0] > z[2]) {
    const s = Math.sqrt(1 + x[0] - y[1] - z[2]) * 2;
    q = [s / 4, (y[0] + x[1]) / s, (z[0] + x[2]) / s, (y[2] - z[1]) / s];
  } else if (y[1] > z[2]) {
    const s = Math.sqrt(1 + y[1] - x[0] - z[2]) * 2;
    q = [(y[0] + x[1]) / s, s / 4, (z[1] + y[2]) / s, (z[0] - x[2]) / s];
  } else {
    const s = Math.sqrt(1 + z[2] - x[0] - y[1]) * 2;
    q = [(z[0] + x[2]) / s, (z[1] + y[2]) / s, s / 4, (x[1] - y[0]) / s];
  }

  return Q.unit(q);
};

/** A piece of equipment on a socket of a figure. */
export class Gear {
  readonly id: string;
  readonly info: GearInfo;
  readonly owner: Character;
  readonly model: GltfModel;
  readonly node: GltfInstance;
  readonly levels: Node3D[][];
  readonly swing: Pendulum | null;
  place: 'held' | 'stowed' | 'loose' = 'stowed';
  turn: Quat = [0, 0, 0, 1];
  loose: { physics: PhysicsWorld3D; body: PhysicsBody3D } | null = null;
  private sink = 0;

  constructor(id: string, model: GltfModel, owner: Character) {
    this.id = id;
    this.info = GEAR[id];
    this.owner = owner;
    this.model = model;
    this.node = model.instantiate({ name: this.info.title });
    this.levels = [0, 1].map(l => this.node.nodes.filter(n => n.name?.endsWith(`_lod${l}`)));
    this.swing = this.info.hangs ? new Pendulum(this.info.hangs) : null;
    this.put('stowed');
    this.setLevel(0);
  }

  put(place: 'held' | 'stowed'): void {
    if (this.loose) {
      this.loose.physics.remove(this.loose.body);
      this.loose = null;

      if (this.swing) {
        this.swing.p = null;
      }
    }

    this.place = place;
    const p = this.info[place];
    this.owner.root.attach(p.socket, this.node);
    this.node.setPosition(...p.at);
    this.turn = quat(p.turn);
    this.node.rotation.set(...this.turn);
  }

  /** Leaves the hand and becomes a loose body until it is put somewhere again. */
  drop(physics: PhysicsWorld3D, parent: Node3D, velocity: Vec3): void {
    const m = this.node.getWorldMatrix().elements,
      q = this.owner.joints.nodeRotation(this.node),
      [radius, halfHeight, centre, mass] = this.info.body,
      at = V.add([m[12], m[13], m[14]], Q.rot(q, [0, centre, 0]));
    parent.addChild(this.node);
    this.place = 'loose';
    this.loose = {
      physics,
      body: physics.add(
        new PhysicsBody3D({
          shape: new CapsuleShape3D(radius, halfHeight),
          mass,
          position: { x: at[0], y: at[1], z: at[2] },
          rotation: { x: q[0], y: q[1], z: q[2], w: q[3] },
          layer: LAYER.ragdoll,
          mask: LAYER.scene | LAYER.crate,
          friction: 0.8,
          angularDamping: 0.6,
          angularVelocity: { x: 0.9, y: 0, z: 0.6 },
        }),
      ),
    };
    this.loose.body.setVelocity({ x: velocity[0], y: velocity[1], z: velocity[2] });
    this.follow();
  }

  follow(): void {
    const { position: p, rotation: r } = this.loose!.body,
      q: Quat = [r.x, r.y, r.z, r.w],
      at = V.add([p.x, p.y, p.z], Q.rot(q, [0, -this.info.body[2], 0]));
    this.node.setPosition(...at);
    this.node.rotation.set(...q);
  }

  setLevel(level: number): void {
    const l = Math.min(level, 1);
    this.levels.forEach((ns, i) => {
      for (const n of ns) {
        n.visible = i === l;
      }
    });
  }

  setEnvironment(light: PbrEnvironment): void {
    for (const m of this.model.materials) {
      m.environment = light;
    }
  }

  position(): Vec3 {
    const m = this.node.getWorldMatrix().elements;

    return [m[12], m[13], m[14]];
  }

  update(dt: number, calm = false): void {
    if (this.loose) {
      return this.follow();
    }

    if (this.info.carry && this.place === 'held') {
      // A relaxed hand lets the heavy end sink, away from the leg.
      this.sink = ease(this.sink, calm ? 1 : 0, 9, dt);
      const o = this.owner,
        body = o.joints.nodeRotation(o.root),
        parent = o.joints.nodeRotation(this.node.parent),
        held = Q.mul(parent, this.turn);
      const turn = Q.between(Q.rot(held, [0, 1, 0]), Q.rot(body, V.unit(this.info.carry)));
      this.node.rotation.set(...Q.unit(Q.mul(Q.inv(parent), Q.mul(Q.mix([0, 0, 0, 1], turn, this.sink), held))));
    }

    if (!this.swing) {
      return;
    }

    const o = this.owner,
      parent = o.joints.nodeRotation(this.node.parent),
      hang = this.swing.update(dt, this.position());
    // The ring turns with the bearer, the weight decides the rest.
    const f = Q.rot(o.joints.nodeRotation(o.root), [0, 0, 1]),
      yaw = Q.axis([0, 1, 0], Math.atan2(f[0], f[2]));
    this.node.rotation.set(...Q.unit(Q.mul(Q.inv(parent), Q.mul(hang, yaw))));
  }
}
