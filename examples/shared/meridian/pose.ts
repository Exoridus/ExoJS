// Pose tools that run after the animation controller: look-at, foot placement, loose cloth.
import type { Node3D } from '@codexo/exojs/rendering/3d';

import type { Probe, Quat, Vec3 } from './types.js';

export const Q = {
  mul: (a: Quat, b: Quat): Quat => [
    a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
    a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
    a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
  ],
  inv: (a: Quat): Quat => [-a[0], -a[1], -a[2], a[3]],
  axis: (v: Vec3, t: number): Quat => {
    const s = Math.sin(t / 2);

    return [v[0] * s, v[1] * s, v[2] * s, Math.cos(t / 2)];
  },
  rot: (q: Quat, v: Vec3): Vec3 => {
    const [x, y, z, w] = q,
      tx = 2 * (y * v[2] - z * v[1]),
      ty = 2 * (z * v[0] - x * v[2]),
      tz = 2 * (x * v[1] - y * v[0]);

    return [v[0] + w * tx + y * tz - z * ty, v[1] + w * ty + z * tx - x * tz, v[2] + w * tz + x * ty - y * tx];
  },
  /** Shortest turn between two unit vectors. */
  between: (a: Vec3, b: Vec3): Quat => {
    const c = V.cross(a, b),
      w = 1 + V.dot(a, b);

    if (w < 1e-6) {
      return Math.abs(a[0]) < 0.9 ? Q.axis(V.unit(V.cross(a, [1, 0, 0])), Math.PI) : Q.axis(V.unit(V.cross(a, [0, 1, 0])), Math.PI);
    }

    return Q.unit([c[0], c[1], c[2], w]);
  },
  unit: (q: readonly number[]): Quat => {
    const l = Math.hypot(...q) || 1;

    return q.map(x => x / l) as Quat;
  },
  mix: (a: Quat, b: Quat, t: number): Quat => {
    const s = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3] < 0 ? -1 : 1;

    return Q.unit(a.map((x, i) => x + (b[i] * s - x) * t));
  },
};
export const V = {
  add: (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]],
  sub: (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
  mul: (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s],
  dot: (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
  cross: (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]],
  len: (a: Vec3): number => Math.hypot(a[0], a[1], a[2]),
  unit: (a: Vec3): Vec3 => {
    const l = Math.hypot(a[0], a[1], a[2]) || 1;

    return [a[0] / l, a[1] / l, a[2] / l];
  },
  mix: (a: Vec3, b: Vec3, t: number): Vec3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t],
};
export const clamp = (x: number, a: number, b: number): number => Math.min(b, Math.max(a, x));
/** Frame rate independent approach. rate: share of the gap closed per second, as an exponent. */
export const ease = (a: number, b: number, rate: number, dt: number): number => a + (b - a) * (1 - Math.exp(-rate * dt));
export const wrap = (a: number): number => a - Math.PI * 2 * Math.round(a / (Math.PI * 2));

/** Joint access by name in world space. All nodes of a figure have unit scale. */
export class Joints {
  readonly root: Node3D;
  readonly nodes: Map<string, Node3D>;
  readonly rest: Map<string, Quat>;

  constructor(root: Node3D, nodes: Map<string, Node3D>) {
    this.root = root;
    this.nodes = nodes;
    this.rest = new Map([...nodes].map(([n, o]): [string, Quat] => [n, [o.rotation.x, o.rotation.y, o.rotation.z, o.rotation.w]]));
  }

  node(n: string): Node3D {
    const node = this.nodes.get(n);

    if (!node) {
      throw new Error(`The figure has no joint named ${n}.`);
    }

    return node;
  }

  restOf(n: string): Quat {
    const rest = this.rest.get(n);

    if (!rest) {
      throw new Error(`The figure has no joint named ${n}.`);
    }

    return rest;
  }

  has(n: string): boolean {
    return this.nodes.has(n);
  }

  local(n: string): Quat {
    const r = this.node(n).rotation;

    return [r.x, r.y, r.z, r.w];
  }

  setLocal(n: string, q: Quat): void {
    this.node(n).rotation.set(q[0], q[1], q[2], q[3]);
  }

  nodeRotation(o: Node3D | null): Quat {
    let q: Quat = [0, 0, 0, 1];

    for (; o; o = o.parent) {
      const r = o.rotation;
      q = Q.mul([r.x, r.y, r.z, r.w], q);
    }

    return q;
  }

  rotation(n: string): Quat {
    return this.nodeRotation(this.node(n));
  }

  parentRotation(n: string): Quat {
    return this.nodeRotation(this.node(n).parent);
  }

  setRotation(n: string, q: Quat): void {
    this.setLocal(n, Q.unit(Q.mul(Q.inv(this.parentRotation(n)), q)));
  }

  /** Applies a world space turn on top of the current pose. */
  turn(n: string, delta: Quat): void {
    this.setRotation(n, Q.mul(delta, this.rotation(n)));
  }

  position(n: string): Vec3 {
    const m = this.node(n).getWorldMatrix().elements;

    return [m[12], m[13], m[14]];
  }
}

/** Bends a three joint limb so that its end reaches the target. pole: direction the middle joint should point to. */
export const reach = (j: Joints, a: string, b: string, c: string, target: Vec3, weight = 1, pole: Vec3 | null = null): void => {
  const pa = j.position(a),
    pb = j.position(b),
    pc = j.position(c),
    goal = V.mix(pc, target, weight);
  const ab = V.sub(pb, pa),
    cb = V.sub(pb, pc),
    ac = V.sub(pc, pa),
    at = V.sub(goal, pa);
  const lab = V.len(ab),
    lcb = V.len(cb),
    lat = clamp(V.len(at), Math.abs(lab - lcb) + 1e-3, lab + lcb - 1e-4);
  const angle = (u: Vec3, v: Vec3): number => Math.acos(clamp(V.dot(V.unit(u), V.unit(v)), -1, 1));
  const a0 = angle(ac, ab),
    b0 = angle(V.mul(ab, -1), V.mul(cb, -1));
  const a1 = Math.acos(clamp((lat * lat + lab * lab - lcb * lcb) / (2 * lat * lab), -1, 1)),
    b1 = Math.acos(clamp((lab * lab + lcb * lcb - lat * lat) / (2 * lab * lcb), -1, 1));
  let axis = V.cross(ac, ab);

  if (V.len(axis) < 1e-6) {
    return;
  }

  axis = V.unit(axis);
  const lift = Q.between(V.unit(ac), V.unit(at)),
    open = Q.axis(axis, a1 - a0),
    bend = Q.axis(axis, b1 - b0);
  const ra = j.rotation(a),
    rb = j.rotation(b);
  j.setRotation(a, Q.mul(lift, Q.mul(open, ra)));
  j.setRotation(b, Q.mul(lift, Q.mul(open, Q.mul(bend, rb))));

  if (!pole) {
    return;
  }

  const line = V.unit(V.sub(j.position(c), pa)),
    flat = (v: Vec3): Vec3 => V.unit(V.sub(v, V.mul(line, V.dot(v, line)))),
    now = flat(V.sub(j.position(b), pa)),
    want = flat(pole);
  j.turn(a, Q.axis(line, Math.atan2(V.dot(V.cross(now, want), line), V.dot(now, want)) * weight));
};

/** Gives the helper joints of an arm their share of its twist, in the same proportion as the clips do. Needed after an arm has been moved by code. */
export const spreadTwist = (j: Joints, side: string): void => {
  for (const [helper, source, share] of [
    ['upperarm_twist_01_', 'upperarm_', -0.5],
    ['lowerarm_twist_01_', 'hand_', 0.5],
  ] as const) {
    if (!j.has(helper + side)) {
      continue;
    }

    const d = Q.mul(Q.inv(j.restOf(source + side)), j.local(source + side)),
      angle = wrap(2 * Math.atan2(d[1], d[3]));
    j.setLocal(helper + side, Q.mul(j.restOf(helper + side), Q.axis([0, 1, 0], angle * share)));
  }
};

/** Plants the feet on uneven ground and lowers the pelvis for the lower one. */
export class FootPlacement {
  readonly j: Joints;
  readonly legs: string[][];
  readonly sole: number;
  drop = 0;
  weight = 0;
  offsets: number[];
  normals: Vec3[];

  constructor(joints: Joints, legs: string[][], sole = 0.1) {
    this.j = joints;
    this.legs = legs;
    this.sole = sole;
    this.offsets = legs.map(() => 0);
    this.normals = legs.map((): Vec3 => [0, 1, 0]);
  }

  update(dt: number, groundY: number, probe: Probe, weight: number): void {
    this.weight = ease(this.weight, weight, 12, dt);

    if (this.weight < 0.01) {
      this.drop = ease(this.drop, 0, 12, dt);

      return;
    }

    const j = this.j,
      feet = this.legs.map(l => j.position(l[2]));
    const turned = this.legs.map(l => j.rotation(l[2]));
    this.legs.forEach((l, i) => {
      const hit = probe(feet[i]);
      const step = hit ? clamp(hit.y - groundY, -0.42, 0.42) : 0;
      this.offsets[i] = ease(this.offsets[i], step, 14, dt);
      this.normals[i] = V.unit(V.mix(this.normals[i], hit ? hit.normal : [0, 1, 0], 1 - Math.exp(-10 * dt)));
    });
    this.drop = ease(this.drop, Math.min(0, ...this.offsets), 10, dt);
    const pelvis = j.node('pelvis').position;
    pelvis.set(pelvis.x, pelvis.y + this.drop * this.weight, pelvis.z);
    this.legs.forEach((l, i) => {
      // A lifted foot keeps its height above the ground it will land on.
      reach(j, l[0], l[1], l[2], [feet[i][0], feet[i][1] + this.offsets[i] * this.weight, feet[i][2]]);
      const low = clamp(1 - (feet[i][1] - groundY - this.sole) / 0.12, 0, 1) * this.weight;
      const tilt = Q.mix([0, 0, 0, 1], Q.between([0, 1, 0], this.normals[i]), low);
      j.setRotation(l[2], Q.mul(tilt, turned[i]));
    });
  }
}

/** Spreads a turn towards a point over the upper spine, neck and head, then the eyes. */
export class Gaze {
  readonly j: Joints;
  readonly chain: Array<[string, number]>;
  readonly eyes: boolean;
  yaw = 0;
  pitch = 0;
  weight = 0;
  eye: [number, number] = [0, 0];
  dart: [number, number] = [0, 0];
  next = 0;
  time = 0;

  constructor(joints: Joints, chain: Array<[string, number]>, eyes = true) {
    this.j = joints;
    this.chain = chain;
    this.eyes = eyes && joints.has('eye_l');
  }

  update(dt: number, heading: number, target: Vec3 | null | undefined, weight: number, limit = 1.15): void {
    const j = this.j;
    this.time += dt;
    this.weight = ease(this.weight, target ? weight : 0, 5, dt);
    let yaw = 0,
      pitch = 0;

    if (target) {
      const d = V.sub(target, j.position('head')),
        flat = Math.hypot(d[0], d[2]);
      yaw = wrap(Math.atan2(d[0], d[2]) - heading);
      pitch = -Math.atan2(d[1], flat);

      if (Math.abs(yaw) > 2.2) {
        yaw = 0;
        pitch = 0;
      }
    }

    const wantYaw = clamp(yaw, -limit, limit),
      wantPitch = clamp(pitch, -0.55, 0.6);
    this.yaw = ease(this.yaw, wantYaw, 5, dt);
    this.pitch = ease(this.pitch, wantPitch, 5, dt);
    const side: Vec3 = [Math.cos(heading), 0, -Math.sin(heading)];

    for (const [joint, share] of this.chain) {
      j.turn(joint, Q.mul(Q.axis([0, 1, 0], this.yaw * share * this.weight), Q.axis(side, this.pitch * share * this.weight)));
    }

    if (this.eyes) {
      if (this.time > this.next) {
        this.next = this.time + 0.5 + Math.random() * 2.4;
        const k = Math.random() < 0.7 ? 0.035 : 0.13;
        this.dart = [(Math.random() - 0.5) * 2 * k, (Math.random() - 0.5) * k];
      }

      // Eyes arrive before the head does.
      const lead = [clamp((yaw - this.yaw) * this.weight, -0.45, 0.45), clamp((pitch - this.pitch) * this.weight, -0.25, 0.3)];
      this.eye[0] = ease(this.eye[0], lead[0] + this.dart[0], 28, dt);
      this.eye[1] = ease(this.eye[1], lead[1] + this.dart[1], 28, dt);
    }
  }
}

/** One joint that trails behind its rest pose. The tip is simulated as a point mass. face: side of the local Z axis that points away from the body, the cloth does not swing past its rest pose on the other side.
 * posed: springs around the pose of the clip instead of the rest pose. air: share of the damping that acts against still air, the rest acts against the moving base. */
export interface StrandOptions {
  stiffness?: number;
  damping?: number;
  gravity?: number;
  limit?: number;
  posed?: boolean;
  air?: number;
  face?: number;
}
export type StrandSpec = [string, number, StrandOptions];
class Strand {
  declare j: Joints;
  declare name: string;
  declare length: number;
  declare stiffness: number;
  declare damping: number;
  declare gravity: number;
  declare limit: number;
  declare posed: boolean;
  declare air: number;
  declare face?: number;
  tip: Vec3 | null = null;
  v: Vec3 = [0, 0, 0];
  pose: Quat;
  out: Quat | null = null;
  home: Vec3 | null = null;

  constructor(joints: Joints, name: string, length: number, options: StrandOptions) {
    Object.assign(this, { j: joints, name, length, stiffness: 70, damping: 5, gravity: 2.5, limit: 0.9, posed: false, air: 1 }, options);
    this.pose = joints.restOf(name);
  }

  update(dt: number, wind: Vec3): void {
    const { j, name, length } = this,
      base = j.position(name);

    // Without a clip that writes the joint it still holds the result of the last frame, which must not become the new pose.
    if (this.posed) {
      const now = j.local(name);

      if (!this.out || now.some((x, i) => x !== this.out?.[i])) {
        this.pose = now;
      }
    }

    const rest = Q.mul(j.parentRotation(name), this.pose),
      aim = Q.rot(rest, [0, 1, 0]),
      home = V.add(base, V.mul(aim, length));

    if (!this.tip || V.len(V.sub(this.tip, home)) > length * 4) {
      this.tip = home;
      this.v = [0, 0, 0];
      this.home = null;
    }

    const n = Math.max(1, Math.ceil(dt / 0.008)),
      h = dt / n,
      along: Vec3 = this.home && dt > 0 ? V.mul(V.sub(home, this.home), (1 - this.air) / dt) : [0, 0, 0];
    this.home = home;

    for (let i = 0; i < n; i++) {
      const pull = V.mul(V.sub(home, this.tip), this.stiffness),
        v = V.add(this.v, V.mul(V.add(pull, [wind[0], -this.gravity + wind[1], wind[2]]), h));
      this.v = V.add(along, V.mul(V.sub(v, along), Math.exp(-this.damping * h)));
      this.tip = V.add(this.tip, V.mul(this.v, h));
      this.tip = V.add(base, V.mul(V.unit(V.sub(this.tip, base)), length));
    }

    let to = V.unit(V.sub(this.tip, base));

    if (this.face) {
      const out = Q.rot(rest, [0, 0, this.face]),
        depth = -0.02 - V.dot(to, out);

      if (depth > 0) {
        to = V.unit(V.add(to, V.mul(out, depth)));
        this.tip = V.add(base, V.mul(to, length));
      }
    }

    const angle = Math.acos(clamp(V.dot(aim, to), -1, 1));

    if (angle > this.limit) {
      to = V.unit(V.mix(aim, to, this.limit / angle));
      this.tip = V.add(base, V.mul(to, length));
    }

    j.setRotation(name, Q.mul(Q.between(aim, to), rest));

    if (this.posed) {
      this.out = j.local(name);
    }
  }
}
export class Cloth {
  readonly strands: Strand[];

  constructor(joints: Joints, strands: readonly StrandSpec[]) {
    this.strands = strands.filter(s => joints.has(s[0])).map(([n, l, o]) => new Strand(joints, n, l, o));
  }

  update(dt: number, wind: Vec3): void {
    for (const s of this.strands) {
      s.update(dt, wind);
    }
  }

  reset(): void {
    for (const s of this.strands) {
      s.tip = null;
    }
  }
}

/** Largest tilt of hanging gear in radians. */
const SWING = 0.7;
/** A weight on a ring: hangs down and swings with the motion of the hand. */
export class Pendulum {
  readonly length: number;
  p: Vec3 | null = null;
  v: Vec3 = [0, 0, 0];

  constructor(length: number) {
    this.length = length;
  }

  update(dt: number, pivot: Vec3): Quat {
    if (!this.p || V.len(V.sub(this.p, pivot)) > this.length * 3) {
      this.p = V.add(pivot, [0, -this.length, 0]);
      this.v = [0, 0, 0];
    }

    const n = Math.ceil(dt / 0.008),
      h = dt / n;

    for (let i = 0; i < n; i++) {
      const old = this.p;
      this.v = V.mul(V.add(this.v, [0, -9.81 * h, 0]), Math.exp(-2.8 * h));
      this.p = V.add(this.p, V.mul(this.v, h));
      let d: Vec3 = V.unit(V.sub(this.p, pivot));
      const flat = Math.hypot(d[0], d[2]);

      // Belt, coat and hand stop the swing, setting off at a run would throw it over the horizontal.
      if (d[1] > -Math.cos(SWING)) {
        d = [(d[0] / flat) * Math.sin(SWING), -Math.cos(SWING), (d[2] / flat) * Math.sin(SWING)];
      }

      this.p = V.add(pivot, V.mul(d, this.length));
      this.v = V.mul(V.sub(this.p, old), 1 / h);
    }

    return Q.between([0, -1, 0], V.unit(V.sub(this.p, pivot)));
  }
}
