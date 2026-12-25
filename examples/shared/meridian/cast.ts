// Everything that differs between the figures: files, gaits, joints that move at runtime, equipment and ragdoll.
import { assets } from '@codexo/exojs-assets';

import type { FootworkOptions } from './footwork.js';
import type { StrandSpec } from './pose.js';
import type { Vec3 } from './types.js';

const models = assets.models;

interface Asset {
  readonly type: 'binary';
  readonly source: string;
}
interface ClipsAsset {
  readonly type: 'json';
  readonly source: string;
}

export type Gait = 'walk' | 'run' | 'sprint';

export interface Motion {
  title: string;
  suffix?: string;
  start?: number;
  go?: number;
  stop?: number;
  surge?: number;
  bank?: number;
  sink?: number;
  stride?: FootworkOptions;
}

export interface RagdollPartSpec {
  joint: string;
  to?: string;
  tip?: Vec3;
  r: number;
  mass: number;
  parent?: string;
  /** Where the centre of the cone sits: radians from the rest direction of the bone towards the front and towards the outer side. */
  aim?: [number, number];
  /** Half angle of the cone, or four acute half angles towards the front, the back, the outer and the inner side. */
  swing?: number | [number, number, number, number];
  /** Twist allowed to either side of the rest pose. */
  twist?: number;
  /** Range of the bend between the parent bone and this one, 0 being straight. */
  hinge?: [number, number];
  /** For a joint that is straight at rest: whether it folds to the front or to the back. A bent one folds as it rests. */
  fold?: 1 | -1;
}

export interface FigureInfo {
  title: string;
  role: string;
  model: Asset;
  clips: ClipsAsset;
  height: number;
  kind: 'human' | 'mantis';
  sole: number;
  chain: Array<[string, number]>;
  speeds: { walk: number; run: number; sprint: number; crouch: number };
  jump: number;
  start: number;
  go?: number;
  stop?: number;
  surge?: number;
  bank?: number;
  sink?: number;
  suffix?: string;
  settle: number;
  stride: FootworkOptions;
  limbs: Array<[string, string, number, number]>;
  combo: string[];
  recover: Record<string, string>;
  impact: Record<string, number>;
  ragdoll: RagdollPartSpec[];
  idle: string;
  walk: string;
  gear: string[];
  strands: StrandSpec[];
  /** Name of the finish the model ships with, when it has more than one. */
  finishName?: string;
  /** Alternative texture sets: a model holding the textures and the surface kind that draws them. */
  finishes?: Record<string, { title: string; model: Asset; surface: 'shell' }>;
  claws?: Record<string, Vec3[]>;
  fidgets?: string[];
  special?: string;
  falls?: string;
  motions?: Record<string, Motion>;
  motion?: string;
}

export interface GearPlace {
  socket: string;
  at: Vec3;
  turn: Vec3;
}

export interface GearInfo {
  title: string;
  model: Asset;
  hand: 'l' | 'r';
  /** Radius, half height, centre along the shaft and mass of a dropped piece. */
  body: [number, number, number, number];
  /** Direction of the shaft in a relaxed hand. */
  carry?: Vec3;
  held: GearPlace;
  stowed: GearPlace;
  clipTurn?: Vec3;
  hangs?: number;
}

export const LAYER = { scene: 1, crate: 2, figure: 4, ragdoll: 8 };
const human: Omit<FigureInfo, 'title' | 'role' | 'model' | 'clips' | 'height' | 'idle' | 'walk' | 'gear' | 'strands'> = {
  kind: 'human',
  sole: 0.1,
  chain: [
    ['spine_03', 0.16],
    ['neck_01', 0.34],
    ['head', 0.5],
  ],
  speeds: { walk: 1.4, run: 3.6, sprint: 5.2, crouch: 0.75 },
  jump: 4.9,
  start: 6,
  settle: 0.35,
  stride: { soft: 0.07, stretch: 0.97, far: 0.95, fast: 2.2 },
  limbs: [
    ['foot_l', 'ball_l', 0.075, 1.3],
    ['foot_r', 'ball_r', 0.075, 1.3],
    ['calf_l', 'foot_l', 0.075, 1],
    ['calf_r', 'foot_r', 0.075, 1],
    ['thigh_l', 'calf_l', 0.1, 0.8],
    ['thigh_r', 'calf_r', 0.1, 0.8],
    ['pelvis', 'spine_03', 0.17, 0.8],
    ['neck_01', 'head', 0.1, 0.6],
  ],
  combo: ['strike_a', 'strike_b', 'strike_c'],
  recover: { strike_a: 'strike_a_recover', strike_b: 'strike_b_recover' },
  impact: { strike_a: 0.3, strike_b: 0.3, strike_c: 0.45, chop: 0.5 },
  // Parts: joint, end joint, half thickness, mass, parent part and the limits of the joint to it in radians.
  ragdoll: [
    { joint: 'pelvis', to: 'spine_02', r: 0.13, mass: 14 },
    { joint: 'spine_03', to: 'neck_01', r: 0.14, mass: 20, parent: 'pelvis', aim: [0.45, 0], swing: 0.9, twist: 0.6 },
    { joint: 'head', tip: [0, 0.17, 0.02], r: 0.095, mass: 5, parent: 'spine_03', swing: 0.8, twist: 1 },
    ...['l', 'r'].flatMap((s): RagdollPartSpec[] => [
      { joint: `upperarm_${s}`, to: `lowerarm_${s}`, r: 0.05, mass: 2.4, parent: 'spine_03', aim: [0.6, 0.5], swing: 1.75, twist: 1.4 },
      { joint: `lowerarm_${s}`, to: `hand_${s}`, r: 0.042, mass: 1.8, parent: `upperarm_${s}`, hinge: [0, 2.6], fold: 1 },
      {
        joint: `thigh_${s}`,
        to: `calf_${s}`,
        r: 0.075,
        mass: 8,
        parent: 'pelvis',
        aim: [0.75, 0.2],
        swing: [1.25, 1.2, 0.8, 0.6],
        twist: 0.8,
      },
      { joint: `calf_${s}`, to: `foot_${s}`, r: 0.055, mass: 4.5, parent: `thigh_${s}`, hinge: [0, 2.6], fold: -1 },
    ]),
  ],
};
export const CAST: Record<string, FigureInfo> = {
  explorer: {
    ...human,
    title: 'Runa',
    role: 'Mountain scout',
    model: models.meridianExplorer,
    clips: models.meridianExplorerClips,
    height: 1.76,
    idle: 'idle',
    walk: 'walk_f',
    gear: ['pack', 'axe'],
    strands: [],
  },
  wanderer: {
    ...human,
    title: 'Orso',
    role: 'Desert guide',
    model: models.meridianWanderer,
    clips: models.meridianWandererClips,
    height: 1.87,
    idle: 'idle_proud',
    walk: 'walk_f_proud',
    gear: ['staff', 'lantern'],
    jump: 4.6,
    strands: [
      ['scarf_01', 0.09, { stiffness: 110, damping: 7, limit: 0.35, face: 1 }],
      ['scarf_02', 0.09, { stiffness: 70, damping: 5, limit: 0.55, face: 1 }],
      ['scarf_03', 0.11, { stiffness: 45, damping: 4, limit: 0.7, face: 1 }],
      ...['front_l', 'front_r', 'back_l', 'back_r'].map((n): StrandSpec => [
        `skirt_${n}`,
        0.3,
        { stiffness: 85, damping: 6, limit: 0.4, gravity: 4, face: n[0] === 'f' ? 1 : -1 },
      ]),
    ],
  },
  mantis: {
    // The points of each claw that can reach the ground, from its joint.
    claws: {
      ball_l: [
        [0.143, -0.065, 0.216],
        [0.146, -0.065, 0.218],
        [0.141, -0.065, 0.217],
        [0.047, -0.054, 0.153],
        [0.009, -0.06, 0.08],
        [0.074, -0.063, -0.017],
        [0.097, -0.041, -0.032],
        [0.161, -0.043, -0.018],
        [0.162, -0.049, -0.014],
        [0.256, -0.065, 0.056],
        [0.25, -0.065, 0.051],
        [0.255, -0.065, 0.059],
        [-0.007, -0.023, -0.046],
        [-0.008, -0.034, -0.045],
        [-0.011, -0.041, -0.042],
        [-0.031, -0.057, -0.008],
        [-0.022, -0.06, -0.02],
      ],
      hallux_l: [
        [-0.024, -0.058, -0.038],
        [-0.037, -0.062, -0.017],
        [-0.024, -0.061, -0.026],
        [-0.029, -0.061, -0.016],
        [-0.019, -0.058, -0.029],
        [-0.05, 0.011, 0.01],
        [-0.049, 0.026, 0.01],
        [-0.04, -0.053, -0.005],
        [-0.042, -0.046, -0.002],
        [-0.046, -0.049, -0.005],
        [-0.038, -0.059, -0.01],
        [-0.142, -0.065, -0.094],
        [-0.13, -0.055, -0.095],
        [-0.14, -0.065, -0.094],
        [-0.142, -0.065, -0.091],
        [-0.069, -0.055, -0.07],
        [-0.094, -0.059, -0.032],
      ],
      ball_r: [
        [-0.091, -0.065, 0.245],
        [-0.088, -0.065, 0.247],
        [-0.085, -0.065, 0.246],
        [-0.079, -0.065, 0.24],
        [-0.231, -0.065, 0.123],
        [-0.23, -0.065, 0.126],
        [-0.16, -0.062, 0.043],
        [0.014, -0.058, 0.064],
        [-0.081, -0.065, 0.016],
        [-0.083, -0.051, -0.007],
        [-0.095, -0.039, -0.011],
        [-0.078, -0.055, -0.004],
        [0.004, -0.011, -0.036],
      ],
      hallux_r: [
        [0.016, -0.06, -0.049],
        [0.019, -0.061, -0.055],
        [0.007, -0.055, -0.052],
        [0.042, -0.065, -0.056],
        [0.058, -0.054, -0.035],
        [0.056, -0.058, -0.038],
        [0.047, -0.051, -0.033],
        [0.058, -0.041, -0.032],
        [0.042, -0.062, -0.037],
        [0.041, -0.057, -0.035],
        [0.111, -0.065, -0.122],
        [0.112, -0.065, -0.126],
        [0.111, -0.065, -0.129],
        [0.109, -0.065, -0.129],
        [0.088, -0.059, -0.064],
      ],
    },
    ...human,
    title: 'Ixa',
    role: 'Mantis duelist',
    model: models.meridianMantis,
    clips: models.meridianMantisClips,
    height: 1.7,
    kind: 'mantis',
    idle: 'idle',
    walk: 'walk_f',
    gear: [],
    finishName: 'Dark chitin',
    finishes: { original: { title: 'Original', model: models.meridianMantisOriginal, surface: 'shell' } },
    sole: 0.33,
    fidgets: ['idle_look', 'idle_groom', 'idle_rest'],
    chain: [
      ['spine_03', 0.2],
      ['neck_01', 0.35],
      ['head', 0.45],
    ],
    speeds: { walk: 1.35, run: 4, sprint: 6, crouch: 0.55 },
    jump: 6,
    recover: {},
    impact: { strike_a: 0.24, strike_b: 0.24, strike_c: 0.26 },
    special: 'threat',
    falls: 'death',
    start: 3.2,
    settle: 0.42,
    stride: { lift: 0.12, tolerance: 0.07, limit: 0.22, sway: 0.04, pace: 0.34 },
    // Movement sets to choose from. suffix: clips of the set. start, go, stop: how fast walking, running and halting take effect.
    // surge, bank: share of the lean into speed changes and curves. sink: how far the hips give while braking, metres per m/s2.
    motions: {
      r002: { title: 'r002' },
      a: {
        title: 'A: avian',
        suffix: '_a',
        start: 3.8,
        go: 7,
        stop: 5,
        surge: 1.3,
        bank: 1.7,
        sink: 0.003,
        stride: { lift: 0.09, tolerance: 0.06, limit: 0.2, sway: 0.025, pace: 0.26, unwind: 5, soft: 0.06, stretch: 0.97, far: 0.95 },
      },
      b: {
        title: 'B: creature',
        suffix: '_b',
        start: 2.6,
        go: 5,
        stop: 4.2,
        surge: 1.8,
        bank: 1.2,
        sink: 0.0045,
        stride: { lift: 0.1, tolerance: 0.06, limit: 0.22, sway: 0.045, pace: 0.4, unwind: 4, soft: 0.06, stretch: 0.97, far: 0.95 },
      },
    },
    motion: 'a',
    strands: ['l', 'r'].flatMap(s =>
      [
        [1600, 60, 0.08],
        [1100, 48, 0.1],
        [700, 37, 0.14],
        [420, 28, 0.2],
      ].map(([stiffness, damping, limit], i): StrandSpec => [
        `antenna_0${i + 1}_${s}`,
        0.22,
        { stiffness, damping, limit, gravity: 0, posed: true, air: 0.05 },
      ]),
    ),
    limbs: [
      ['foot_l', 'ball_l', 0.04, 1.4],
      ['foot_r', 'ball_r', 0.04, 1.4],
      ['calf_l', 'foot_l', 0.05, 1],
      ['calf_r', 'foot_r', 0.05, 1],
      ['thigh_l', 'calf_l', 0.07, 0.8],
      ['thigh_r', 'calf_r', 0.07, 0.8],
      ['pelvis', 'abdomen_04', 0.1, 0.8],
      ['pelvis', 'spine_03', 0.1, 0.6],
    ],
    ragdoll: [
      { joint: 'pelvis', to: 'spine_01', r: 0.09, mass: 12 },
      { joint: 'spine_03', to: 'neck_01', r: 0.08, mass: 9, parent: 'pelvis', aim: [0.25, 0], swing: 0.65, twist: 0.45 },
      { joint: 'head', tip: [0, 0.02, 0.16], r: 0.08, mass: 3, parent: 'spine_03', aim: [-0.4, 0], swing: 0.8, twist: 0.6 },
      { joint: 'abdomen_02', to: 'abdomen_04', r: 0.07, mass: 5, parent: 'pelvis', swing: 0.4, twist: 0.2 },
      ...['l', 'r'].flatMap((s): RagdollPartSpec[] => [
        // Arms and legs fold the way they rest: raptorial arm, then a leg whose second joint points backwards.
        { joint: `upperarm_${s}`, to: `lowerarm_${s}`, r: 0.028, mass: 1.2, parent: 'spine_03', aim: [0.45, 0], swing: 0.9, twist: 0.8 },
        { joint: `lowerarm_${s}`, to: `hand_${s}`, r: 0.035, mass: 1.5, parent: `upperarm_${s}`, hinge: [0.8, 2.85] },
        { joint: `hand_${s}`, tip: [0, 0.4, 0], r: 0.035, mass: 1.5, parent: `lowerarm_${s}`, hinge: [0.35, 2.75] },
        { joint: `thigh_${s}`, to: `calf_${s}`, r: 0.055, mass: 4, parent: 'pelvis', aim: [-0.35, 0.15], swing: 1.15, twist: 0.75 },
        { joint: `calf_${s}`, to: `foot_${s}`, r: 0.04, mass: 4, parent: `thigh_${s}`, hinge: [0.25, 2.75] },
        { joint: `foot_${s}`, to: `ball_${s}`, r: 0.035, mass: 3, parent: `calf_${s}`, hinge: [0.2, 2.75] },
      ]),
    ],
  },
};
// Places a piece can be: socket, offset in metres, turn in degrees about X, Y, Z of the socket.
export const GEAR: Record<string, GearInfo> = {
  axe: {
    title: 'Ice axe',
    model: models.meridianAxe,
    hand: 'r',
    body: [0.03, 0.32, 0.12, 1.2],
    carry: [-0.3, -0.52, 0.8],
    held: { socket: 'socket_hand_r', at: [0, 0, 0], turn: [0, 90, 0] },
    stowed: { socket: 'socket_back', at: [-0.19, -0.37, -0.16], turn: [0, 180, 0] },
  },
  staff: {
    title: 'Walking staff',
    model: models.meridianStaff,
    hand: 'r',
    body: [0.03, 0.75, -0.25, 1.6],
    held: { socket: 'socket_hand_r', at: [-0.0042, -0.0062, 0.0492], turn: [12, 0, -4] },
    clipTurn: [2.1, 0, -9.3],
    stowed: { socket: 'socket_back', at: [-0.02, 0.1, -0.02], turn: [0, 0, 32] },
  },
  lantern: {
    title: 'Lantern',
    model: models.meridianLantern,
    hand: 'l',
    body: [0.065, 0.06, -0.13, 1.1],
    hangs: 0.17,
    held: { socket: 'socket_hand_l', at: [0, 0, 0.022], turn: [0, 0, 0] },
    stowed: { socket: 'socket_hip_l', at: [0.03, 0.02, 0], turn: [0, 0, 0] },
  },
};
