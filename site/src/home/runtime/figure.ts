import type { AnimationController } from '@codexo/exojs';
import type { Node3D } from '@codexo/exojs/spatial';
import { createSpatialAnimationController } from '@codexo/exojs/spatial/animation';
import type { GltfInstance, GltfModel } from '@codexo/exojs/spatial/gltf';

import { clamp, ease, Q, type Quat, V, type Vec3, wrap } from './math';

export interface ClipInfo {
  readonly name: string;
  readonly seconds: number;
  readonly extras: {
    readonly loop?: boolean;
    readonly speed?: number;
    readonly heading?: number;
    /** Share of the loop at which the left and the right foot touch the ground. */
    readonly contact?: readonly [number, number];
    /** x, y, z and turn of the body over the length of the clip. */
    readonly rootTrack?: readonly (readonly [number, number, number, number])[];
  };
}

export interface Ground {
  readonly y: number;
  readonly normal: Vec3;
}

/** What the world tells the figure before it poses. */
export interface Surroundings {
  readonly heading: number;
  readonly ground: number;
  readonly speed: number;
  readonly turnRate: number;
  readonly planted: number;
  readonly acting: boolean;
  readonly look: Vec3 | null;
  probe(point: Vec3): Ground | null;
}

export const SPEEDS = { walk: 1.35, run: 4, sprint: 6 } as const;
export type Gait = keyof typeof SPEEDS;

/** Joints of a figure by name, read and turned in world space. All nodes have unit scale. */
class Joints {
  private readonly nodes = new Map<string, Node3D>();
  readonly rest = new Map<string, Quat>();

  constructor(root: GltfInstance) {
    for (const node of root.nodes) {
      if (!node.name) {
        continue;
      }

      this.nodes.set(node.name, node);
      const r = node.rotation;
      this.rest.set(node.name, [r.x, r.y, r.z, r.w]);
    }
  }

  has(name: string) {
    return this.nodes.has(name);
  }

  node(name: string): Node3D {
    const node = this.nodes.get(name);

    if (!node) {
      throw new Error(`The figure has no joint ${name}.`);
    }

    return node;
  }

  setLocal(name: string, q: Quat) {
    this.node(name).rotation.set(q[0], q[1], q[2], q[3]);
  }

  private world(node: Node3D | null): Quat {
    let q: Quat = [0, 0, 0, 1];

    for (let at = node; at; at = at.parent) {
      const r = at.rotation;
      q = Q.mul([r.x, r.y, r.z, r.w], q);
    }

    return q;
  }

  rotation(name: string) {
    return this.world(this.node(name));
  }

  setRotation(name: string, q: Quat) {
    this.setLocal(name, Q.unit(Q.mul(Q.inv(this.world(this.node(name).parent)), q)));
  }

  turn(name: string, delta: Quat) {
    this.setRotation(name, Q.mul(delta, this.rotation(name)));
  }

  position(name: string): Vec3 {
    const m = this.node(name).getWorldMatrix().elements;

    return [m[12] ?? 0, m[13] ?? 0, m[14] ?? 0];
  }
}

/** Bends a three joint limb so that its end reaches the target. */
const reach = (joints: Joints, a: string, b: string, c: string, target: Vec3) => {
  const [pa, pb, pc] = [joints.position(a), joints.position(b), joints.position(c)];
  const [ab, cb, ac, at] = [V.sub(pb, pa), V.sub(pb, pc), V.sub(pc, pa), V.sub(target, pa)];
  const [upper, lower] = [V.len(ab), V.len(cb)];
  const reachable = clamp(V.len(at), Math.abs(upper - lower) + 1e-3, upper + lower - 1e-4);
  const angle = (u: Vec3, v: Vec3) => Math.acos(clamp(V.dot(V.unit(u), V.unit(v)), -1, 1));
  const axis = V.cross(ac, ab);

  if (V.len(axis) < 1e-6) {
    return;
  }

  const hinge = V.unit(axis);
  const open = Math.acos(clamp((reachable ** 2 + upper ** 2 - lower ** 2) / (2 * reachable * upper), -1, 1)) - angle(ac, ab);
  const bend =
    Math.acos(clamp((upper ** 2 + lower ** 2 - reachable ** 2) / (2 * upper * lower), -1, 1)) - angle(V.mul(ab, -1), V.mul(cb, -1));
  const lift = Q.mul(Q.between(V.unit(ac), V.unit(at)), Q.axis(hinge, open));
  const [ra, rb] = [joints.rotation(a), joints.rotation(b)];
  joints.setRotation(a, Q.mul(lift, ra));
  joints.setRotation(b, Q.mul(lift, Q.mul(Q.axis(hinge, bend), rb)));
};

/** Hip, knee, hock and the pad that stands on the ground. */
const LEGS = [
  ['thigh_l', 'calf_l', 'foot_l', 'ball_l'],
  ['thigh_r', 'calf_r', 'foot_r', 'ball_r'],
] as const;
const GAZE = [
  ['spine_03', 0.2],
  ['neck_01', 0.35],
  ['head', 0.45],
] as const;
const FEELERS = ['antenna_01', 'antenna_02', 'antenna_03'] as const;
const SOLE = 0.07;

/** The walking figure: clips, step synchronised gaits, foot placement, gaze and feelers. */
export class Figure {
  readonly root: GltfInstance;
  readonly clips: ReadonlyMap<string, ClipInfo>;
  state = 'idle';
  private readonly joints: Joints;
  private readonly controller: AnimationController<{ rate: number }>;
  private gait: Gait = 'walk';
  private idleTime = 3;
  private fidget = 0;
  private lean = 0;
  private drop = 0;
  private plantWeight = 0;
  private readonly offsets = [0, 0];
  private readonly normals: Vec3[] = [
    [0, 1, 0],
    [0, 1, 0],
  ];
  private readonly gaze = { yaw: 0, pitch: 0, weight: 0 };
  private time = 0;
  private sway = 0;

  constructor(model: GltfModel, clips: readonly ClipInfo[]) {
    this.clips = new Map(clips.map(clip => [clip.name, clip]));
    this.root = model.instantiate({ name: 'Ixa', loop: false });

    if (this.root.animator) {
      this.root.removeComponent(this.root.animator);
    }

    this.joints = new Joints(this.root);
    const states = Object.fromEntries(
      clips.map(clip => {
        const source = model.animations.find(animation => animation.name === clip.name);

        if (!source) {
          throw new Error(`The figure has no clip ${clip.name}.`);
        }

        return [
          clip.name,
          {
            clip: source,
            loop: clip.extras.loop ?? false,
            speed: (p: { readonly rate: number }) => p.rate,
          },
        ];
      }),
    );
    this.controller = createSpatialAnimationController<{ rate: number }>({
      target: this.root.animationTarget,
      states,
      initial: 'idle',
      fade: 0.2,
      parameters: { rate: 1 },
    });
  }

  private progress() {
    return this.controller.info()?.progress ?? 0;
  }

  rate(value: number) {
    this.controller.set('rate', value);
  }

  play(name: string, fade = 0.2, options: { restart?: boolean; at?: number } = {}) {
    if (this.state === name && !options.restart) {
      return;
    }

    const from = this.clips.get(this.state)?.extras.contact;
    const next = this.clips.get(name);

    if (!next) {
      return;
    }

    const at = this.progress();
    this.controller.play(name, { fade, force: true, restart: options.restart ?? false });

    // Gaits change over at the same step.
    if (from && next.extras.contact) {
      this.controller.seek(((at - from[0] + next.extras.contact[0] + 2) % 1) * next.seconds);
    } else if (options.at) {
      this.controller.seek(options.at);
    }

    this.state = name;
  }

  /** Chooses the loop for standing or moving at this speed. */
  locomote(speed: number, seconds: number) {
    if (speed < 0.12) {
      this.idleTime += seconds;
      this.rate(1);
      this.gait = 'walk';
      const info = this.controller.info();

      if (this.state.startsWith('idle_') && info && !info.completed) {
        return;
      }

      if (this.idleTime > 7 && this.state === 'idle') {
        const name = this.fidget++ % 2 ? 'idle_groom' : 'idle_look';
        this.idleTime = -(this.clips.get(name)?.seconds ?? 0);
        this.play(name, 0.5);

        return;
      }

      this.play('idle', 0.28);

      return;
    }

    this.idleTime = 0;
    const running = (SPEEDS.walk + SPEEDS.run) / 2;
    const sprinting = (SPEEDS.run + SPEEDS.sprint) / 2;
    const up = this.gait === 'walk' ? 1.12 : 0.88;
    const top = this.gait === 'sprint' ? 0.94 : 1.06;
    const fast = speed < sprinting * top ? 'run' : 'sprint';
    this.gait = speed < running * up ? 'walk' : fast;
    const name = `${this.gait}_f`;
    this.play(name, 0.22);
    this.rate(clamp(speed / (this.clips.get(name)?.extras.speed ?? 1), 0.55, 2.2));
  }

  /** Poses the figure for this instant. Call after its root has been placed. */
  update(seconds: number, world: Surroundings) {
    this.controller.update(seconds);
    const root = this.joints.node('root');
    root.position.set(0, 0, 0);
    this.joints.setLocal('root', this.joints.rest.get('root') ?? [0, 0, 0, 1]);
    const front: Vec3 = [Math.sin(world.heading), 0, Math.cos(world.heading)];
    this.lean = ease(this.lean, clamp(world.turnRate * world.speed * 0.018, -0.2, 0.2), 6, seconds);

    if (Math.abs(this.lean) > 0.004) {
      this.joints.turn('pelvis', Q.axis(front, -this.lean));
    }

    this.look(seconds, world.heading, this.state.startsWith('idle_') ? null : world.look);
    this.placeFeet(seconds, world);
    this.moveFeelers(seconds, world);
  }

  private look(seconds: number, heading: number, target: Vec3 | null) {
    const g = this.gaze;
    let [yaw, pitch] = [0, 0];

    if (target) {
      const d = V.sub(target, this.joints.position('head'));
      yaw = wrap(Math.atan2(d[0], d[2]) - heading);
      pitch = -Math.atan2(d[1], Math.hypot(d[0], d[2]));

      if (Math.abs(yaw) > 2.2) {
        yaw = pitch = 0;
      }
    }

    g.weight = ease(g.weight, target ? 0.8 : 0, 5, seconds);
    g.yaw = ease(g.yaw, clamp(yaw, -1.15, 1.15), 5, seconds);
    g.pitch = ease(g.pitch, clamp(pitch, -0.55, 0.6), 5, seconds);

    if (g.weight < 0.01) {
      return;
    }

    const side: Vec3 = [Math.cos(heading), 0, -Math.sin(heading)];

    for (const [joint, share] of GAZE) {
      this.joints.turn(joint, Q.mul(Q.axis([0, 1, 0], g.yaw * share * g.weight), Q.axis(side, g.pitch * share * g.weight)));
    }
  }

  /** Plants the feet on slopes and steps and lowers the pelvis for the lower one. */
  private placeFeet(seconds: number, world: Surroundings) {
    this.plantWeight = ease(this.plantWeight, world.planted, 12, seconds);

    if (this.plantWeight < 0.01) {
      this.drop = ease(this.drop, 0, 12, seconds);

      return;
    }

    const j = this.joints;
    const feet = LEGS.map(leg => j.position(leg[2]));
    const pads = LEGS.map(leg => j.position(leg[3]));
    const turned = LEGS.map(leg => [j.rotation(leg[2]), j.rotation(leg[3])] as const);
    LEGS.forEach((_, i) => {
      const hit = world.probe(pads[i] ?? [0, 0, 0]);
      const step = hit ? clamp(hit.y - world.ground, -0.42, 0.42) : 0;
      this.offsets[i] = ease(this.offsets[i] ?? 0, step, 14, seconds);
      this.normals[i] = V.unit(V.mix(this.normals[i] ?? [0, 1, 0], hit ? hit.normal : [0, 1, 0], 1 - Math.exp(-10 * seconds)));
    });
    this.drop = ease(this.drop, Math.min(0, ...this.offsets), 10, seconds);
    const pelvis = j.node('pelvis').position;
    pelvis.set(pelvis.x, pelvis.y + this.drop * this.plantWeight, pelvis.z);
    LEGS.forEach((leg, i) => {
      const foot = feet[i] ?? [0, 0, 0];
      // A lifted foot keeps its height above the ground it will land on.
      reach(j, leg[0], leg[1], leg[2], [foot[0], foot[1] + (this.offsets[i] ?? 0) * this.plantWeight, foot[2]]);
      const height = (pads[i]?.[1] ?? 0) - world.ground - SOLE;
      const low = clamp(1 - height / 0.12, 0, 1) * this.plantWeight;
      const tilt = Q.mix([0, 0, 0, 1], Q.between([0, 1, 0], this.normals[i] ?? [0, 1, 0]), low);
      const [hock, pad] = turned[i] ?? [];

      if (hock) {
        j.setRotation(leg[2], hock);
      }

      if (pad) {
        j.setRotation(leg[3], Q.mul(tilt, pad));
      }
    });
  }

  /** The feelers trail behind turns and never rest completely. */
  private moveFeelers(seconds: number, world: Surroundings) {
    this.time += seconds;
    this.sway = ease(this.sway, clamp(world.turnRate * 0.05, -0.3, 0.3), 5, seconds);
    FEELERS.forEach((joint, i) => {
      for (const [side, phase] of [
        ['l', 0],
        ['r', 2.1],
      ] as const) {
        const name = `${joint}_${side}`;

        if (!this.joints.has(name)) {
          continue;
        }

        const wave = Math.sin(this.time * (1.3 + i * 0.5) + phase - i * 0.7) * 0.035 * (i + 1);
        this.joints.turn(name, Q.axis([0, 1, 0], wave - this.sway * (i + 1) * 0.4));
      }
    });
  }
}
