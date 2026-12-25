// Turns intent into motion of one figure: capsule, gaits, jumps, climbing, blows, damage and collapse.
import { CharacterController3D } from '@codexo/exojs/physics/3d';

import type { Gait } from './cast.js';
import type { Character, Gear } from './character.js';
import { clamp, ease, V, wrap } from './pose.js';
import { Ragdoll } from './ragdoll.js';
import type { Vec3 } from './types.js';
import { GRAVITY, LAYER, type World } from './world.js';

export interface Intent {
  /** Direction on the ground plane in world space, length up to 1. */
  move: [number, number];
  gait: Gait;
  crouch: boolean;
  strafe: boolean;
  view: number;
}

export type PlayerEvent =
  | { type: 'step' | 'land'; at: Vec3; speed: number }
  | { type: 'jump' | 'hurt'; at: Vec3 }
  | { type: 'swing'; at: Vec3; hit: Vec3 | null };

interface ActOptions {
  rate?: number;
  fade?: number;
  /** Share of the clip after which movement may take over. */
  leave?: number;
  after?: number;
  combo?: number;
  /** Seconds into the action at which it takes effect. */
  impact?: number;
  push?: number;
  drive?: number;
  ghost?: boolean;
  hold?: boolean;
  scale?: Vec3;
  run?: (() => void) | null;
}

export interface Action extends ActOptions {
  name: string;
  t: number;
  T: number;
  rate: number;
  path?: number[][];
  last: number[];
  origin: Vec3;
  base: number;
  scale: Vec3;
}

const RADIUS = 0.3,
  HALF = 0.55,
  FOOT = RADIUS + HALF;

const track = (rows: number[][], u: number): number[] => {
  const x = clamp(u, 0, 1) * (rows.length - 1),
    i = Math.min(Math.floor(x), rows.length - 2),
    f = x - i;

  return rows[i].map((a, k) => a + (rows[i + 1][k] - a) * f);
};

export class Player {
  readonly figure: Character;
  readonly world: World;
  readonly capsule: CharacterController3D;
  heading: number;
  turnRate = 0;
  v: Vec3 = [0, 0, 0];
  fall = 0;
  at: Vec3;
  from: Vec3;
  visualY: number;
  air = 0;
  action: Action | null = null;
  queue: string | null = null;
  ragdoll: Ragdoll | null = null;
  down = 0;
  downTime = 0;
  events: PlayerEvent[] = [];
  health = 3;
  steps: [number, number] = [0, 0];
  want = 0;
  speed = 0;
  wince = 0;
  leap = 0;
  guard = false;
  jumped = false;
  raiseLantern = false;
  intent: Intent | null = null;
  face?: number;
  target: Player | null = null;
  pending: Vec3 | null = null;
  dropped: Gear[] | null = null;

  constructor(figure: Character, world: World, position: Vec3, heading: number) {
    this.figure = figure;
    this.world = world;
    this.heading = heading;
    this.capsule = new CharacterController3D(world.physics, {
      radius: RADIUS,
      halfHeight: HALF,
      position: { x: position[0], y: position[1] + FOOT + 0.02, z: position[2] },
      maxSlope: 0.87,
      stepHeight: 0.36,
      snapDistance: 0.3,
      pushForce: 260,
      layer: LAYER.figure,
      mask: LAYER.scene | LAYER.crate,
    });
    this.at = [...position];
    this.from = [...position];
    this.visualY = position[1];
    // Planted feet and cloth tips are world positions, so nothing of a former place may carry over.
    figure.footwork.reset();
    figure.cloth.reset();
    this.place(0);
  }

  get grounded() {
    return this.capsule.grounded;
  }

  /** Lies on the ground, as an articulated body or at the end of a clip. */
  get fallen() {
    return !!this.ragdoll || !!this.action?.hold;
  }

  get busy() {
    return !!this.action || !!this.ragdoll || this.down > 0;
  }

  teleport(p: Vec3, heading?: number): void {
    this.capsule.teleport({ x: p[0], y: p[1] + FOOT + 0.02, z: p[2] });
    this.at = [...p];
    this.from = [...p];
    this.visualY = p[1];
    this.v = [0, 0, 0];
    this.fall = 0;

    if (heading !== undefined) {
      this.heading = heading;
    }

    this.action = null;
    this.figure.cloth.reset();
    this.figure.footwork.reset();
    this.place(0);
  }

  // --- Actions ----------------------------------------------------------------------------------------------------------
  /** options: rate, fade, stop (seconds before the end at which movement may take over), then, impact {t, run}, free. */
  act(name: string, options: ActOptions = {}): boolean {
    const f = this.figure,
      c = f.clips.get(name);

    if (!c) {
      return false;
    }

    const rate = options.rate ?? 1;
    f.idleTime = 0;
    f.controller.set('rate', rate);
    f.play(name, options.fade ?? 0.12, { restart: true });
    this.action = {
      name,
      t: 0,
      T: c.seconds / rate,
      rate,
      path: c.extras.rootTrack,
      last: [0, 0, 0, 0],
      origin: [...this.at],
      base: this.heading,
      scale: options.scale ?? [1, 1, 1],
      ...options,
    };

    return true;
  }

  jump(): void {
    if (this.busy || !this.grounded) {
      return;
    }

    if (this.climb()) {
      return;
    }

    this.fall = this.figure.info.jump;
    this.air = 0.001;
    this.jumped = true;
    this.figure.controller.set('rate', 1.25);
    this.figure.play('jump_start', 0.08, { restart: true, at: this.figure.info.kind === 'mantis' ? 0.12 : 0.18 });
    this.leap = 0.22;
    this.events.push({ type: 'jump', at: [...this.at] });
  }

  /** Climbs a ledge between knee and chest height right in front. */
  climb(): boolean {
    const f = this.figure,
      front: Vec3 = [Math.sin(this.heading), 0, Math.cos(this.heading)],
      low = V.add(this.at, [0, 0.45, 0]),
      hit = this.world.ray(low, front, 0.95, LAYER.scene);

    if (!hit || !f.has('climb_1m') || Math.abs(hit.normal.y) > 0.3) {
      return false;
    }

    const face: Vec3 = [-hit.normal.x, 0, -hit.normal.z],
      over = V.add([hit.point.x, 0, hit.point.z], V.mul(face, 0.35)),
      top = this.world.ray([over[0], this.at[1] + 1.65, over[2]], [0, -1, 0], 1.3, LAYER.scene);
    const h = top && top.point.y - this.at[1];

    if (!top || !h || h < 0.6 || h > 1.32 || top.normal.y < 0.8) {
      return false;
    }

    this.heading = Math.atan2(face[0], face[2]);
    const goal = V.add([hit.point.x, top!.point.y, hit.point.z], V.mul(face, 0.42)),
      end = f.clipOf('climb_1m').extras.rootTrack!.at(-1)!,
      start = V.sub(goal, V.mul(face, end[2] * 0.62));
    this.at = [start[0], this.at[1], start[2]];
    this.from = [...this.at];
    this.act('climb_1m', { rate: 0.72, fade: 0.14, ghost: true, scale: [1, h / end[1], 0.62] });

    return true;
  }

  attack(): void {
    const f = this.figure,
      I = f.info;

    if (this.ragdoll || this.down > 0 || !this.grounded) {
      return;
    }

    if (this.action?.combo !== undefined) {
      this.queue = 'attack';

      return;
    }

    if (this.action?.after !== undefined) {
      const next = (this.action.after + 1) % I.combo.length;
      this.release();
      this.blow(next);

      return;
    }

    if (this.action) {
      return;
    }

    this.blow(0);
  }

  blow(i: number): void {
    const f = this.figure,
      I = f.info,
      name = I.combo[i % I.combo.length],
      rate = I.kind === 'mantis' ? 1 : 1.25;
    this.act(name, { combo: i, rate, fade: 0.1, impact: (I.impact[name] ?? 0.3) / rate, push: 1.4 });
  }

  roll(): void {
    if (!this.busy && this.grounded) {
      if (this.figure.has('roll')) {
        this.act('roll', { rate: 1.25, fade: 0.14, drive: 4.6 });
      } else {
        this.v = [Math.sin(this.heading) * 6.5, 0, Math.cos(this.heading) * 6.5];
        this.fall = 2.6;
        this.air = 0.001;
        this.leap = 0;
        this.figure.play('jump_loop', 0.08);
      }
    }
  }

  use(name = 'interact', at: Vec3 | null = null, run: (() => void) | null = null): void {
    if (this.busy || !this.grounded) {
      return;
    }

    if (at) {
      this.face = Math.atan2(at[0] - this.at[0], at[2] - this.at[2]);
    }

    this.act(name, { impact: (this.figure.clips.get(name)?.seconds ?? 0) * 0.45, run });
  }

  block(on: boolean): void {
    this.guard = on && !this.busy && this.grounded;
  }

  hurt(strong = false): void {
    if (this.fallen || this.down > 0) {
      return;
    }

    const f = this.figure;
    this.health--;

    if (strong && f.has('knockback')) {
      this.act('knockback', { fade: 0.06 });
    } else {
      const n = Math.random() < 0.6 ? 'hit_chest' : 'hit_head';

      if (this.speed > 0.8) {
        f.gesture(n);
      } else {
        this.act(n, { fade: 0.05 });
      }
    }

    f.expression.brow_down = 1;
    f.expression.squint = 0.8;
    f.expression.frown = 0.6;
    this.wince = 0.6;
    this.events.push({ type: 'hurt', at: f.joints.position('spine_03') });
  }

  /** Level ground around the figure, so that a clip can lay it down. */
  level(): boolean {
    return (
      this.grounded &&
      [
        [0, 0],
        [0.9, 0],
        [-0.9, 0],
        [0, 0.9],
        [0, -0.9],
      ].every(([x, z]) => {
        const g = this.world.ground([this.at[0] + x, this.at[1], this.at[2] + z], 0.55, 0.3);

        return !!g && Math.abs(g.y - this.at[1]) < 0.06;
      })
    );
  }

  collapse(impulse: Vec3 | null = null): void {
    if (this.fallen) {
      return;
    }

    const f = this.figure,
      clip = f.info.falls;

    if (clip && this.level()) {
      this.release();
      f.dead = true;

      if (f.overlay) {
        f.controller.stop('upper', 0.08);
      }

      f.overlay = null;
      this.downTime = 0;
      this.act(clip, { fade: 0.07, hold: true });

      return;
    }

    const front: Vec3 = [Math.sin(this.heading), 0, Math.cos(this.heading)];
    this.action = null;
    this.figure.dead = true;
    this.figure.blend = null;
    this.ragdoll = new Ragdoll(this.figure, this.world.physics, [this.v[0], this.fall * 0.5, this.v[2]], {
      impulse: impulse ?? (this.figure.info.kind === 'mantis' ? [front[2] * 34, -4, -front[0] * 34] : V.add(V.mul(front, -30), [0, 5, 0])),
    });
    this.dropped = [...this.figure.gear.values()].filter(g => g.place === 'held' && g.node.visible);

    for (const g of this.dropped) {
      g.drop(this.world.physics, this.figure.root.parent!, [this.v[0], 0.6, this.v[2]]);
    }

    this.figure.settleRoot();
    this.downTime = 0;
  }

  discard(): void {
    this.ragdoll?.dispose();
    this.ragdoll = null;
    this.figure.dead = false;

    for (const g of this.dropped ?? []) {
      if (g.loose) {
        g.put('held');
      }
    }

    this.dropped = null;
  }

  rise(): void {
    if (!this.fallen) {
      return;
    }

    const f = this.figure;

    if (!this.ragdoll) {
      if (this.action!.t < this.action!.T) {
        f.capture(0.5);
      }

      this.release();
      f.dead = false;
      this.health = 3;
      this.act('get_up', { fade: 0 });

      return;
    }

    const j = f.joints,
      p = j.position('pelvis'),
      d = V.sub(j.position('head'), p),
      g = this.world.ground([p[0], p[1] + 0.3, p[2]], 0.6, 2.5);
    const turned = j.rotation('pelvis');
    f.capture(0.7);
    this.discard();
    // The recovery starts on the back, so the head points away from the heading.
    const heading = f.info.kind === 'mantis' ? this.heading : Math.atan2(-d[0], -d[2]);
    this.teleport([p[0], g ? g.y : this.at[1], p[2]], heading);
    this.health = 3;
    f.rebase(p, turned);
    this.act('get_up', { fade: 0, rate: f.info.kind === 'mantis' ? 1 : 1.15 });
    f.expression.brow_down = 0;
  }

  // --- Per frame ----------------------------------------------------------------------------------------------------------
  /** intent: { move: [x, z] in world space with length up to 1, gait: walk | run | sprint, crouch, strafe, view } */
  update(dt: number, intent: Intent, look: Vec3 | null): void {
    const f = this.figure;

    if (this.ragdoll) {
      this.downTime += dt;
      this.ragdoll.apply(dt);
      f.updateFace(dt);
      f.cloth.update(dt, [0, 0, 0]);

      for (const g of f.gear.values()) {
        g.update(dt);
      }

      if (this.downTime > 2.2 && (this.ragdoll.still > 0.5 || this.downTime > 6) && Math.hypot(...intent.move) > 0.1) {
        this.rise();
      }

      return;
    }

    if ((this.wince = Math.max(0, this.wince - dt)) === 0 && f.expression.frown) {
      Object.assign(f.expression, { brow_down: 0, squint: 0, frown: 0 });
    }

    this.intent = intent;
    const before = this.heading;
    this.advanceAction(dt);
    const s = Math.hypot(this.v[0], this.v[2]);
    this.speed = s;

    if (!this.action) {
      const move = Math.hypot(...intent.move);

      if (this.guard && f.has('block')) {
        if (f.overlay?.name !== 'block') {
          f.gesture('block');
        }

        f.controller.seek(0.35, 'upper');
        f.overlay!.left = 0.3;
      }

      if (intent.strafe || this.guard) {
        this.turnTo(intent.view, 9, dt);
      } else if (s > 0.25 && move > 0.05) {
        this.turnTo(Math.atan2(intent.move[0], intent.move[1]), s > 4.4 ? 5.5 : 9, dt);
      }

      if (!this.grounded && this.air > 0.12 && (this.leap -= dt) < 0 && (this.jumped || this.air > 0.25)) {
        f.play('jump_loop', 0.18);
      } else if (this.grounded) {
        f.locomote(s, s > 0.12 ? wrap(Math.atan2(this.v[0], this.v[2]) - this.heading) : 0, intent.crouch, dt, move < 0.05 ? 0 : this.want);
      }
    } else if (this.face !== undefined) {
      this.turnTo(this.face, 8, dt);

      if (Math.abs(wrap(this.face - this.heading)) < 0.03) {
        this.face = undefined;
      }
    }

    this.turnRate = ease(this.turnRate, wrap(this.heading - before) / Math.max(dt, 1e-3), 10, dt);
    this.place(dt);
    const still = !this.action || !['climb_1m', 'roll', 'knockback', 'death', 'get_up', 'kneel_work', 'pick_up'].includes(this.action.name);
    f.raiseLantern = this.raiseLantern && !this.guard;
    f.update(dt, {
      heading: this.heading,
      ground: this.visualY,
      turnRate: this.turnRate,
      speed: s,
      action: !!this.action || !this.grounded || this.guard,
      probe: p => this.world.ground(p, 0.5, 0.6),
      plant: this.grounded && still ? (s > 3 ? 0.55 : 1) : 0,
      look: this.action && this.action.name !== 'interact' ? null : look,
      gaze: s > 4 ? 0.35 : 0.85,
      wind: [-this.v[0] * 3.2 + Math.sin(f.time * 1.7) * 1.1, 0, -this.v[2] * 3.2 + Math.cos(f.time * 1.3) * 0.8],
    });
    this.footsteps(s);
  }

  turnTo(goal: number, rate: number, dt: number): void {
    const d = wrap(goal - this.heading);
    this.heading = wrap(this.heading + clamp(d * (1 - Math.exp(-rate * dt)), -11 * dt, 11 * dt));
  }

  advanceAction(dt: number): void {
    const a = this.action,
      f = this.figure;

    if (!a) {
      return;
    }

    a.t += dt;

    if (a.impact && a.t >= a.impact) {
      a.impact = 0;

      if (a.combo !== undefined) {
        const d: Vec3 = [Math.sin(this.heading), 0, Math.cos(this.heading)],
          hand = f.joints.position(f.info.kind === 'mantis' ? 'socket_hand_r' : 'hand_r'),
          hit = this.world.strike(V.add(this.at, V.add([0, 0.5, 0], V.mul(d, 0.25))), d, 42);
        this.events.push({ type: 'swing', at: hand, hit });
      }

      a.run?.();
    }

    if (a.path) {
      const now = track(a.path, a.t / a.T),
        d = now.map((x, i) => (x - a.last[i]) * (a.scale[i] ?? 1)),
        c = Math.cos(a.base),
        s = Math.sin(a.base);
      a.last = now;
      this.heading = wrap(this.heading + d[3]);

      // A blow stops short of whoever it is meant for.
      if (a.combo !== undefined && this.target) {
        d[2] = Math.min(d[2], Math.max(0, Math.hypot(this.target.at[0] - this.at[0], this.target.at[2] - this.at[2]) - 1));
      }

      if (a.ghost) {
        this.at = [this.at[0] + d[0] * c + d[2] * s, this.at[1] + d[1], this.at[2] - d[0] * s + d[2] * c];
        this.from = [...this.at];
        this.visualY = this.at[1];
      } else {
        this.pending = V.add(this.pending ?? [0, 0, 0], [d[0] * c + d[2] * s, 0, -d[0] * s + d[2] * c]);
      }
    }

    const moving = Math.hypot(...this.intent!.move) > 0.1;

    if (a.hold) {
      this.downTime += dt;

      if (moving && a.t > a.T + 0.3) {
        this.rise();
      }

      return;
    }

    const recover = a.combo !== undefined && f.info.recover[a.name];

    if (this.queue === 'attack' && a.combo !== undefined && a.t > a.T * 0.72) {
      this.queue = null;
      this.release();
      this.blow(a.combo + 1);

      return;
    }

    if (a.t >= a.T - 0.02 || (moving && a.t > a.T * (a.leave ?? (a.combo !== undefined ? 0.8 : 0.9)))) {
      const ghost = a.ghost;
      this.release();
      this.queue = null;

      if (ghost) {
        this.capsule.teleport({ x: this.at[0], y: this.at[1] + FOOT + 0.02, z: this.at[2] });
      }

      if (recover && !moving) {
        this.act(recover, { fade: 0.08, leave: 0.1, after: a.combo });
      }
    }
  }

  release(): void {
    this.action = null;
    this.pending = null;
    this.face = undefined;
    this.figure.controller.set('rate', 1);
  }

  /** One fixed step of the capsule. */
  step(h: number): void {
    if (this.ragdoll || this.action?.ghost) {
      return;
    }

    const S = this.figure.info.speeds,
      i: Pick<Intent, 'move' | 'gait'> & Partial<Intent> = this.intent ?? { move: [0, 0], gait: 'run' },
      a = this.action,
      len = Math.min(1, Math.hypot(...i.move));
    let want: [number, number] = [0, 0];

    if (a?.drive) {
      want = [Math.sin(this.heading) * a.drive, Math.cos(this.heading) * a.drive];
    } else if (a?.push && !a.path && a.t < 0.35) {
      want = [Math.sin(this.heading) * a.push, Math.cos(this.heading) * a.push];
    } else if (!a && len > 0.05) {
      const v = (i.crouch ? S.crouch : i.strafe || this.guard ? Math.min(S[i.gait], S.run * 0.85) : S[i.gait]) * (this.guard ? 0.45 : 1);
      want = [i.move[0] * v, i.move[1] * v];
    }

    this.want = Math.hypot(...want);
    const t = this.figure.tune,
      k = this.grounded ? (a || len > 0.05 ? (!a && i.gait === 'walk' ? t.start : a ? 9 : (t.go ?? 9)) : (t.stop ?? 6)) : 1.4;
    this.v[0] = ease(this.v[0], want[0], k, h);
    this.v[2] = ease(this.v[2], want[1], k, h);

    if (this.grounded && this.fall <= 0) {
      this.fall = -0.5;
    } else {
      this.fall = Math.max(-24, this.fall - GRAVITY * h);
    }

    const p: Vec3 = this.pending ?? [0, 0, 0];
    this.pending = null;
    this.from = [...this.at];
    this.capsule.move({ x: this.v[0] * h + p[0], y: this.fall * h, z: this.v[2] * h + p[2] }, h);
    const q = this.capsule.position,
      real = this.capsule.velocity;
    this.at = [q.x, q.y - FOOT, q.z];

    if (!a) {
      const lost = Math.hypot(real.x, real.z),
        had = Math.hypot(this.v[0], this.v[2]);

      if (had > 0.5 && lost < had * 0.6) {
        this.v[0] = ease(this.v[0], real.x, 12, h);
        this.v[2] = ease(this.v[2], real.z, 12, h);
      }
    }

    if (this.capsule.ceiling && this.fall > 0) {
      this.fall = 0;
    }

    if (this.grounded) {
      if (this.air > 0.25) {
        this.land(this.fall);
      }

      this.air = 0;
      this.jumped = false;
    } else {
      this.air += h;
    }

    if (this.at[1] < -6) {
      this.teleport([0, 0.5, 5], this.heading);
    }
  }

  land(speed: number): void {
    this.events.push({ type: 'land', at: [...this.at], speed });

    if (speed < -13.5) {
      this.fall = 0;
      this.collapse(V.mul([Math.sin(this.heading), 0, Math.cos(this.heading)], 30));

      return;
    }

    if (Math.hypot(this.v[0], this.v[2]) < 1.2) {
      this.act('jump_land', { fade: 0.06, leave: 0.25 });
    }
  }

  /** Puts the figure where the capsule is, between two steps, and eases it over stairs. */
  place(dt: number): void {
    const k = this.world.alpha,
      p = V.mix(this.from, this.at, k);
    this.visualY = this.grounded && dt > 0 && Math.abs(p[1] - this.visualY) < 0.45 ? ease(this.visualY, p[1], 16, dt) : p[1];
    this.figure.root.setPosition(p[0], this.visualY, p[2]);
    this.figure.root.setRotationEuler(this.heading);
  }

  footsteps(speed: number): void {
    if (!this.grounded || speed < 0.5) {
      return;
    }

    const c = this.figure.clips.get(this.figure.state ?? '')?.extras.contact;

    if (!c) {
      return;
    }

    const u = this.figure.progress();
    ['l', 'r'].forEach((s, i) => {
      const past = (u - c[i] + 1) % 1;

      if (past < this.steps[i] - 0.5) {
        this.events.push({ type: 'step', at: this.figure.joints.position(`ball_${s}`), speed });
      }

      this.steps[i] = past;
    });
  }
}
