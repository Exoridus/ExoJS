// Meridian character showcase: scene, party, equipment, effects and the inspection bench.
import { type Application, Color, type RenderingContext, Scene, TextureFormat } from '@codexo/exojs';
import { Camera3D, Node3D, PointLight3D, SpatialEnvironment, SpatialView } from '@codexo/exojs/spatial';

import { CAST, GEAR, type GearInfo } from './meridian/cast.js';
import { Character, Library } from './meridian/character.js';
import { Input } from './meridian/input.js';
import { Look } from './meridian/look.js';
import { type Intent, Player } from './meridian/player.js';
import { clamp, ease, V, wrap } from './meridian/pose.js';
import { FigureCapsules } from './meridian/shading.js';
import { createStage, type Stage, type StageName } from './meridian/stage.js';
import type { Vec3 } from './meridian/types.js';
import { Panel } from './meridian/ui.js';
import { burn, Particles, Skeleton, Trail } from './meridian/vfx.js';
import { View } from './meridian/view.js';
import { World } from './meridian/world.js';

declare global {
  interface Window {
    /** The running showcase and its load state, for inspection from the console and automated checks. */
    show?: Showcase;
    ready?: boolean;
    settled?: boolean;
    failed?: string;
    loadMs?: number;
  }
}

const query = new URLSearchParams(location.search),
  number = (k: string, d: number): number => +(query.get(k) ?? d);
// A fixed size and quiet page for captures; a window that follows its page otherwise.
const fixed = query.has('w'),
  bare = query.has('bare') || fixed,
  scale = number('scale', 1);
/** Canvas size in pixels for the current window. */
export const viewSize = (): [number, number] =>
  fixed
    ? [number('w', 1920), number('h', 1080)]
    : [
        Math.max(320, Math.round(innerWidth * Math.min(devicePixelRatio, 1.5))),
        Math.max(240, Math.round(innerHeight * Math.min(devicePixelRatio, 1.5))),
      ];
const NONE: Intent = { move: [0, 0], gait: 'run', crouch: false, strafe: false, view: 0 },
  PLACES: Array<[number, number]> = [
    [0, 0],
    [-1.9, -2.1],
    [2, -2.4],
  ];
const SWITCH: Record<string, string> = { Digit1: 'explorer', Digit2: 'wanderer', Digit3: 'mantis' };

export class Showcase extends Scene {
  private world!: Node3D;
  private effects!: Node3D;
  camera!: Camera3D;
  private env!: SpatialEnvironment;
  private capsules!: FigureCapsules;
  private look!: Look;
  view?: SpatialView;
  pixels: [number, number] = [0, 0];
  readonly figures = new Map<string, Character>();
  readonly players = new Map<string, Player>();
  current: string | null = null;
  rig!: View;
  private particles!: Particles;
  skeleton!: Skeleton;
  private trails!: Trail[];
  private time = 0;
  speed = 1;
  inspect = false;
  clip: string | null = null;
  surface = 0;
  shading: [number, number, number] = [1, 1, 1];
  level: number | null = null;
  private walking = false;
  private crouching = false;
  private frames: number[] = [];
  readonly finishes: Record<string, string | null> = {};
  eyeContact = false;
  private hint: string | null = 'Click: look around with the mouse, Esc releases it. Wheel: zoom. Tab: inspect';
  input!: Input;
  panel!: Panel;
  private library!: Library;
  stage: Stage | null = null;
  stageName: StageName = 'court';
  private collision: World | null = null;
  private lamp: PointLight3D | null = null;
  changing = false;
  /** Set while nothing may be drawn or operated yet. */
  booting = false;
  halted = false;
  seek: number | null = null;
  private travel = 0;
  private sawFigure = false;
  private last?: number;
  private tick = 0;
  private readonly listening = new AbortController();
  private resizing?: ReturnType<typeof setTimeout>;
  private gone = false;

  override init(): void {
    window.show = this;
    this.world = new Node3D('world');
    this.effects = new Node3D('effects');
    this.world.addChild(this.effects);
    this.camera = new Camera3D({ position: { x: 0, y: 1.4, z: 4 }, target: { x: 0, y: 1, z: 0 }, fovY: 0.5, near: 0.05, far: 400 });
    this.env = new SpatialEnvironment();
    this.capsules = new FigureCapsules();
    this.capsules.end();
    this.library = new Library(this.app, this.loader);
    this.look = new Look();
    this.fit();
    this.rig = new View(this.camera);
    this.particles = new Particles(this.effects);
    this.skeleton = new Skeleton(this.effects);
    this.trails = [new Trail(this.effects), new Trail(this.effects)];
    this.input = new Input(
      this.app.canvas as HTMLCanvasElement,
      {
        press: c => this.press(c),
        drag: (x, y) => {
          this.hint = null;
          this.rig.drag(x, y);
        },
        pan: y => this.rig.pan(y),
        zoom: d => this.rig.zoom(d),
        orbit: () => this.rig.mode !== 'follow',
      },
      this.app.input,
    );
    this.panel = new Panel(this);

    if (bare) {
      document.body.classList.add('bare');
    }

    if (!fixed) {
      addEventListener(
        'resize',
        () => {
          clearTimeout(this.resizing);
          this.resizing = setTimeout(() => {
            this.app.resize(...viewSize());
            this.fit();
          }, 120);
        },
        { signal: this.listening.signal },
      );
    }
  }

  override destroy(): void {
    this.gone = true;
    this.listening.abort();
    clearTimeout(this.resizing);
    this.input.destroy();
    this.panel.destroy();
    this.releaseStage();
    this.particles.destroy();
    this.skeleton.destroy();

    for (const trail of this.trails) {
      trail.destroy();
    }

    this.view?.destroy();
    this.look.destroy();
    this.capsules.destroy();
    this.world.destroy();
    this.figures.clear();
    this.library.destroy();

    if (window.show === this) {
      window.show = undefined;
    }

    super.destroy();
  }

  private fit(): void {
    const [w, h] = viewSize();
    this.view?.destroy();
    this.view = new SpatialView(this.world, this.camera, {
      width: w * scale,
      height: h * scale,
      format: TextureFormat.Rgba16F,
      samples: number('msaa', 4) as 1 | 4,
      environment: this.env,
      clear: new Color(0x000000),
      present: false,
      shadowMapSize: 2048,
    });
    this.view.display.filters = [this.look.filter];
    this.pixels = [w * scale, h * scale];
  }

  // --- Stage and cast ---------------------------------------------------------------------------------------------------
  private releaseStage(): void {
    const old = this.stage;

    if (!old) {
      return;
    }

    this.stage = null;

    for (const p of this.players.values()) {
      p.discard();
    }

    this.players.clear();
    this.collision?.dispose();
    this.collision = null;
    this.world.removeChild(old.root);
    old.dispose();
  }

  async setStage(name: StageName): Promise<void> {
    if (this.changing) {
      return;
    }

    this.changing = true;
    this.panel.loading(`Loading ${{ court: 'courtyard', dusk: 'courtyard at dusk', studio: 'studio', inspect: 'neutral light' }[name]}`);

    try {
      this.releaseStage();
      const next = await createStage(name, {
        library: this.library,
        environment: this.env,
        capsules: this.capsules,
        quality: query.get('quality'),
      });

      if (this.gone) {
        return next.dispose();
      }

      this.stage = next;
      this.stageName = name;
      this.world.addChild(next.root);
      Object.assign(this.look, { glow: 0.25, ...next.look });
      this.collision = new World(next, next.root);
      this.particles.clear();
      this.lamp = new PointLight3D({ color: [1, 0.62, 0.3], intensity: 0, radius: 6 });
      this.env.pointLights.push(this.lamp);

      for (const f of this.figures.values()) {
        f.setEnvironment(next.light);
      }

      this.players.clear();

      for (const id of this.figures.keys()) {
        this.enter(id);
      }

      this.rig.mode = next.colliders.length ? (this.inspect ? 'orbit' : 'follow') : 'orbit';
      this.rig.yaw = next.heading + Math.PI;
      this.rig.aim = V.add(next.spawn, [0, 1.4, 0]);

      if (this.player) {
        this.rig.frame(this.player, 'whole', 'quarter');
      }

      this.applyShading();
    } finally {
      this.changing = false;

      if (!this.gone) {
        this.panel.loading(null);
        this.panel.refresh();
      }
    }
  }

  /** Reports a load the user asked for and that failed. Nothing is cached for it, so asking again retries. */
  attempt(load: Promise<void>): void {
    load.catch((error: unknown) => {
      if (!this.gone) {
        console.error(error);
        this.panel.failed('Loading failed. Choose it again to retry.');
      }
    });
  }

  /** Asks for every file of a figure at once, so that the loaders work side by side. add() then finds them there. */
  preload(id: string): void {
    const asked = [
      this.library.loadFigure(id),
      ...CAST[id].gear.filter(g => GEAR[g]).map(g => this.library.loadModel(GEAR[g].model, () => 'prop')),
    ];

    for (const p of asked) {
      p.catch(() => undefined);
    }
  }

  async add(id: string): Promise<Character> {
    const known = this.figures.get(id);

    if (known) {
      return known;
    }

    const f = new Character(id, await this.library.loadFigure(id), this.library.courses);

    for (const g of f.info.gear) {
      const gear: GearInfo | undefined = GEAR[g];

      if (gear) {
        f.equip(g, await this.library.loadModel(gear.model, () => 'prop'));
      }
    }

    f.gear.get('staff')?.put('held');

    if (this.finishes[id]) {
      await this.dress(f);
    }

    if (this.stage) {
      f.setEnvironment(this.stage.light);
    }

    this.figures.set(id, f);
    this.world.addChild(f.root);
    this.current ??= id;

    if (this.stage) {
      this.enter(id);
    }

    return f;
  }

  /** Applies the chosen finish to a loaded figure. */
  private async dress(f: Character): Promise<void> {
    const finish = this.finishes[f.id],
      other = finish ? (f.info.finishes?.[finish] ?? null) : null;

    if (other) {
      await this.library.loadModel(other.model, () => 'prop');

      // Another finish was chosen while this one was still loading.
      if (this.finishes[f.id] !== finish) {
        return;
      }
    }

    await this.library.dress(f.model, other);

    if (this.stage) {
      f.setEnvironment(this.stage.light);
    }
  }

  setMotion(id: string, key: string | null): void {
    const f = this.figures.get(id);

    if (!f) {
      return;
    }

    if (this.current === id && this.clip) {
      this.preview(null);
    }

    f.setMotion(key ?? undefined);
    this.panel.refresh();
  }

  async setFinish(id: string, finish: string | null): Promise<void> {
    const previous = this.finishes[id] ?? null;
    this.finishes[id] = finish;
    const f = this.figures.get(id);

    if (f) {
      try {
        await this.dress(f);
      } catch (error) {
        // Another finish was chosen meanwhile, so this failure concerns nobody.
        if (this.finishes[id] !== finish) {
          return;
        }

        this.finishes[id] = previous;
        this.panel.refresh();

        throw error;
      }
    }

    // A stage change that started meanwhile keeps its own notice.
    if (!this.changing) {
      this.panel.loading(null);
    }

    this.panel.refresh();
  }

  private enter(id: string): void {
    const s = this.stage!,
      first = id === this.current,
      order = [...this.figures.keys()].filter(k => k !== this.current).indexOf(id) + 1,
      [x, z] = first ? PLACES[0] : PLACES[order],
      open = s.colliders.length > 0;
    const at: Vec3 = [s.spawn[0] + x, s.spawn[1], s.spawn[2] + z],
      f = this.figures.get(id)!;
    this.players.set(id, new Player(f, this.collision!, at, first ? s.heading : Math.atan2(-x, -z)));
    f.root.visible = first || open;
  }

  get figure(): Character | undefined {
    return this.current === null ? undefined : this.figures.get(this.current);
  }

  get player(): Player | undefined {
    return this.current === null ? undefined : this.players.get(this.current);
  }

  async select(id: string): Promise<void> {
    if (id === this.current || this.changing || !this.stage) {
      return;
    }

    if (!this.figures.has(id)) {
      this.changing = true;
      this.panel.loading(`Loading ${CAST[id].title}`);

      try {
        await this.add(id);
      } finally {
        this.changing = false;
        this.panel.loading(null);
      }
    }

    // Clears what a failed load left on screen.
    this.panel.loading(null);
    const open = this.stage!.colliders.length > 0,
      before = this.player!;
    this.preview(null);
    this.current = id;
    this.crouching = false;

    if (!open) {
      for (const [k, p] of this.players) {
        p.figure.root.visible = k === id;

        if (k === id) {
          p.teleport(this.stage!.spawn, before.heading);
        }
      }
    }

    if (this.rig.mode !== 'follow') {
      this.rig.orbit.height *= this.figure!.info.height / before.figure.info.height;
    }

    this.panel.refresh();
  }

  setGear(f: Character, id: string, place: 'held' | 'stowed' | 'off' | 'loose'): void {
    const g = f.gear.get(id);

    if (!g) {
      return;
    }

    g.node.visible = place !== 'off';

    if (place === 'held' || place === 'stowed') {
      g.put(place);
    }

    g.setLevel(f.level);

    if (id === 'lantern') {
      this.players.get(f.id)!.raiseLantern = place === 'held';
    }
  }

  private toggleGear(): void {
    const f = this.figure!,
      list = [...f.gear.values()].filter(g => g.node.visible),
      up = list.some(g => g.place === 'held');

    for (const g of list) {
      this.setGear(f, g.id, up ? 'stowed' : 'held');
    }
  }

  // --- Inspection -------------------------------------------------------------------------------------------------------
  setInspect(on: boolean): void {
    if (!this.stage) {
      return;
    }

    this.inspect = on;

    if (on) {
      this.rig.frame(this.player!, 'whole', 'quarter');
    } else {
      this.preview(null);
      this.setSurface(0);
      this.skeleton.node.visible = false;
      this.level = null;
      this.speed = 1;
    }

    this.rig.mode = on || !this.stage.colliders.length ? 'orbit' : 'follow';
    this.panel.refresh();
  }

  preview(name: string | null): void {
    const f = this.figure,
      p = this.player;
    this.clip = name;
    this.halted = false;
    this.seek = null;
    this.travel = 0;

    if (name) {
      p!.action = null;
      f!.overlay = null;
      f!.controller.stop('upper', 0);
      f!.controller.set('rate', 1);
      f!.play(name, 0.15, { restart: true });
    } else if (f && f.frozen) {
      f.play(f.info.idle, 0.2);
    }

    this.panel.refresh();
  }

  setSurface(mode: number): void {
    this.surface = mode;
    this.look.raw = mode > 0;
    this.applyShading();
  }

  applyShading(): void {
    this.env.groundAmbient = [this.stage?.penumbra ?? 0.4, this.surface, 0];
    this.env.skyAmbient = [...this.shading];
  }

  // --- Input ------------------------------------------------------------------------------------------------------------
  private press(code: string): void {
    const p = this.player;

    if (!p || !this.stage || this.booting) {
      return;
    }

    if (SWITCH[code]) {
      return this.attempt(this.select(SWITCH[code]));
    }

    if (code === 'Tab') {
      return this.setInspect(!this.inspect);
    }

    if (code === 'KeyV') {
      this.rig.mode = this.rig.mode === 'follow' ? 'orbit' : 'follow';
      this.rig.reset(p);

      return;
    }

    if (code === 'KeyR') {
      return this.rig.reset(p);
    }

    if (this.clip) {
      return;
    }

    const actions: Record<string, () => void> = {
      Space: () => p.jump(),
      KeyC: () => {
        this.crouching = !this.crouching;
      },
      KeyX: () => {
        this.walking = !this.walking;
      },
      KeyJ: () => this.strike(),
      Mouse0: () => this.strike(),
      KeyQ: () => p.roll(),
      KeyF: () => this.useNear(),
      KeyE: () => this.toggleGear(),
      KeyL: () => {
        p.raiseLantern = !p.raiseLantern;
      },
      KeyG: () => p.hurt(),
      KeyH: () => (p.fallen ? p.rise() : p.collapse()),
      KeyM: () => {
        const list = Object.keys(p.figure.info.motions ?? {});

        if (list.length) {
          this.setMotion(p.figure.id, list[(list.indexOf(p.figure.motion ?? p.figure.info.motion ?? '') + 1) % list.length]);
        }
      },
      KeyB: () => {
        const { id, info } = p.figure,
          next = Object.keys(info.finishes ?? {})[0];

        if (next) {
          this.attempt(this.setFinish(id, this.finishes[id] ? null : next));
        }
      },
      KeyT: () => {
        p.act(p.figure.info.kind === 'mantis' ? 'threat' : 'nod');
      },
    };
    actions[code]?.();
  }

  private nearFire() {
    const p = this.player!;

    return this.stage!.fires?.find(f => Math.hypot(f.at[0] - p.at[0], f.at[2] - p.at[2]) < 1.6 && Math.abs(f.at[1] - 0.9 - p.at[1]) < 1);
  }

  private useNear(): void {
    const f = this.nearFire(),
      p = this.player!;

    if (f) {
      p.use('interact', f.at, () => {
        f.lit = !f.lit;

        if (f.lit) {
          this.particles.sparks(V.add(f.at, [0, 0.1, 0]), 16);
        }
      });
    } else {
      p.use('interact');
    }
  }

  private intent(): Intent {
    const player = this.player!;
    const s = this.input.poll(),
      h =
        this.rig.mode === 'follow'
          ? this.rig.heading
          : Math.atan2(player.at[0] - this.camera.position.x, player.at[2] - this.camera.position.z);
    const f = [Math.sin(h), Math.cos(h)],
      r = [-f[1], f[0]],
      move: [number, number] = [f[0] * s.y + r[0] * s.x, f[1] * s.y + r[1] * s.x];
    player.block(s.guard);

    if (!s.guard) {
      player.guard = false;
    }

    return {
      move,
      gait: s.sprint ? 'sprint' : this.walking || (s.amount < 0.55 && this.input.analog) ? 'walk' : 'run',
      crouch: this.crouching,
      strafe: false,
      view: h,
    };
  }

  // --- Frame ------------------------------------------------------------------------------------------------------------
  private events(id: string, p: Player): void {
    const fx = this.particles,
      dust = this.stage!.colliders.length ? 1 : 0;

    for (const e of p.events.splice(0)) {
      if (e.type === 'step' && dust && e.speed > 2.6) {
        fx.puff(e.at, 2, { size: 0.1, alpha: 0.13, life: 0.6 });
      }

      if (e.type === 'land' && dust) {
        fx.puff(e.at, 10, { size: 0.16, speed: 1.6, alpha: clamp(-e.speed * 0.035, 0.08, 0.3) });
      }

      if (e.type === 'jump' && dust) {
        fx.puff(e.at, 5, { size: 0.12, alpha: 0.16 });
      }

      if (e.type === 'swing') {
        const front: Vec3 = [Math.sin(p.heading), 0, Math.cos(p.heading)];
        let at = e.hit;

        for (const [k, q] of this.players) {
          if (k === id || !q.figure.root.visible || q.fallen) {
            continue;
          }

          const d = V.sub(q.at, p.at),
            l = Math.hypot(d[0], d[2]);

          if (l > 1.75 || Math.abs(d[1]) > 1 || (l > 0.4 && (d[0] * front[0] + d[2] * front[2]) / l < 0.45)) {
            continue;
          }

          at = V.add(q.figure.joints.position('spine_03'), V.mul(front, -0.12));

          if (q.guard) {
            continue;
          }

          q.face = undefined;
          q.heading = Math.atan2(-front[0], -front[2]);
          q.hurt(p.action?.combo === 2);

          if (q.health <= 0) {
            q.collapse(V.add(V.mul(front, 110), [0, 35, 0]));
          }
        }

        if (at) {
          fx.ring(at, 0.28, [0.85, 0.8, 0.7], 0.55);
          fx.puff(at, 5, { size: 0.1, speed: 1.3, alpha: 0.25, life: 0.45 });
          fx.sparks(at, 8, [0.88, 0.8, 0.66]);
        }
      }
    }
  }

  private lookTarget(id: string, p: Player): Vec3 {
    const c = this.camera.position;

    if (id !== this.current) {
      return this.player!.figure.joints.position('head');
    }

    if (this.rig.mode !== 'follow') {
      return this.eyeContact
        ? [c.x, c.y, c.z]
        : V.add(p.at, [Math.sin(p.heading) * 6, p.figure.info.height * 0.92, Math.cos(p.heading) * 6]);
    }

    let best: Vec3 | null = null,
      near = 4.5;

    for (const [k, q] of this.players) {
      const d = Math.hypot(q.at[0] - p.at[0], q.at[2] - p.at[2]);

      if (k !== id && d < near) {
        near = d;
        best = q.figure.joints.position('head');
      }
    }

    return best ?? V.add(p.at, [Math.sin(this.rig.heading) * 6, 1.5 - this.rig.pitch * 3, Math.cos(this.rig.heading) * 6]);
  }

  /** Standing figures give way to each other instead of overlapping. */
  private keepApart(h: number): void {
    const list = [...this.players.values()].filter(p => p.figure.root.visible && !p.fallen && !p.action?.ghost);

    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const a = list[i],
          b = list[j],
          x = b.at[0] - a.at[0],
          z = b.at[2] - a.at[2],
          d = Math.hypot(x, z),
          gap = 0.92 - d;

        if (gap <= 0 || Math.abs(b.at[1] - a.at[1]) > 1.2) {
          continue;
        }

        const n: Vec3 = d > 0.01 ? [x / d, 0, z / d] : [1, 0, 0],
          step = Math.min(gap, 3 * h) / 2;
        a.pending = V.add(a.pending ?? [0, 0, 0], V.mul(n, -step));
        b.pending = V.add(b.pending ?? [0, 0, 0], V.mul(n, step));
      }
    }
  }

  /** Turns a blow towards the nearest figure within reach. */
  private strike(): void {
    const p = this.player!;
    let near = 2.3,
      goal: number | undefined,
      close = 2.6;
    p.target = null;

    for (const q of this.players.values()) {
      if (q === p || !q.figure.root.visible) {
        continue;
      }

      const far = Math.hypot(q.at[0] - p.at[0], q.at[2] - p.at[2]);

      if (far < close) {
        close = far;
        p.target = q;
      }

      if (q.fallen) {
        continue;
      }

      const d = V.sub(q.at, p.at),
        l = Math.hypot(d[0], d[2]),
        a = Math.atan2(d[0], d[2]);

      if (l < near && Math.abs(wrap(a - p.heading)) < 1.5) {
        near = l;
        goal = a;
      }
    }

    p.attack();

    if (goal !== undefined && p.action) {
      p.face = goal;
    }
  }

  private simulate(real: number): void {
    const dt = real * this.speed,
      id = this.current!;
    this.time += dt;
    const intent = this.clip ? NONE : this.intent();
    this.collision!.advance(dt, h => {
      this.keepApart(h);

      for (const [k, p] of this.players) {
        if (p.figure.root.visible && !(k === id && this.clip)) {
          p.step(h);
        }
      }
    });

    for (const [k, p] of this.players) {
      if (!p.figure.root.visible) {
        continue;
      }

      if (k === id && this.clip) {
        this.showClip(dt, p);
        continue;
      }

      const other = k !== id;

      if (other && p.fallen && p.downTime > 4) {
        p.rise();
      }

      if (other && !p.busy) {
        const d = V.sub(this.player!.at, p.at),
          turn = wrap(Math.atan2(d[0], d[2]) - p.heading);

        if (Math.abs(turn) > 1.1 && Math.hypot(d[0], d[2]) < 7) {
          p.act(p.figure.named(turn > 0 ? 'turn_l' : 'turn_r'), { fade: 0.15 });
        }
      }

      p.update(dt, k === id ? intent : NONE, this.lookTarget(k, p));
      this.events(k, p);
    }

    const stage = this.stage!;

    if (stage.fires) {
      burn(stage.fires, this.particles, dt, this.time);
    }

    this.motes(dt);
    this.blades(dt);
    const lantern = this.figures.get('wanderer')?.gear.get('lantern'),
      lit = lantern?.node.visible && this.figures.get('wanderer')!.root.visible;

    if (this.lamp) {
      this.lamp.intensity = ease(this.lamp.intensity, lit ? (this.stageName === 'dusk' ? 5.5 : 1.6) : 0, 8, dt);

      if (lit) {
        const q = lantern!.position();
        this.lamp.position.set(q[0], q[1] - 0.12, q[2]);
      }
    }

    const locking = this.rig.mode === 'follow' && !this.input.pointer.pointerLocked;
    this.panel.prompt(
      !this.clip && stage.fires && !this.player!.busy && this.nearFire()
        ? `F: ${this.nearFire()!.lit ? 'put out' : 'light'} the fire bowl`
        : locking && this.input.denied
          ? 'The mouse cannot be locked here: drag with the right button'
          : locking && this.input.lost
            ? 'Click to look around again'
            : this.time < 12
              ? this.hint
              : null,
    );
  }

  /** Plays one clip in place or along its root track. */
  private showClip(dt: number, p: Player): void {
    const f = p.figure,
      c = f.clipOf(this.clip!),
      info = f.controller.info();

    if (this.halted) {
      if (this.seek !== null) {
        f.pose(this.clip!, this.seek * c.seconds);
      }
    } else if (!c.extras.loop && info?.completed) {
      if ((this.travel += dt) > 0.7) {
        this.travel = 0;
        f.play(this.clip!, 0.25, { restart: true });
      }
    }

    f.root.setPosition(p.at[0], p.at[1], p.at[2]);
    f.root.setRotationEuler(p.heading);
    const c3 = this.camera.position,
      still = /^(idle|crouch_idle|nod|interact)/.test(this.clip!),
      calm = /^(idle|walk|crouch|turn|nod)/.test(this.clip!);
    f.update(this.halted ? 0 : dt, {
      heading: p.heading,
      ground: p.at[1],
      turnRate: 0,
      speed: calm ? (c.extras.speed ?? 0) : 0,
      action: !calm,
      plant: calm ? 1 : 0,
      look: still && this.eyeContact ? [c3.x, c3.y, c3.z] : null,
      wind: [Math.sin(this.time * 1.7) * 0.8, 0, 0],
    });

    if (!this.halted) {
      this.panel.progress(f.progress());
    }
  }

  /** Dust in the sun, or embers and moths of light at dusk. */
  private motes(dt: number): void {
    const stage = this.stage!;

    if (!stage.colliders.length || Math.random() > dt * 14) {
      return;
    }

    const c = this.camera.position,
      a = Math.random() * 6.3,
      r = 1.5 + Math.random() * 6,
      day = stage.sunny;
    this.particles.add({
      p: [c.x + Math.cos(a) * r, 0.3 + Math.random() * 2.8, c.z + Math.sin(a) * r],
      v: [0.12 + Math.random() * 0.15, 0.02, 0.05],
      size: 0.008 + Math.random() * 0.008,
      life: 4 + Math.random() * 3,
      color: day ? [0.8, 0.72, 0.56, 0.55] : [0.55, 0.42, 0.24, 0.5],
      cell: 2,
      drag: 0,
      fadeIn: 0.3,
    });
  }

  private blades(dt: number): void {
    const p = this.player!,
      f = p.figure,
      a = p.action,
      on = a?.combo !== undefined && Math.abs(a.t - (f.info.impact[a.name] ?? 0) / a.rate) < 0.16,
      j = f.joints;

    const line = (s: 'r' | 'l'): [Vec3, Vec3] | null => {
      const socket = `socket_hand_${s}`,
        q = j.position(socket),
        axe = f.gear.get('axe'),
        staff = f.gear.get('staff');

      if (f.info.kind === 'mantis') {
        const h = j.position(`hand_${s}`);

        return [V.mix(h, q, 0.5), V.add(q, V.mul(V.sub(q, h), 0.25))];
      }

      const g = s === 'r' && [axe, staff].find(x => x?.place === 'held' && x.node.visible);

      if (!g) {
        return null;
      }

      const m = g.node.getWorldMatrix().elements,
        up = g.id === 'axe' ? 0.45 : 0.75;

      return [V.add(q, V.mul([m[4], m[5], m[6]], up * 0.55)), V.add(q, V.mul([m[4], m[5], m[6]], up))];
    };

    (['r', 'l'] as const).forEach((s, i) => {
      const l = line(s);

      if (l) {
        this.trails[i].update(dt, l[0], l[1], on);
      } else {
        this.trails[i].update(dt, [0, 0, 0], [0, 0, 0], false);
      }
    });
  }

  private detail(): void {
    const c = this.camera.position,
      k = this.camera.fovY / 0.86;

    for (const f of this.figures.values()) {
      const p = f.root.position,
        d = Math.hypot(p.x - c.x, p.y + 1 - c.y, p.z - c.z) * k,
        l = f.level,
        step = (a: number, b: number) => (d < a * (l > 0 ? 0.92 : 1.05) ? 0 : d < b * (l > 1 ? 0.92 : 1.05) ? 1 : 2);
      f.setLevel(this.level ?? step(5, 13));
    }
  }

  override draw(ctx: RenderingContext): void {
    const figure = this.figure,
      player = this.player,
      view = this.view;

    if (this.booting || !this.stage || !figure || !player || !view) {
      return;
    }

    try {
      const now = performance.now(),
        dt = clamp((now - (this.last ?? now)) / 1000, 0, 0.1);
      this.frames.push(now - (this.last ?? now));

      if (this.frames.length > 90) {
        this.frames.shift();
      }

      this.last = now;
      this.simulate(dt);
      this.rig.update(dt, player, this.collision!);

      // The free view, inspection and their panels need the cursor.
      if (this.rig.mode !== 'follow') {
        this.input.release();
      }

      this.detail();
      this.particles.update(dt, this.camera);

      if (this.skeleton.node.visible) {
        this.skeleton.update(figure, this.camera);
      }

      const at = figure.root.position;
      this.env.sun.shadowTarget?.set(at.x, at.y + 1, at.z);
      this.look.update(...this.pixels);
      this.capsules.begin();

      for (const f of [figure, ...this.figures.values()]) {
        if (f.root.visible && (f !== figure || !this.sawFigure)) {
          f.contact(this.capsules);

          if (f === figure) {
            this.sawFigure = true;
          }
        }
      }

      this.sawFigure = false;
      this.capsules.end();
      view.render(ctx);
      const s = view.display;
      s.width = ctx.screenView.width;
      s.height = ctx.screenView.height;
      ctx.render(s, { view: ctx.screenView });

      if (!bare && ++this.tick % 20 === 0) {
        const m = view.metrics,
          ms = this.frames.reduce((a, b) => a + b, 0) / this.frames.length;
        this.panel.stats(
          `${(1000 / ms).toFixed(0)} fps   ${this.app.backend.backendType === 'webgpu' ? 'WebGPU' : 'WebGL 2'}   ${this.pixels.join(' x ')}\n${m?.drawCalls ?? 0} draws, ${m?.shadowDrawCalls ?? 0} shadow   detail ${figure.level}`,
        );
      }
    } catch (e) {
      window.failed = String(e);

      throw e;
    }
  }

  /** Loads the place and every figure, and reveals the picture once the GPU has finished the first one. */
  async enterShowcase(): Promise<void> {
    const t = performance.now(),
      who = (query.get('who') ?? 'explorer').split(',');
    // Nothing is drawn or operable until the place and every figure are there, so that nothing appears or changes pose afterwards.
    this.booting = true;
    document.body.classList.add('booting');
    this.panel.loading('Loading courtyard and characters');
    const stage = this.setStage((query.get('stage') as StageName | null) ?? 'court'),
      ids = query.has('who') ? who : [...who, ...Object.keys(CAST).filter(id => !who.includes(id))];

    for (const id of ids) {
      this.preload(id);
    }

    for (const id of ids) {
      await this.add(id);
    }

    await stage;

    // Capsules, feet and cloth come to rest before the first picture.
    if (!fixed) {
      for (let i = 0; i < 30; i++) {
        this.simulate(1 / 60);
      }
    }

    window.loadMs = performance.now() - t;
    this.booting = false;
    this.panel.refresh();
    window.ready = true;
    // The first picture blocks for seconds while its pipelines are built, so the notice stays until the GPU has finished it.
    this.panel.loading('Preparing the picture');
    const frames = (n: number) =>
      new Promise<void>(done => {
        const f = (): void => (n-- > 0 ? void requestAnimationFrame(f) : done());
        f();
      });
    await frames(2);
    await deviceOf(this.app)?.queue.onSubmittedWorkDone();
    await frames(1);
    document.body.classList.remove('booting');
    this.panel.loading(null);

    if (query.has('motion')) {
      this.setMotion('mantis', query.get('motion'));
    }

    if (query.has('finish')) {
      await this.setFinish('mantis', query.get('finish') === 'original' ? 'original' : null);
    }

    window.settled = true;
  }
}

const deviceOf = (app: Application): GPUDevice | undefined => (app.backend as { device?: GPUDevice }).device;
