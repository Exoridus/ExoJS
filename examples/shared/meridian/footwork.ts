// Loaded feet stay where they stand and every change of place is a step, instead of both feet sliding through the blend between two clips.
import { clamp, ease, type Joints, Q, reach, V, wrap } from './pose.js';
import type { Quat, Vec3 } from './types.js';

export interface FeetCourse {
  n: number;
  seconds: number;
  moving: boolean;
  rows: Array<Array<{ p: Vec3; q: Quat }>>;
  down: boolean[][];
  left: number[][];
  floor: number[];
  leaves: number[];
  aloft: number[];
}

export interface FootworkOptions {
  lift?: number;
  tolerance?: number;
  limit?: number;
  sway?: number;
  pace?: number;
  soft?: number;
  stretch?: number;
  far?: number;
  coast?: number;
  unwind?: number;
  fast?: number;
}

export interface FootPlace {
  root: Vec3;
  yaw: number;
  ground: number;
}

interface Step {
  t: number;
  T: number;
  from: Vec3;
  v: Vec3;
  turn: number;
  step: boolean;
  hop: number;
}

interface Foot {
  shown: { p: Vec3; q: Quat } | null;
  v: Vec3;
  off: Vec3;
  turn: number;
  rest: Quat;
  lock: { p: Vec3; yaw: number } | null;
  move: Step | null;
  ankle?: Vec3;
  gone?: { p: Vec3; q: Quat };
}

const UP: Vec3 = [0, 1, 0],
  ONE: Quat = [0, 0, 0, 1],
  smooth = (u: number): number => u * u * (3 - 2 * u),
  flat = (v: Vec3): number => Math.hypot(v[0], v[2]);

/** Splits a rotation into its turn about the vertical and the rest. */
const split = (q: Quat): [number, Quat] => {
  const turn = wrap(2 * Math.atan2(q[1], q[3]));

  return [turn, Q.unit(Q.mul(Q.axis(UP, -turn), q))];
};

/**
 * Course of the feet over one looping clip. legs: [thigh, calf, foot, ball] per side. pose(time) puts the figure into the clip, with its root at the origin.
 * travel: ground speed of the clip as [x, z], zero for a standing clip.
 */
export const sampleFeet = (
  joints: Joints,
  legs: string[][],
  seconds: number,
  pose: (time: number) => void,
  travel: [number, number],
): FeetCourse => {
  const moving = Math.hypot(...travel) > 0.05,
    n = moving ? Math.round(seconds * 30) : 2,
    h = seconds / n,
    rows: FeetCourse['rows'] = [];

  for (let i = 0; i < n; i++) {
    pose(i * h);
    rows.push(legs.map(l => ({ p: joints.position(l[3]), q: joints.rotation(l[2]) })));
  }

  const at = (i: number) => rows[(i + n) % n],
    floor = legs.map((_, k) => Math.min(...rows.map(r => r[k].p[1])));
  const down = legs.map((_, k) =>
    rows.map(
      (r, i) =>
        !moving ||
        (r[k].p[1] < floor[k] + 0.05 &&
          Math.hypot(...[0, 2].map((a, d) => (at(i + 1)[k].p[a] - at(i - 1)[k].p[a]) / 2 / h + travel[d])) < 0.3),
    ),
  );
  // Seconds until the foot lands, for every sample in which it is off the ground.
  const left = down.map(d =>
    d.map((_, i) => {
      let c = 0;

      while (c < n && !d[(i + c) % n]) {
        c++;
      }

      return c * h;
    }),
  );

  return {
    n,
    seconds,
    moving,
    rows,
    down,
    left,
    floor,
    leaves: down.map(
      d =>
        Math.max(
          0,
          d.findIndex((v, i) => !v && d[(i + n - 1) % n]),
        ) / n,
    ),
    aloft: down.map(d => d.filter(v => !v).length / n),
  };
};

export class Footwork {
  /** options: lift of a step, tolerance at rest and furthest a loaded foot may be from its course in metres, sway of the hips over the standing foot, pace of a step in seconds. */
  declare j: Joints;
  declare legs: string[][];
  declare lift: number;
  declare tolerance: number;
  declare limit: number;
  declare sway: number;
  declare pace: number;
  declare soft: number;
  declare stretch: number;
  declare far: number;
  declare coast: number;
  declare unwind: number;
  declare fast: number;
  clip: FeetCourse | null = null;
  turnover = 0;
  quick = 0;
  drop = 0;
  side = 0;
  fade = 0;
  over: Vec3 = [0, 0, 0];
  root: Vec3 | null = null;
  readonly tip: Vec3[];
  readonly reach: number[];
  readonly feet: Foot[];

  constructor(joints: Joints, legs: string[][], options: FootworkOptions) {
    Object.assign(
      this,
      {
        j: joints,
        legs,
        lift: 0.055,
        tolerance: 0.045,
        limit: 0.3,
        sway: 0.022,
        pace: 0.28,
        soft: 0,
        stretch: 0.99,
        far: 0.985,
        coast: 1 / 6,
        unwind: 11,
        fast: 0,
      },
      options,
    );
    this.tip = legs.map((l): Vec3 => {
      const p = joints.node(l[3]).position;

      return [p.x, p.y, p.z];
    });
    this.reach = legs.map(l => {
      const [a, b, c] = l.map(n => joints.position(n));

      return V.len(V.sub(a, b)) + V.len(V.sub(b, c));
    });
    this.feet = legs.map((): Foot => ({ shown: null, v: [0, 0, 0], off: [0, 0, 0], turn: 0, rest: ONE, lock: null, move: null }));
  }

  /** After the figure has been put somewhere else. */
  reset(): void {
    this.clip = null;
    this.fade = this.drop = this.side = this.quick = 0;

    for (const f of this.feet) {
      Object.assign(f, { shown: null, v: [0, 0, 0], off: [0, 0, 0], turn: 0, rest: ONE, lock: null, move: null });
    }
  }

  /** Hands the legs back to the clip: what the feet are off by fades out instead of vanishing. null: at once. */
  leave(dt: number | null): void {
    if (dt !== null && dt < 1e-4 && this.clip) {
      return this.apply();
    }

    const { j } = this,
      last = this.clip;
    this.clip = null;
    this.root = null;
    this.fade = last ? 1 : Math.max(0, this.fade - (dt ?? 0) / 0.2);

    if (dt === null) {
      this.fade = 0;
    }

    if (!this.fade) {
      return;
    }

    const pose = this.legs.map(l => ({ p: j.position(l[2]), q: j.rotation(l[2]) })),
      w = smooth(this.fade);

    if (last) {
      this.feet.forEach((f, k) => {
        f.gone = { p: V.add(V.sub(f.ankle!, pose[k].p), V.mul(f.v, dt ?? 0)), q: Q.mul(f.shown!.q, Q.inv(pose[k].q)) };
      });
    }

    this.hips(V.mul(this.over, this.side * w), this.drop * w);
    this.legs.forEach((l, k) => {
      const g = this.feet[k].gone!;
      reach(j, l[0], l[1], l[2], V.add(pose[k].p, V.mul(g.p, w)));
      j.setRotation(l[2], Q.mul(Q.mix(ONE, g.q, w), pose[k].q));
    });
  }

  /** Notes where the feet are while the clip drives them. */
  watch(dt: number): void {
    if (dt > 1e-4) {
      this.legs.forEach((l, k) => {
        const f = this.feet[k],
          p = this.j.position(l[3]);
        Object.assign(f, {
          v: f.shown ? V.mul(V.sub(p, f.shown.p), 1 / dt) : [0, 0, 0],
          shown: { p, q: this.j.rotation(l[2]) },
          move: null,
          lock: null,
        });
      });
    }
  }

  hips(aside: Vec3, drop: number): void {
    const p = this.j.node('pelvis'),
      o = p.position,
      s = Q.rot(Q.inv(this.j.nodeRotation(p.parent)), [aside[0], -drop, aside[2]]);
    o.set(o.x + s[0], o.y + s[1], o.z + s[2]);
  }

  /** Phase of a moving clip that suits a stand: the foot that lies further back along the way swings past the place where it stands now. */
  entry(clip: FeetCourse, way: Vec3, root: Vec3, yaw: number): number {
    const back = Q.axis(UP, -yaw),
      here = this.feet.map((f): Vec3 => (f.shown ? Q.rot(back, V.sub(f.shown.p, root)) : [0, 0, 0])),
      [a, b] = here.map(p => V.dot(p, Q.rot(back, way))),
      k = a <= b ? 0 : 1;
    let best = 0,
      least = Infinity;
    clip.rows.forEach((r, i) => {
      if (clip.down[k][i]) {
        return;
      }

      const cost = flat(V.sub(r[k].p, here[k])) + 0.5 * (((i / clip.n - clip.leaves[k] + 1) % 1) / clip.aloft[k]);

      if (cost < least) {
        least = cost;
        best = i;
      }
    });

    return best / clip.n;
  }

  sample(clip: FeetCourse, k: number, u: number) {
    const x = (((u % 1) + 1) % 1) * clip.n,
      i = Math.floor(x) % clip.n,
      f = x - Math.floor(x),
      a = clip.rows[i][k],
      b = clip.rows[(i + 1) % clip.n][k];

    return { p: V.mix(a.p, b.p, f), q: Q.mix(a.q, b.q, f), down: clip.down[k][i], left: clip.left[k][i] };
  }

  /** place: { root, yaw, ground }. clip: course of the feet. u: phase. rate: speed of the clip. */
  update(dt: number, place: FootPlace, clip: FeetCourse, u: number, rate: number): void {
    // Without time there is nothing to move and no speed to take from it.
    if (dt > 1e-4 || !this.clip) {
      this.move(Math.max(dt, 1 / 240), place, clip, u, rate);
    }

    this.apply();
  }

  apply(): void {
    this.hips(V.mul(this.over, this.side), this.drop);
    this.legs.forEach((l, k) => {
      reach(this.j, l[0], l[1], l[2], this.feet[k].ankle!);
      this.j.setRotation(l[2], this.feet[k].shown!.q);
    });
  }

  move(dt: number, place: FootPlace, clip: FeetCourse, u: number, rate: number): void {
    const h = dt,
      spin = Q.axis(UP, place.yaw),
      pace: Vec3 = this.root ? V.mul(V.sub(place.root, this.root), 1 / h) : [0, 0, 0],
      fresh = clip !== this.clip;

    // From one moving clip to the next the feet in the air follow the blend of both. The new course alone may lie a stride away from where they are.
    if (fresh) {
      this.turnover = this.clip?.moving && clip.moving ? 1 : 0;
    }

    const old = 1 - smooth(1 - (this.turnover = Math.max(0, this.turnover - (fresh ? 0 : h / 0.22))));
    this.root = [...place.root];
    this.clip = clip;
    // Legs are kept off full stretch only above the given speed and while coming down from it, walking is left as the clips have it.
    this.quick = Math.max(flat(pace), (this.quick ?? 0) - 3 * h);
    const tight = this.quick >= this.fast,
      soft = tight ? this.soft : 0,
      stretch = tight ? this.stretch : 0.99,
      reachOut = tight ? this.far : 0.985;
    const goals = this.feet.map((f, k) => {
      const g = this.sample(clip, k, u),
        before = clip.moving ? this.sample(clip, k, u - (rate * h) / clip.seconds).p : g.p,
        way = Q.rot(spin, V.mul(V.sub(g.p, before), 1 / h));
      const p = V.add([place.root[0], place.ground, place.root[2]], Q.rot(spin, g.p)),
        q = Q.mul(spin, g.q),
        l = this.legs[k];

      return {
        ...g,
        p: old ? V.mix(p, this.j.position(l[3]), old) : p,
        q: old ? Q.mix(q, this.j.rotation(l[2]), old) : q,
        v: [pace[0] + way[0], way[1], pace[2] + way[2]] as Vec3,
      };
    });
    this.feet.forEach((f, k) => {
      const g = goals[k];

      if (fresh && f.shown) {
        const held = f.shown.p[1] - place.ground < clip.floor[k] + 0.035 && V.len(f.v) < 0.4;
        // The foot was seen one picture ago, so it is compared with where its course was then.
        f.off = V.sub(f.shown.p, held && g.down ? g.p : V.sub(g.p, V.mul(old ? f.v : g.v, dt)));
        [f.turn, f.rest] = split(Q.mul(f.shown.q, Q.inv(g.q)));
        f.move = null;
        f.lock = held && g.down ? { p: f.shown.p, yaw: place.yaw + f.turn } : null;
      } else if (f.lock) {
        f.off = [f.lock.p[0] - g.p[0], f.off[1] * Math.exp(-14 * dt), f.lock.p[2] - g.p[2]];
        f.turn = wrap(f.lock.yaw - place.yaw);
      }
    });
    // A figure that comes to rest still rolls on a little, so its steps go to the place where it will stand.
    const run = flat(pace),
      lead: Vec3 = clip.moving || run < 0.01 ? [0, 0, 0] : ([pace[0], 0, pace[2]].map(v => v * Math.min(this.coast, 0.35 / run)) as Vec3),
      miss = (f: Foot): number => flat(V.sub(f.off, lead));
    // One step at a time, the foot that is further from its place first.
    const wrong = (f: Foot): number => (f.lock ? miss(f) + Math.abs(f.turn) * 0.15 : 0),
      worst = Math.max(...this.feet.map(wrong));
    let free = !this.feet.some(f => f.move);
    // A foot that is astray and out of the leg's reach does not wait for its turn.
    const far = this.legs.map((l, k) => {
      const f = this.feet[k];

      return !!f.ankle && miss(f) > this.limit * 0.6 && V.len(V.sub(this.j.position(l[0]), f.ankle)) > this.reach[k] * reachOut;
    });
    this.feet.forEach((f, k) => {
      const g = goals[k],
        go = (T: number, step: boolean, hop = 0): void => {
          // A foot in the air or at the end of its leg sets off at once, half way to the mean speed of its step.
          const v: Vec3 = (fresh && !old) || step ? V.sub(f.v, g.v) : [0, 0, 0],
            hurry = step && (!f.lock || far[k]);
          f.move = {
            t: 0,
            T: Math.max(T, 0.08),
            from: f.off,
            v: hurry ? V.mix(v, V.mul(V.sub(lead, f.off), 1 / T), 0.5) : v,
            turn: f.turn,
            step,
            hop: step
              ? (clip.moving ? 0.6 : 1) * Math.max(0, Math.min(this.lift, 0.02 + flat(f.off) * 0.3) - Math.max(0, f.off[1]) * 0.6)
              : hop,
          };
          f.lock = null;
          free = false;
        };

      if (f.move) {
        return;
      }

      const astray = miss(f) > this.tolerance || Math.abs(f.turn) > 0.3;

      if (f.lock && clip.moving) {
        if (!g.down) {
          go(g.left / Math.max(rate, 0.1), false);
        } else if (far[k] || (free && (flat(f.off) > this.limit || Math.abs(f.turn) > 1))) {
          go(this.pace * 0.75, true);
        }
      } else if (f.lock) {
        if (far[k] || (free && astray && wrong(f) === worst)) {
          go(this.pace + Math.min(0.14, miss(f) * 0.25), true);
        }
      } else if (V.len(f.off) > 0.01 || Math.abs(f.turn) > 0.02) {
        // A course that lands too soon for the way still to go would throw the foot there, so the foot takes its own time.
        const T = g.down ? 0.14 : g.left / Math.max(rate, 0.1),
          least = flat(f.off) / 3.5;

        if (!clip.moving) {
          go(this.pace * 0.8, true);
        } else if (least > T) {
          go(least, true);
        } else {
          go(T, false, fresh ? this.lift * 0.45 : 0);
        }
      } else if (g.down) {
        f.lock = { p: V.add(g.p, f.off), yaw: place.yaw + f.turn };
      }
    });
    let side = 0;
    this.feet.forEach((f, k) => {
      const g = goals[k],
        m = f.move;
      let up = 0;

      if (m) {
        // A foot in flight arrives together with its course, whose pace may change on the way.
        m.t += m.step || g.down ? dt : (m.T - m.t) * Math.min(1, dt / Math.max(g.left / Math.max(rate, 0.1), dt));
        const s = clamp(m.t / m.T, 0, 1),
          a = 1 - smooth(s);
        f.off = V.add(V.mix(lead, m.from, a), V.mul(m.v, s * (1 - s) ** 2 * m.T));
        f.turn = m.turn * a;
        up = Math.sin(Math.PI * s) ** 1.3 * m.hop;

        if (m.step) {
          const other = this.feet[1 - k].shown;

          if (other && f.shown) {
            this.over = V.unit([other.p[0] - f.shown.p[0], 0, other.p[2] - f.shown.p[2]]);
            side = this.sway * Math.sin(Math.PI * s);
          }
        }

        if (s > 0.999) {
          f.move = null;

          if (g.down) {
            f.lock = { p: V.add(g.p, lead), yaw: place.yaw };
          }
        }
      }

      f.rest = Q.mix(ONE, f.rest, Math.exp(-this.unwind * dt));
      const p = V.add(g.p, [f.off[0], f.off[1] + up, f.off[2]]),
        q = Q.unit(Q.mul(Q.axis(UP, f.turn), Q.mul(f.rest, g.q)));
      p[1] = Math.max(p[1], place.ground + clip.floor[k]);
      f.v = f.shown ? V.mul(V.sub(p, f.shown.p), 1 / h) : [0, 0, 0];
      f.shown = { p, q };
      f.ankle = V.sub(p, Q.rot(q, this.tip[k]));
    });
    // The hips move over the standing foot and come down before a leg would have to stretch.
    const { j } = this;
    this.side = ease(this.side, side, 16, dt);
    const aside = V.mul(this.over, this.side);
    const need = this.legs.map((l, k) => {
      const hip = V.add(j.position(l[0]), aside),
        a = this.feet[k].ankle!,
        most = this.reach[k] * stretch;

      return hip[1] - a[1] - Math.sqrt(Math.max(0, most * most - (hip[0] - a[0]) ** 2 - (hip[2] - a[2]) ** 2));
    });
    const low = clamp(Math.max(...need), 0, 0.12);
    this.drop = ease(this.drop, low, low > this.drop ? 40 : 20, dt);
    // A foot that has left the ground comes along before its knee locks.
    this.legs.forEach((l, k) => {
      const f = this.feet[k];

      if (!f.move) {
        return;
      }

      const hip = V.sub(V.add(j.position(l[0]), aside), [0, this.drop, 0]),
        leg = V.sub(f.ankle!, hip),
        most = this.reach[k] * 0.992,
        long = V.len(leg),
        give = soft * this.reach[k];

      if (long > most - give) {
        f.ankle = V.add(hip, V.mul(leg, (give ? most - give * Math.exp((most - give - long) / give) : most) / long));
      }
    });
  }
}
