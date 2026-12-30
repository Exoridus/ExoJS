/* eslint-disable @typescript-eslint/prefer-for-of -- indexed loops are intentional for matched V8 kernel parity across object and typed-array layouts */
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';

import {
  collectProvenance,
  computeStats,
  mulberry32,
  runFreshProcessComparison,
  sampleAllocations,
  type TimingStats,
  writeJsonArtifact,
} from './harness.ts';

export type LayoutKind = 'obj-f64' | 'flat-obj-f64' | 'aos-f64' | 'soa-f64' | 'soa-f32' | 'mixed-soa' | 'aosoa-f64-4';

export const LAYOUT_KINDS: readonly LayoutKind[] = ['obj-f64', 'flat-obj-f64', 'aos-f64', 'soa-f64', 'soa-f32', 'mixed-soa', 'aosoa-f64-4'];

// --- Monomorphic JS Object representations ---
class Vec3 {
  public x = -0;
  public y = -0;
  public z = -0;

  public constructor(x = 0, y = 0, z = 0) {
    this.x = x;
    this.y = y;
    this.z = z;
  }
}

class Quat4 {
  public x = -0;
  public y = -0;
  public z = -0;
  public w = 1;
}

class NestedBody {
  public readonly pos = new Vec3();
  public readonly rot = new Quat4();
  public readonly lv = new Vec3();
  public readonly av = new Vec3();
  public readonly push = new Vec3();
  public readonly turn = new Vec3();
  public readonly invI = new Vec3(1, 1, 1);
  public readonly ax = new Vec3(1, 0, 0);
  public readonly ay = new Vec3(0, 1, 0);
  public readonly az = new Vec3(0, 0, 1);
  public invMass = 1;
  public sleeping = false;
  public id = 0;
}

class FlatBody {
  public px = -0;
  public py = -0;
  public pz = -0;
  public qx = -0;
  public qy = -0;
  public qz = -0;
  public qw = 1;
  public vx = -0;
  public vy = -0;
  public vz = -0;
  public wx = -0;
  public wy = -0;
  public wz = -0;
  public pushX = -0;
  public pushY = -0;
  public pushZ = -0;
  public turnX = -0;
  public turnY = -0;
  public turnZ = -0;
  public iix = 1;
  public iiy = 1;
  public iiz = 1;
  public axx = 1;
  public axy = -0;
  public axz = -0;
  public ayx = -0;
  public ayy = 1;
  public ayz = -0;
  public azx = -0;
  public azy = -0;
  public azz = 1;
  public invMass = 1;
  public sleeping = false;
  public id = 0;
}

class NestedContact {
  public a!: NestedBody;
  public b!: NestedBody;
  public readonly n = new Vec3(0, 1, 0);
  public readonly t = new Vec3(1, 0, 0);
  public readonly u = new Vec3(0, 0, 1);
  public readonly ra = new Vec3();
  public readonly rb = new Vec3();
  public readonly ja = new Vec3();
  public readonly jb = new Vec3();
  public readonly ia = new Vec3();
  public readonly ib = new Vec3();
  public readonly tia = new Vec3();
  public readonly tib = new Vec3();
  public readonly uia = new Vec3();
  public readonly uib = new Vec3();
  public massN = 1;
  public massT = 1;
  public massU = 1;
  public impN = -0;
  public impT = -0;
  public impU = -0;
  public bias = -0;
  public split = -0;
  public friction = 0.5;
}

class FlatContact {
  public a!: FlatBody;
  public b!: FlatBody;
  public nx = -0;
  public ny = 1;
  public nz = -0;
  public tx = 1;
  public ty = -0;
  public tz = -0;
  public ux = -0;
  public uy = -0;
  public uz = 1;
  public rax = -0;
  public ray = -0;
  public raz = -0;
  public rbx = -0;
  public rby = -0;
  public rbz = -0;
  public jax = -0;
  public jay = -0;
  public jaz = -0;
  public jbx = -0;
  public jby = -0;
  public jbz = -0;
  public iax = -0;
  public iay = -0;
  public iaz = -0;
  public ibx = -0;
  public iby = -0;
  public ibz = -0;
  public tiax = -0;
  public tiay = -0;
  public tiaz = -0;
  public tibx = -0;
  public tiby = -0;
  public tibz = -0;
  public uiax = -0;
  public uiay = -0;
  public uiaz = -0;
  public uibx = -0;
  public uiby = -0;
  public uibz = -0;
  public massN = 1;
  public massT = 1;
  public massU = 1;
  public impN = -0;
  public impT = -0;
  public impU = -0;
  public bias = -0;
  public split = -0;
  public friction = 0.5;
}

// Body AoS stride: 32 floats
// 0..2: p, 3..6: q, 7..9: v, 10..12: w, 13..15: push, 16..18: turn,
// 19..21: invI, 22..24: ax, 25..27: ay, 28..30: az, 31: invMass
const BODY_STRIDE = 32;

// Contact AoS stride: 48 floats
// 0..2: n, 3..5: t, 6..8: u, 9..11: ra, 12..14: rb,
// 15..17: ja, 18..20: jb, 21..23: ia, 24..26: ib,
// 27..29: tia, 30..32: tib, 33..35: uia, 36..38: uib,
// 39: massN, 40: massT, 41: massU, 42: impN, 43: impT, 44: impU, 45: bias, 46: split, 47: friction
const CONTACT_STRIDE = 48;

interface FixtureData {
  readonly nBodies: number;
  readonly nContacts: number;
  readonly pairASeq: Int32Array;
  readonly pairBSeq: Int32Array;
  readonly pairAIrreg: Int32Array;
  readonly pairBIrreg: Int32Array;
  readonly initPos: Float64Array;
  readonly initVel: Float64Array;
  readonly initAng: Float64Array;
  readonly initInvI: Float64Array;
  readonly initInvMass: Float64Array;
  readonly initNormals: Float64Array;
  readonly initArms: Float64Array;
  readonly initBias: Float64Array;
  readonly probeVecs: Float64Array;
  readonly awakeIndices: Int32Array;
  readonly sleepFlags: Uint8Array;
}

const buildFixture = (nBodies: number, nContacts: number, seed: number): FixtureData => {
  const rng = mulberry32(seed);
  const initPos = new Float64Array(nBodies * 3);
  const initVel = new Float64Array(nBodies * 3);
  const initAng = new Float64Array(nBodies * 3);
  const initInvI = new Float64Array(nBodies * 3);
  const initInvMass = new Float64Array(nBodies);
  const sleepFlags = new Uint8Array(nBodies);
  const awakeList: number[] = [];

  for (let i = 0; i < nBodies; i++) {
    initPos[i * 3] = (rng() - 0.5) * 40;
    initPos[i * 3 + 1] = rng() * 20;
    initPos[i * 3 + 2] = (rng() - 0.5) * 40;
    initVel[i * 3] = (rng() - 0.5) * 4;
    initVel[i * 3 + 1] = (rng() - 0.5) * 4;
    initVel[i * 3 + 2] = (rng() - 0.5) * 4;
    initAng[i * 3] = (rng() - 0.5) * 5;
    initAng[i * 3 + 1] = (rng() - 0.5) * 5;
    initAng[i * 3 + 2] = (rng() - 0.5) * 5;
    initInvI[i * 3] = 0.5 + rng() * 4;
    initInvI[i * 3 + 1] = 0.5 + rng() * 4;
    initInvI[i * 3 + 2] = 0.5 + rng() * 4;
    initInvMass[i] = i === 0 ? 0 : 0.2 + rng() * 2;
    const awake = i % 10 === 0;
    sleepFlags[i] = awake ? 0 : 1;

    if (awake) {
      awakeList.push(i);
    }
  }

  const pairASeq = new Int32Array(nContacts);
  const pairBSeq = new Int32Array(nContacts);
  const pairAIrreg = new Int32Array(nContacts);
  const pairBIrreg = new Int32Array(nContacts);
  const initNormals = new Float64Array(nContacts * 3);
  const initArms = new Float64Array(nContacts * 6);
  const initBias = new Float64Array(nContacts);
  const probeVecs = new Float64Array(nBodies * 3);

  for (let i = 0; i < nBodies; i++) {
    probeVecs[i * 3] = rng() - 0.5;
    probeVecs[i * 3 + 1] = rng() - 0.5;
    probeVecs[i * 3 + 2] = rng() - 0.5;
  }

  for (let c = 0; c < nContacts; c++) {
    const aSeq = c % (nBodies - 1);
    const bSeq = aSeq + 1;
    pairASeq[c] = aSeq;
    pairBSeq[c] = bSeq;

    const aIr = Math.floor(rng() * nBodies);
    let bIr = Math.floor(rng() * nBodies);

    if (bIr === aIr) {
      bIr = (aIr + 1) % nBodies;
    }

    pairAIrreg[c] = aIr;
    pairBIrreg[c] = bIr;

    const nx = rng() - 0.5;
    const ny = 0.5 + rng();
    const nz = rng() - 0.5;
    const inv = 1 / Math.hypot(nx, ny, nz);
    initNormals[c * 3] = nx * inv;
    initNormals[c * 3 + 1] = ny * inv;
    initNormals[c * 3 + 2] = nz * inv;

    for (let k = 0; k < 6; k++) {
      initArms[c * 6 + k] = (rng() - 0.5) * 0.8;
    }

    initBias[c] = c % 4 === 0 ? 0.15 : 0;
  }

  return {
    nBodies,
    nContacts,
    pairASeq,
    pairBSeq,
    pairAIrreg,
    pairBIrreg,
    initPos,
    initVel,
    initAng,
    initInvI,
    initInvMass,
    initNormals,
    initArms,
    initBias,
    probeVecs,
    awakeIndices: Int32Array.from(awakeList),
    sleepFlags,
  };
};

// --- Kernel runners per layout ---
interface LayoutHarness {
  readonly kind: LayoutKind;
  readonly runIntegrate: (h: number) => number;
  readonly runInverseInertia: () => number;
  readonly runPrepareContacts: (irregular: boolean) => number;
  readonly runSolveContacts: (iterations: number, irregular: boolean) => number;
  readonly runAwakeIteration: (compact: boolean) => number;
}

const createObjHarness = (fix: FixtureData): LayoutHarness => {
  const bodies: NestedBody[] = [];

  for (let i = 0; i < fix.nBodies; i++) {
    const b = new NestedBody();
    b.id = i;
    b.pos.x = fix.initPos[i * 3]!;
    b.pos.y = fix.initPos[i * 3 + 1]!;
    b.pos.z = fix.initPos[i * 3 + 2]!;
    b.lv.x = fix.initVel[i * 3]!;
    b.lv.y = fix.initVel[i * 3 + 1]!;
    b.lv.z = fix.initVel[i * 3 + 2]!;
    b.av.x = fix.initAng[i * 3]!;
    b.av.y = fix.initAng[i * 3 + 1]!;
    b.av.z = fix.initAng[i * 3 + 2]!;
    b.invI.x = fix.initInvI[i * 3]!;
    b.invI.y = fix.initInvI[i * 3 + 1]!;
    b.invI.z = fix.initInvI[i * 3 + 2]!;
    b.invMass = fix.initInvMass[i]!;
    b.sleeping = fix.sleepFlags[i] === 1;
    bodies.push(b);
  }

  const awakeBodies = Array.from(fix.awakeIndices, idx => bodies[idx]!);

  const makeContacts = (pA: Int32Array, pB: Int32Array) => {
    const arr: NestedContact[] = [];

    for (let c = 0; c < fix.nContacts; c++) {
      const ct = new NestedContact();
      ct.a = bodies[pA[c]!]!;
      ct.b = bodies[pB[c]!]!;
      ct.n.x = fix.initNormals[c * 3]!;
      ct.n.y = fix.initNormals[c * 3 + 1]!;
      ct.n.z = fix.initNormals[c * 3 + 2]!;
      const tx = Math.abs(ct.n.x) > 0.7 ? -ct.n.y : 0;
      const ty = Math.abs(ct.n.x) > 0.7 ? ct.n.x : -ct.n.z;
      const tz = Math.abs(ct.n.x) > 0.7 ? 0 : ct.n.y;
      const ti = 1 / Math.hypot(tx, ty, tz);
      ct.t.x = tx * ti;
      ct.t.y = ty * ti;
      ct.t.z = tz * ti;
      ct.u.x = ct.n.y * ct.t.z - ct.n.z * ct.t.y;
      ct.u.y = ct.n.z * ct.t.x - ct.n.x * ct.t.z;
      ct.u.z = ct.n.x * ct.t.y - ct.n.y * ct.t.x;
      ct.ra.x = fix.initArms[c * 6]!;
      ct.ra.y = fix.initArms[c * 6 + 1]!;
      ct.ra.z = fix.initArms[c * 6 + 2]!;
      ct.rb.x = fix.initArms[c * 6 + 3]!;
      ct.rb.y = fix.initArms[c * 6 + 4]!;
      ct.rb.z = fix.initArms[c * 6 + 5]!;
      ct.bias = fix.initBias[c]!;
      arr.push(ct);
    }

    return arr;
  };

  const contactsSeq = makeContacts(fix.pairASeq, fix.pairBSeq);
  const contactsIrreg = makeContacts(fix.pairAIrreg, fix.pairBIrreg);

  const prepareList = (list: NestedContact[]) => {
    let checksum = 0;

    for (let i = 0; i < list.length; i++) {
      const c = list[i]!;
      const a = c.a;
      const b = c.b;
      const n = c.n;
      const ra = c.ra;
      const rb = c.rb;
      // Normal row
      const jax = ra.y * n.z - ra.z * n.y;
      const jay = ra.z * n.x - ra.x * n.z;
      const jaz = ra.x * n.y - ra.y * n.x;
      c.ja.x = jax;
      c.ja.y = jay;
      c.ja.z = jaz;
      const ax0 = a.ax.x * jax + a.ax.y * jay + a.ax.z * jaz;
      const ay0 = a.ay.x * jax + a.ay.y * jay + a.ay.z * jaz;
      const az0 = a.az.x * jax + a.az.y * jay + a.az.z * jaz;
      const aix = ax0 * a.invI.x;
      const aiy = ay0 * a.invI.y;
      const aiz = az0 * a.invI.z;
      const iaMass = ax0 * aix + ay0 * aiy + az0 * aiz;
      c.ia.x = a.ax.x * aix + a.ay.x * aiy + a.az.x * aiz;
      c.ia.y = a.ax.y * aix + a.ay.y * aiy + a.az.y * aiz;
      c.ia.z = a.ax.z * aix + a.ay.z * aiy + a.az.z * aiz;

      const jbx = rb.y * n.z - rb.z * n.y;
      const jby = rb.z * n.x - rb.x * n.z;
      const jbz = rb.x * n.y - rb.y * n.x;
      c.jb.x = jbx;
      c.jb.y = jby;
      c.jb.z = jbz;
      const bx0 = b.ax.x * jbx + b.ax.y * jby + b.ax.z * jbz;
      const by0 = b.ay.x * jbx + b.ay.y * jby + b.ay.z * jbz;
      const bz0 = b.az.x * jbx + b.az.y * jby + b.az.z * jbz;
      const bix = bx0 * b.invI.x;
      const biy = by0 * b.invI.y;
      const biz = bz0 * b.invI.z;
      const ibMass = bx0 * bix + by0 * biy + bz0 * biz;
      c.ib.x = b.ax.x * bix + b.ay.x * biy + b.az.x * biz;
      c.ib.y = b.ax.y * bix + b.ay.y * biy + b.az.y * biz;
      c.ib.z = b.ax.z * bix + b.ay.z * biy + b.az.z * biz;

      c.massN = 1 / (a.invMass + b.invMass + iaMass + ibMass);
      c.massT = c.massN * 0.9;
      c.massU = c.massN * 0.9;
      c.tia.x = c.ia.x * 0.5;
      c.tia.y = c.ia.y * 0.5;
      c.tia.z = c.ia.z * 0.5;
      c.tib.x = c.ib.x * 0.5;
      c.tib.y = c.ib.y * 0.5;
      c.tib.z = c.ib.z * 0.5;
      c.uia.x = c.ia.x * 0.5;
      c.uia.y = c.ia.y * 0.5;
      c.uia.z = c.ia.z * 0.5;
      c.uib.x = c.ib.x * 0.5;
      c.uib.y = c.ib.y * 0.5;
      c.uib.z = c.ib.z * 0.5;
      c.impN = 0;
      c.impT = 0;
      c.impU = 0;
      c.split = 0;
      checksum += c.massN;
    }

    return checksum;
  };

  prepareList(contactsSeq);
  prepareList(contactsIrreg);

  return {
    kind: 'obj-f64',
    runIntegrate: h => {
      let sum = 0;

      for (let i = 0; i < bodies.length; i++) {
        const b = bodies[i]!;

        if (!b.invMass) {
          continue;
        }

        b.lv.y -= 9.81 * h;
        const wx = b.av.x + b.turn.x;
        const wy = b.av.y + b.turn.y;
        const wz = b.av.z + b.turn.z;
        const l = Math.sqrt(wx * wx + wy * wy + wz * wz);

        if (l > 0) {
          const half = 0.5 * h * l;
          const k = Math.sin(half) / l;
          const cw = Math.cos(half);
          const q = b.rot;
          const qx = q.x;
          const qy = q.y;
          const qz = q.z;
          const qw = q.w;
          const nx = cw * qx + k * (qw * wx + wy * qz - wz * qy);
          const ny = cw * qy + k * (qw * wy + wz * qx - wx * qz);
          const nz = cw * qz + k * (qw * wz + wx * qy - wy * qx);
          const nw = cw * qw - k * (qx * wx + qy * wy + qz * wz);
          const inv = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz + nw * nw);
          q.x = nx * inv;
          q.y = ny * inv;
          q.z = nz * inv;
          q.w = nw * inv;
          // Refresh axes
          const x2 = q.x + q.x;
          const y2 = q.y + q.y;
          const z2 = q.z + q.z;
          const xx = q.x * x2;
          const xy = q.x * y2;
          const xz = q.x * z2;
          const yy = q.y * y2;
          const yz = q.y * z2;
          const zz = q.z * z2;
          const wx2 = q.w * x2;
          const wy2 = q.w * y2;
          const wz2 = q.w * z2;
          b.ax.x = 1 - (yy + zz);
          b.ax.y = xy + wz2;
          b.ax.z = xz - wy2;
          b.ay.x = xy - wz2;
          b.ay.y = 1 - (xx + zz);
          b.ay.z = yz + wx2;
          b.az.x = xz + wy2;
          b.az.y = yz - wx2;
          b.az.z = 1 - (xx + yy);
        }

        b.pos.x += (b.lv.x + b.push.x) * h;
        b.pos.y += (b.lv.y + b.push.y) * h;
        b.pos.z += (b.lv.z + b.push.z) * h;
        b.push.x = b.push.y = b.push.z = 0;
        b.turn.x = b.turn.y = b.turn.z = 0;
        sum += b.pos.y;
      }

      return sum;
    },
    runInverseInertia: () => {
      let sum = 0;
      const pv = fix.probeVecs;

      for (let i = 0; i < bodies.length; i++) {
        const b = bodies[i]!;
        const vx = pv[i * 3]!;
        const vy = pv[i * 3 + 1]!;
        const vz = pv[i * 3 + 2]!;
        const x = b.ax.x * vx + b.ax.y * vy + b.ax.z * vz;
        const y = b.ay.x * vx + b.ay.y * vy + b.ay.z * vz;
        const z = b.az.x * vx + b.az.y * vy + b.az.z * vz;
        const ix = x * b.invI.x;
        const iy = y * b.invI.y;
        const iz = z * b.invI.z;
        const qf = x * ix + y * iy + z * iz;
        const rx = b.ax.x * ix + b.ay.x * iy + b.az.x * iz;
        const ry = b.ax.y * ix + b.ay.y * iy + b.az.y * iz;
        const rz = b.ax.z * ix + b.ay.z * iy + b.az.z * iz;
        sum += qf + rx + ry + rz;
      }

      return sum;
    },
    runPrepareContacts: irregular => prepareList(irregular ? contactsIrreg : contactsSeq),
    runSolveContacts: (iterations, irregular) => {
      const list = irregular ? contactsIrreg : contactsSeq;
      let checksum = 0;

      for (let it = 0; it < iterations; it++) {
        for (let i = 0; i < list.length; i++) {
          const c = list[i]!;
          const a = c.a;
          const b = c.b;
          const n = c.n;
          const al = a.lv;
          const bl = b.lv;
          const av = a.av;
          const bv = b.av;
          const vn =
            n.x * (bl.x - al.x) +
            n.y * (bl.y - al.y) +
            n.z * (bl.z - al.z) +
            (c.jb.x * bv.x + c.jb.y * bv.y + c.jb.z * bv.z) -
            (c.ja.x * av.x + c.ja.y * av.y + c.ja.z * av.z);
          const nextN = Math.max(0, c.impN - c.massN * vn);
          const dN = nextN - c.impN;
          c.impN = nextN;

          if (dN !== 0) {
            const da = a.invMass * dN;
            const db = b.invMass * dN;
            al.x -= n.x * da;
            al.y -= n.y * da;
            al.z -= n.z * da;
            bl.x += n.x * db;
            bl.y += n.y * db;
            bl.z += n.z * db;
            av.x -= c.ia.x * dN;
            av.y -= c.ia.y * dN;
            av.z -= c.ia.z * dN;
            bv.x += c.ib.x * dN;
            bv.y += c.ib.y * dN;
            bv.z += c.ib.z * dN;
          }

          const ra = c.ra;
          const rb = c.rb;
          const vx = bl.x - al.x + (bv.y * rb.z - bv.z * rb.y) - (av.y * ra.z - av.z * ra.y);
          const vy = bl.y - al.y + (bv.z * rb.x - bv.x * rb.z) - (av.z * ra.x - av.x * ra.z);
          const vz = bl.z - al.z + (bv.x * rb.y - bv.y * rb.x) - (av.x * ra.y - av.y * ra.x);
          const tx = c.impT - c.massT * (c.t.x * vx + c.t.y * vy + c.t.z * vz);
          const ty = c.impU - c.massU * (c.u.x * vx + c.u.y * vy + c.u.z * vz);
          const cap = nextN * c.friction;
          const len = tx * tx + ty * ty;
          const sc = len > cap * cap ? cap / Math.sqrt(len) : 1;
          const nT = tx * sc;
          const nU = ty * sc;
          const dT = nT - c.impT;
          const dU = nU - c.impU;
          c.impT = nT;
          c.impU = nU;

          if (dT !== 0) {
            const da = a.invMass * dT;
            const db = b.invMass * dT;
            al.x -= c.t.x * da;
            al.y -= c.t.y * da;
            al.z -= c.t.z * da;
            bl.x += c.t.x * db;
            bl.y += c.t.y * db;
            bl.z += c.t.z * db;
            av.x -= c.tia.x * dT;
            av.y -= c.tia.y * dT;
            av.z -= c.tia.z * dT;
            bv.x += c.tib.x * dT;
            bv.y += c.tib.y * dT;
            bv.z += c.tib.z * dT;
          }

          if (dU !== 0) {
            const da = a.invMass * dU;
            const db = b.invMass * dU;
            al.x -= c.u.x * da;
            al.y -= c.u.y * da;
            al.z -= c.u.z * da;
            bl.x += c.u.x * db;
            bl.y += c.u.y * db;
            bl.z += c.u.z * db;
            av.x -= c.uia.x * dU;
            av.y -= c.uia.y * dU;
            av.z -= c.uia.z * dU;
            bv.x += c.uib.x * dU;
            bv.y += c.uib.y * dU;
            bv.z += c.uib.z * dU;
          }

          if (c.bias || c.split) {
            const ps =
              n.x * (b.push.x - a.push.x) +
              n.y * (b.push.y - a.push.y) +
              n.z * (b.push.z - a.push.z) +
              (c.jb.x * b.turn.x + c.jb.y * b.turn.y + c.jb.z * b.turn.z) -
              (c.ja.x * a.turn.x + c.ja.y * a.turn.y + c.ja.z * a.turn.z);
            const ds = Math.max(-c.split, (c.bias - ps) * c.massN);
            c.split += ds;
            a.push.x -= n.x * a.invMass * ds;
            a.push.y -= n.y * a.invMass * ds;
            a.push.z -= n.z * a.invMass * ds;
            b.push.x += n.x * b.invMass * ds;
            b.push.y += n.y * b.invMass * ds;
            b.push.z += n.z * b.invMass * ds;
            a.turn.x -= c.ia.x * ds;
            a.turn.y -= c.ia.y * ds;
            a.turn.z -= c.ia.z * ds;
            b.turn.x += c.ib.x * ds;
            b.turn.y += c.ib.y * ds;
            b.turn.z += c.ib.z * ds;
          }

          checksum += nextN;
        }
      }

      return checksum;
    },
    runAwakeIteration: compact => {
      let sum = 0;

      if (compact) {
        for (let i = 0; i < awakeBodies.length; i++) {
          const b = awakeBodies[i]!;
          b.lv.y -= 9.81 * (1 / 240);
          b.pos.x += b.lv.x * (1 / 240);
          b.pos.y += b.lv.y * (1 / 240);
          b.pos.z += b.lv.z * (1 / 240);
          sum += b.pos.y;
        }
      } else {
        for (let i = 0; i < bodies.length; i++) {
          const b = bodies[i]!;

          if (b.sleeping) {
            continue;
          }

          b.lv.y -= 9.81 * (1 / 240);
          b.pos.x += b.lv.x * (1 / 240);
          b.pos.y += b.lv.y * (1 / 240);
          b.pos.z += b.lv.z * (1 / 240);
          sum += b.pos.y;
        }
      }

      return sum;
    },
  };
};

const createFlatObjHarness = (fix: FixtureData): LayoutHarness => {
  const bodies: FlatBody[] = [];

  for (let i = 0; i < fix.nBodies; i++) {
    const b = new FlatBody();
    b.id = i;
    b.px = fix.initPos[i * 3]!;
    b.py = fix.initPos[i * 3 + 1]!;
    b.pz = fix.initPos[i * 3 + 2]!;
    b.vx = fix.initVel[i * 3]!;
    b.vy = fix.initVel[i * 3 + 1]!;
    b.vz = fix.initVel[i * 3 + 2]!;
    b.wx = fix.initAng[i * 3]!;
    b.wy = fix.initAng[i * 3 + 1]!;
    b.wz = fix.initAng[i * 3 + 2]!;
    b.iix = fix.initInvI[i * 3]!;
    b.iiy = fix.initInvI[i * 3 + 1]!;
    b.iiz = fix.initInvI[i * 3 + 2]!;
    b.invMass = fix.initInvMass[i]!;
    b.sleeping = fix.sleepFlags[i] === 1;
    bodies.push(b);
  }

  const awakeBodies = Array.from(fix.awakeIndices, idx => bodies[idx]!);

  const makeContacts = (pA: Int32Array, pB: Int32Array) => {
    const arr: FlatContact[] = [];

    for (let c = 0; c < fix.nContacts; c++) {
      const ct = new FlatContact();
      ct.a = bodies[pA[c]!]!;
      ct.b = bodies[pB[c]!]!;
      ct.nx = fix.initNormals[c * 3]!;
      ct.ny = fix.initNormals[c * 3 + 1]!;
      ct.nz = fix.initNormals[c * 3 + 2]!;
      const tx = Math.abs(ct.nx) > 0.7 ? -ct.ny : 0;
      const ty = Math.abs(ct.nx) > 0.7 ? ct.nx : -ct.nz;
      const tz = Math.abs(ct.nx) > 0.7 ? 0 : ct.ny;
      const ti = 1 / Math.hypot(tx, ty, tz);
      ct.tx = tx * ti;
      ct.ty = ty * ti;
      ct.tz = tz * ti;
      ct.ux = ct.ny * ct.tz - ct.nz * ct.ty;
      ct.uy = ct.nz * ct.tx - ct.nx * ct.tz;
      ct.uz = ct.nx * ct.ty - ct.ny * ct.tx;
      ct.rax = fix.initArms[c * 6]!;
      ct.ray = fix.initArms[c * 6 + 1]!;
      ct.raz = fix.initArms[c * 6 + 2]!;
      ct.rbx = fix.initArms[c * 6 + 3]!;
      ct.rby = fix.initArms[c * 6 + 4]!;
      ct.rbz = fix.initArms[c * 6 + 5]!;
      ct.bias = fix.initBias[c]!;
      arr.push(ct);
    }

    return arr;
  };

  const contactsSeq = makeContacts(fix.pairASeq, fix.pairBSeq);
  const contactsIrreg = makeContacts(fix.pairAIrreg, fix.pairBIrreg);

  const prepareList = (list: FlatContact[]) => {
    let checksum = 0;

    for (let i = 0; i < list.length; i++) {
      const c = list[i]!;
      const a = c.a;
      const b = c.b;
      const jax = c.ray * c.nz - c.raz * c.ny;
      const jay = c.raz * c.nx - c.rax * c.nz;
      const jaz = c.rax * c.ny - c.ray * c.nx;
      c.jax = jax;
      c.jay = jay;
      c.jaz = jaz;
      const ax0 = a.axx * jax + a.axy * jay + a.axz * jaz;
      const ay0 = a.ayx * jax + a.ayy * jay + a.ayz * jaz;
      const az0 = a.azx * jax + a.azy * jay + a.azz * jaz;
      const aix = ax0 * a.iix;
      const aiy = ay0 * a.iiy;
      const aiz = az0 * a.iiz;
      const iaMass = ax0 * aix + ay0 * aiy + az0 * aiz;
      c.iax = a.axx * aix + a.ayx * aiy + a.azx * aiz;
      c.iay = a.axy * aix + a.ayy * aiy + a.azy * aiz;
      c.iaz = a.axz * aix + a.ayz * aiy + a.azz * aiz;

      const jbx = c.rby * c.nz - c.rbz * c.ny;
      const jby = c.rbz * c.nx - c.rbx * c.nz;
      const jbz = c.rbx * c.ny - c.rby * c.nx;
      c.jbx = jbx;
      c.jby = jby;
      c.jbz = jbz;
      const bx0 = b.axx * jbx + b.axy * jby + b.axz * jbz;
      const by0 = b.ayx * jbx + b.ayy * jby + b.ayz * jbz;
      const bz0 = b.azx * jbx + b.azy * jby + b.azz * jbz;
      const bix = bx0 * b.iix;
      const biy = by0 * b.iiy;
      const biz = bz0 * b.iiz;
      const ibMass = bx0 * bix + by0 * biy + bz0 * biz;
      c.ibx = b.axx * bix + b.ayx * biy + b.azx * biz;
      c.iby = b.axy * bix + b.ayy * biy + b.azy * biz;
      c.ibz = b.axz * bix + b.ayz * biy + b.azz * biz;

      c.massN = 1 / (a.invMass + b.invMass + iaMass + ibMass);
      c.massT = c.massN * 0.9;
      c.massU = c.massN * 0.9;
      c.tiax = c.iax * 0.5;
      c.tiay = c.iay * 0.5;
      c.tiaz = c.iaz * 0.5;
      c.tibx = c.ibx * 0.5;
      c.tiby = c.iby * 0.5;
      c.tibz = c.ibz * 0.5;
      c.uiax = c.iax * 0.5;
      c.uiay = c.iay * 0.5;
      c.uiaz = c.iaz * 0.5;
      c.uibx = c.ibx * 0.5;
      c.uiby = c.iby * 0.5;
      c.uibz = c.ibz * 0.5;
      c.impN = 0;
      c.impT = 0;
      c.impU = 0;
      c.split = 0;
      checksum += c.massN;
    }

    return checksum;
  };

  prepareList(contactsSeq);
  prepareList(contactsIrreg);

  return {
    kind: 'flat-obj-f64',
    runIntegrate: h => {
      let sum = 0;

      for (let i = 0; i < bodies.length; i++) {
        const b = bodies[i]!;

        if (!b.invMass) {
          continue;
        }

        b.vy -= 9.81 * h;
        const wx = b.wx + b.turnX;
        const wy = b.wy + b.turnY;
        const wz = b.wz + b.turnZ;
        const l = Math.sqrt(wx * wx + wy * wy + wz * wz);

        if (l > 0) {
          const half = 0.5 * h * l;
          const k = Math.sin(half) / l;
          const cw = Math.cos(half);
          const qx = b.qx;
          const qy = b.qy;
          const qz = b.qz;
          const qw = b.qw;
          const nx = cw * qx + k * (qw * wx + wy * qz - wz * qy);
          const ny = cw * qy + k * (qw * wy + wz * qx - wx * qz);
          const nz = cw * qz + k * (qw * wz + wx * qy - wy * qx);
          const nw = cw * qw - k * (qx * wx + qy * wy + qz * wz);
          const inv = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz + nw * nw);
          b.qx = nx * inv;
          b.qy = ny * inv;
          b.qz = nz * inv;
          b.qw = nw * inv;
          const x2 = b.qx + b.qx;
          const y2 = b.qy + b.qy;
          const z2 = b.qz + b.qz;
          const xx = b.qx * x2;
          const xy = b.qx * y2;
          const xz = b.qx * z2;
          const yy = b.qy * y2;
          const yz = b.qy * z2;
          const zz = b.qz * z2;
          const wx2 = b.qw * x2;
          const wy2 = b.qw * y2;
          const wz2 = b.qw * z2;
          b.axx = 1 - (yy + zz);
          b.axy = xy + wz2;
          b.axz = xz - wy2;
          b.ayx = xy - wz2;
          b.ayy = 1 - (xx + zz);
          b.ayz = yz + wx2;
          b.azx = xz + wy2;
          b.azy = yz - wx2;
          b.azz = 1 - (xx + yy);
        }

        b.px += (b.vx + b.pushX) * h;
        b.py += (b.vy + b.pushY) * h;
        b.pz += (b.vz + b.pushZ) * h;
        b.pushX = b.pushY = b.pushZ = 0;
        b.turnX = b.turnY = b.turnZ = 0;
        sum += b.py;
      }

      return sum;
    },
    runInverseInertia: () => {
      let sum = 0;
      const pv = fix.probeVecs;

      for (let i = 0; i < bodies.length; i++) {
        const b = bodies[i]!;
        const vx = pv[i * 3]!;
        const vy = pv[i * 3 + 1]!;
        const vz = pv[i * 3 + 2]!;
        const x = b.axx * vx + b.axy * vy + b.axz * vz;
        const y = b.ayx * vx + b.ayy * vy + b.ayz * vz;
        const z = b.azx * vx + b.azy * vy + b.azz * vz;
        const ix = x * b.iix;
        const iy = y * b.iiy;
        const iz = z * b.iiz;
        const qf = x * ix + y * iy + z * iz;
        const rx = b.axx * ix + b.ayx * iy + b.azx * iz;
        const ry = b.axy * ix + b.ayy * iy + b.azy * iz;
        const rz = b.axz * ix + b.ayz * iy + b.azz * iz;
        sum += qf + rx + ry + rz;
      }

      return sum;
    },
    runPrepareContacts: irregular => prepareList(irregular ? contactsIrreg : contactsSeq),
    runSolveContacts: (iterations, irregular) => {
      const list = irregular ? contactsIrreg : contactsSeq;
      let checksum = 0;

      for (let it = 0; it < iterations; it++) {
        for (let i = 0; i < list.length; i++) {
          const c = list[i]!;
          const a = c.a;
          const b = c.b;
          const vn =
            c.nx * (b.vx - a.vx) +
            c.ny * (b.vy - a.vy) +
            c.nz * (b.vz - a.vz) +
            (c.jbx * b.wx + c.jby * b.wy + c.jbz * b.wz) -
            (c.jax * a.wx + c.jay * a.wy + c.jaz * a.wz);
          const nextN = Math.max(0, c.impN - c.massN * vn);
          const dN = nextN - c.impN;
          c.impN = nextN;

          if (dN !== 0) {
            const da = a.invMass * dN;
            const db = b.invMass * dN;
            a.vx -= c.nx * da;
            a.vy -= c.ny * da;
            a.vz -= c.nz * da;
            b.vx += c.nx * db;
            b.vy += c.ny * db;
            b.vz += c.nz * db;
            a.wx -= c.iax * dN;
            a.wy -= c.iay * dN;
            a.wz -= c.iaz * dN;
            b.wx += c.ibx * dN;
            b.wy += c.iby * dN;
            b.wz += c.ibz * dN;
          }

          const vx = b.vx - a.vx + (b.wy * c.rbz - b.wz * c.rby) - (a.wy * c.raz - a.wz * c.ray);
          const vy = b.vy - a.vy + (b.wz * c.rbx - b.wx * c.rbz) - (a.wz * c.rax - a.wx * c.raz);
          const vz = b.vz - a.vz + (b.wx * c.rby - b.wy * c.rbx) - (a.wx * c.ray - a.wy * c.rax);
          const tx = c.impT - c.massT * (c.tx * vx + c.ty * vy + c.tz * vz);
          const ty = c.impU - c.massU * (c.ux * vx + c.uy * vy + c.uz * vz);
          const cap = nextN * c.friction;
          const len = tx * tx + ty * ty;
          const sc = len > cap * cap ? cap / Math.sqrt(len) : 1;
          const nT = tx * sc;
          const nU = ty * sc;
          const dT = nT - c.impT;
          const dU = nU - c.impU;
          c.impT = nT;
          c.impU = nU;

          if (dT !== 0) {
            const da = a.invMass * dT;
            const db = b.invMass * dT;
            a.vx -= c.tx * da;
            a.vy -= c.ty * da;
            a.vz -= c.tz * da;
            b.vx += c.tx * db;
            b.vy += c.ty * db;
            b.vz += c.tz * db;
            a.wx -= c.tiax * dT;
            a.wy -= c.tiay * dT;
            a.wz -= c.tiaz * dT;
            b.wx += c.tibx * dT;
            b.wy += c.tiby * dT;
            b.wz += c.tibz * dT;
          }

          if (dU !== 0) {
            const da = a.invMass * dU;
            const db = b.invMass * dU;
            a.vx -= c.ux * da;
            a.vy -= c.uy * da;
            a.vz -= c.uz * da;
            b.vx += c.ux * db;
            b.vy += c.uy * db;
            b.vz += c.uz * db;
            a.wx -= c.uiax * dU;
            a.wy -= c.uiay * dU;
            a.wz -= c.uiaz * dU;
            b.wx += c.uibx * dU;
            b.wy += c.uiby * dU;
            b.wz += c.uibz * dU;
          }

          if (c.bias || c.split) {
            const ps =
              c.nx * (b.pushX - a.pushX) +
              c.ny * (b.pushY - a.pushY) +
              c.nz * (b.pushZ - a.pushZ) +
              (c.jbx * b.turnX + c.jby * b.turnY + c.jbz * b.turnZ) -
              (c.jax * a.turnX + c.jay * a.turnY + c.jaz * a.turnZ);
            const ds = Math.max(-c.split, (c.bias - ps) * c.massN);
            c.split += ds;
            a.pushX -= c.nx * a.invMass * ds;
            a.pushY -= c.ny * a.invMass * ds;
            a.pushZ -= c.nz * a.invMass * ds;
            b.pushX += c.nx * b.invMass * ds;
            b.pushY += c.ny * b.invMass * ds;
            b.pushZ += c.nz * b.invMass * ds;
            a.turnX -= c.iax * ds;
            a.turnY -= c.iay * ds;
            a.turnZ -= c.iaz * ds;
            b.turnX += c.ibx * ds;
            b.turnY += c.iby * ds;
            b.turnZ += c.ibz * ds;
          }

          checksum += nextN;
        }
      }

      return checksum;
    },
    runAwakeIteration: compact => {
      let sum = 0;

      if (compact) {
        for (let i = 0; i < awakeBodies.length; i++) {
          const b = awakeBodies[i]!;
          b.vy -= 9.81 * (1 / 240);
          b.px += b.vx * (1 / 240);
          b.py += b.vy * (1 / 240);
          b.pz += b.vz * (1 / 240);
          sum += b.py;
        }
      } else {
        for (let i = 0; i < bodies.length; i++) {
          const b = bodies[i]!;

          if (b.sleeping) {
            continue;
          }

          b.vy -= 9.81 * (1 / 240);
          b.px += b.vx * (1 / 240);
          b.py += b.vy * (1 / 240);
          b.pz += b.vz * (1 / 240);
          sum += b.py;
        }
      }

      return sum;
    },
  };
};

const createAosF64Harness = (fix: FixtureData): LayoutHarness => {
  const nB = fix.nBodies;
  const nC = fix.nContacts;
  const B = new Float64Array(nB * BODY_STRIDE);

  for (let i = 0; i < nB; i++) {
    const o = i * BODY_STRIDE;
    B[o + 0] = fix.initPos[i * 3]!;
    B[o + 1] = fix.initPos[i * 3 + 1]!;
    B[o + 2] = fix.initPos[i * 3 + 2]!;
    B[o + 6] = 1;
    B[o + 7] = fix.initVel[i * 3]!;
    B[o + 8] = fix.initVel[i * 3 + 1]!;
    B[o + 9] = fix.initVel[i * 3 + 2]!;
    B[o + 10] = fix.initAng[i * 3]!;
    B[o + 11] = fix.initAng[i * 3 + 1]!;
    B[o + 12] = fix.initAng[i * 3 + 2]!;
    B[o + 19] = fix.initInvI[i * 3]!;
    B[o + 20] = fix.initInvI[i * 3 + 1]!;
    B[o + 21] = fix.initInvI[i * 3 + 2]!;
    B[o + 22] = 1;
    B[o + 26] = 1;
    B[o + 30] = 1;
    B[o + 31] = fix.initInvMass[i]!;
  }

  const makeC = () => {
    const C = new Float64Array(nC * CONTACT_STRIDE);

    for (let c = 0; c < nC; c++) {
      const o = c * CONTACT_STRIDE;
      const nx = fix.initNormals[c * 3]!;
      const ny = fix.initNormals[c * 3 + 1]!;
      const nz = fix.initNormals[c * 3 + 2]!;
      C[o + 0] = nx;
      C[o + 1] = ny;
      C[o + 2] = nz;
      const tx = Math.abs(nx) > 0.7 ? -ny : 0;
      const ty = Math.abs(nx) > 0.7 ? nx : -nz;
      const tz = Math.abs(nx) > 0.7 ? 0 : ny;
      const ti = 1 / Math.hypot(tx, ty, tz);
      C[o + 3] = tx * ti;
      C[o + 4] = ty * ti;
      C[o + 5] = tz * ti;
      C[o + 6] = ny * C[o + 5]! - nz * C[o + 4]!;
      C[o + 7] = nz * C[o + 3]! - nx * C[o + 5]!;
      C[o + 8] = nx * C[o + 4]! - ny * C[o + 3]!;
      C[o + 9] = fix.initArms[c * 6]!;
      C[o + 10] = fix.initArms[c * 6 + 1]!;
      C[o + 11] = fix.initArms[c * 6 + 2]!;
      C[o + 12] = fix.initArms[c * 6 + 3]!;
      C[o + 13] = fix.initArms[c * 6 + 4]!;
      C[o + 14] = fix.initArms[c * 6 + 5]!;
      C[o + 45] = fix.initBias[c]!;
      C[o + 47] = 0.5;
    }

    return C;
  };

  const CSeq = makeC();
  const CIrreg = makeC();

  const prepare = (C: Float64Array, pA: Int32Array, pB: Int32Array) => {
    let checksum = 0;

    for (let c = 0; c < nC; c++) {
      const o = c * CONTACT_STRIDE;
      const a = pA[c]! * BODY_STRIDE;
      const b = pB[c]! * BODY_STRIDE;
      const nx = C[o + 0]!;
      const ny = C[o + 1]!;
      const nz = C[o + 2]!;
      const jax = C[o + 10]! * nz - C[o + 11]! * ny;
      const jay = C[o + 11]! * nx - C[o + 9]! * nz;
      const jaz = C[o + 9]! * ny - C[o + 10]! * nx;
      C[o + 15] = jax;
      C[o + 16] = jay;
      C[o + 17] = jaz;
      const ax0 = B[a + 22]! * jax + B[a + 23]! * jay + B[a + 24]! * jaz;
      const ay0 = B[a + 25]! * jax + B[a + 26]! * jay + B[a + 27]! * jaz;
      const az0 = B[a + 28]! * jax + B[a + 29]! * jay + B[a + 30]! * jaz;
      const aix = ax0 * B[a + 19]!;
      const aiy = ay0 * B[a + 20]!;
      const aiz = az0 * B[a + 21]!;
      const iaMass = ax0 * aix + ay0 * aiy + az0 * aiz;
      const iax = B[a + 22]! * aix + B[a + 25]! * aiy + B[a + 28]! * aiz;
      const iay = B[a + 23]! * aix + B[a + 26]! * aiy + B[a + 29]! * aiz;
      const iaz = B[a + 24]! * aix + B[a + 27]! * aiy + B[a + 30]! * aiz;
      C[o + 21] = iax;
      C[o + 22] = iay;
      C[o + 23] = iaz;

      const jbx = C[o + 13]! * nz - C[o + 14]! * ny;
      const jby = C[o + 14]! * nx - C[o + 12]! * nz;
      const jbz = C[o + 12]! * ny - C[o + 13]! * nx;
      C[o + 18] = jbx;
      C[o + 19] = jby;
      C[o + 20] = jbz;
      const bx0 = B[b + 22]! * jbx + B[b + 23]! * jby + B[b + 24]! * jbz;
      const by0 = B[b + 25]! * jbx + B[b + 26]! * jby + B[b + 27]! * jbz;
      const bz0 = B[b + 28]! * jbx + B[b + 29]! * jby + B[b + 30]! * jbz;
      const bix = bx0 * B[b + 19]!;
      const biy = by0 * B[b + 20]!;
      const biz = bz0 * B[b + 21]!;
      const ibMass = bx0 * bix + by0 * biy + bz0 * biz;
      const ibx = B[b + 22]! * bix + B[b + 25]! * biy + B[b + 28]! * biz;
      const iby = B[b + 23]! * bix + B[b + 26]! * biy + B[b + 29]! * biz;
      const ibz = B[b + 24]! * bix + B[b + 27]! * biy + B[b + 30]! * biz;
      C[o + 24] = ibx;
      C[o + 25] = iby;
      C[o + 26] = ibz;

      const mN = 1 / (B[a + 31]! + B[b + 31]! + iaMass + ibMass);
      C[o + 39] = mN;
      C[o + 40] = mN * 0.9;
      C[o + 41] = mN * 0.9;
      C[o + 27] = iax * 0.5;
      C[o + 28] = iay * 0.5;
      C[o + 29] = iaz * 0.5;
      C[o + 30] = ibx * 0.5;
      C[o + 31] = iby * 0.5;
      C[o + 32] = ibz * 0.5;
      C[o + 33] = iax * 0.5;
      C[o + 34] = iay * 0.5;
      C[o + 35] = iaz * 0.5;
      C[o + 36] = ibx * 0.5;
      C[o + 37] = iby * 0.5;
      C[o + 38] = ibz * 0.5;
      C[o + 42] = 0;
      C[o + 43] = 0;
      C[o + 44] = 0;
      C[o + 46] = 0;
      checksum += mN;
    }

    return checksum;
  };

  prepare(CSeq, fix.pairASeq, fix.pairBSeq);
  prepare(CIrreg, fix.pairAIrreg, fix.pairBIrreg);

  return {
    kind: 'aos-f64',
    runIntegrate: h => {
      let sum = 0;

      for (let i = 0; i < nB; i++) {
        const o = i * BODY_STRIDE;

        if (!B[o + 31]!) {
          continue;
        }

        B[o + 8]! -= 9.81 * h;
        const wx = B[o + 10]! + B[o + 16]!;
        const wy = B[o + 11]! + B[o + 17]!;
        const wz = B[o + 12]! + B[o + 18]!;
        const l = Math.sqrt(wx * wx + wy * wy + wz * wz);

        if (l > 0) {
          const half = 0.5 * h * l;
          const k = Math.sin(half) / l;
          const cw = Math.cos(half);
          const qx = B[o + 3]!;
          const qy = B[o + 4]!;
          const qz = B[o + 5]!;
          const qw = B[o + 6]!;
          const nx = cw * qx + k * (qw * wx + wy * qz - wz * qy);
          const ny = cw * qy + k * (qw * wy + wz * qx - wx * qz);
          const nz = cw * qz + k * (qw * wz + wx * qy - wy * qx);
          const nw = cw * qw - k * (qx * wx + qy * wy + qz * wz);
          const inv = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz + nw * nw);
          const rqx = nx * inv;
          const rqy = ny * inv;
          const rqz = nz * inv;
          const rqw = nw * inv;
          B[o + 3] = rqx;
          B[o + 4] = rqy;
          B[o + 5] = rqz;
          B[o + 6] = rqw;
          const x2 = rqx + rqx;
          const y2 = rqy + rqy;
          const z2 = rqz + rqz;
          const xx = rqx * x2;
          const xy = rqx * y2;
          const xz = rqx * z2;
          const yy = rqy * y2;
          const yz = rqy * z2;
          const zz = rqz * z2;
          const wx2 = rqw * x2;
          const wy2 = rqw * y2;
          const wz2 = rqw * z2;
          B[o + 22] = 1 - (yy + zz);
          B[o + 23] = xy + wz2;
          B[o + 24] = xz - wy2;
          B[o + 25] = xy - wz2;
          B[o + 26] = 1 - (xx + zz);
          B[o + 27] = yz + wx2;
          B[o + 28] = xz + wy2;
          B[o + 29] = yz - wx2;
          B[o + 30] = 1 - (xx + yy);
        }

        B[o + 0]! += (B[o + 7]! + B[o + 13]!) * h;
        B[o + 1]! += (B[o + 8]! + B[o + 14]!) * h;
        B[o + 2]! += (B[o + 9]! + B[o + 15]!) * h;
        B[o + 13] = B[o + 14] = B[o + 15] = 0;
        B[o + 16] = B[o + 17] = B[o + 18] = 0;
        sum += B[o + 1]!;
      }

      return sum;
    },
    runInverseInertia: () => {
      let sum = 0;
      const pv = fix.probeVecs;

      for (let i = 0; i < nB; i++) {
        const o = i * BODY_STRIDE;
        const vx = pv[i * 3]!;
        const vy = pv[i * 3 + 1]!;
        const vz = pv[i * 3 + 2]!;
        const x = B[o + 22]! * vx + B[o + 23]! * vy + B[o + 24]! * vz;
        const y = B[o + 25]! * vx + B[o + 26]! * vy + B[o + 27]! * vz;
        const z = B[o + 28]! * vx + B[o + 29]! * vy + B[o + 30]! * vz;
        const ix = x * B[o + 19]!;
        const iy = y * B[o + 20]!;
        const iz = z * B[o + 21]!;
        const qf = x * ix + y * iy + z * iz;
        const rx = B[o + 22]! * ix + B[o + 25]! * iy + B[o + 28]! * iz;
        const ry = B[o + 23]! * ix + B[o + 26]! * iy + B[o + 29]! * iz;
        const rz = B[o + 24]! * ix + B[o + 27]! * iy + B[o + 30]! * iz;
        sum += qf + rx + ry + rz;
      }

      return sum;
    },
    runPrepareContacts: irregular =>
      prepare(irregular ? CIrreg : CSeq, irregular ? fix.pairAIrreg : fix.pairASeq, irregular ? fix.pairBIrreg : fix.pairBSeq),
    runSolveContacts: (iterations, irregular) => {
      const C = irregular ? CIrreg : CSeq;
      const pA = irregular ? fix.pairAIrreg : fix.pairASeq;
      const pB = irregular ? fix.pairBIrreg : fix.pairBSeq;
      let checksum = 0;

      for (let it = 0; it < iterations; it++) {
        for (let c = 0; c < nC; c++) {
          const o = c * CONTACT_STRIDE;
          const a = pA[c]! * BODY_STRIDE;
          const b = pB[c]! * BODY_STRIDE;
          const nx = C[o + 0]!;
          const ny = C[o + 1]!;
          const nz = C[o + 2]!;
          const imA = B[a + 31]!;
          const imB = B[b + 31]!;
          let avx = B[a + 7]!;
          let avy = B[a + 8]!;
          let avz = B[a + 9]!;
          let bvx = B[b + 7]!;
          let bvy = B[b + 8]!;
          let bvz = B[b + 9]!;
          let awx = B[a + 10]!;
          let awy = B[a + 11]!;
          let awz = B[a + 12]!;
          let bwx = B[b + 10]!;
          let bwy = B[b + 11]!;
          let bwz = B[b + 12]!;

          const vn =
            nx * (bvx - avx) +
            ny * (bvy - avy) +
            nz * (bvz - avz) +
            (C[o + 18]! * bwx + C[o + 19]! * bwy + C[o + 20]! * bwz) -
            (C[o + 15]! * awx + C[o + 16]! * awy + C[o + 17]! * awz);
          const nextN = Math.max(0, C[o + 42]! - C[o + 39]! * vn);
          const dN = nextN - C[o + 42]!;
          C[o + 42] = nextN;

          if (dN !== 0) {
            const da = imA * dN;
            const db = imB * dN;
            avx -= nx * da;
            avy -= ny * da;
            avz -= nz * da;
            bvx += nx * db;
            bvy += ny * db;
            bvz += nz * db;
            awx -= C[o + 21]! * dN;
            awy -= C[o + 22]! * dN;
            awz -= C[o + 23]! * dN;
            bwx += C[o + 24]! * dN;
            bwy += C[o + 25]! * dN;
            bwz += C[o + 26]! * dN;
          }

          const vx = bvx - avx + (bwy * C[o + 14]! - bwz * C[o + 13]!) - (awy * C[o + 11]! - awz * C[o + 10]!);
          const vy = bvy - avy + (bwz * C[o + 12]! - bwx * C[o + 14]!) - (awz * C[o + 9]! - awx * C[o + 11]!);
          const vz = bvz - avz + (bwx * C[o + 13]! - bwy * C[o + 12]!) - (awx * C[o + 10]! - awy * C[o + 9]!);
          const tnx = C[o + 3]!;
          const tny = C[o + 4]!;
          const tnz = C[o + 5]!;
          const unx = C[o + 6]!;
          const uny = C[o + 7]!;
          const unz = C[o + 8]!;
          const tx = C[o + 43]! - C[o + 40]! * (tnx * vx + tny * vy + tnz * vz);
          const ty = C[o + 44]! - C[o + 41]! * (unx * vx + uny * vy + unz * vz);
          const cap = nextN * C[o + 47]!;
          const len = tx * tx + ty * ty;
          const sc = len > cap * cap ? cap / Math.sqrt(len) : 1;
          const nT = tx * sc;
          const nU = ty * sc;
          const dT = nT - C[o + 43]!;
          const dU = nU - C[o + 44]!;
          C[o + 43] = nT;
          C[o + 44] = nU;

          if (dT !== 0) {
            const da = imA * dT;
            const db = imB * dT;
            avx -= tnx * da;
            avy -= tny * da;
            avz -= tnz * da;
            bvx += tnx * db;
            bvy += tny * db;
            bvz += tnz * db;
            awx -= C[o + 27]! * dT;
            awy -= C[o + 28]! * dT;
            awz -= C[o + 29]! * dT;
            bwx += C[o + 30]! * dT;
            bwy += C[o + 31]! * dT;
            bwz += C[o + 32]! * dT;
          }

          if (dU !== 0) {
            const da = imA * dU;
            const db = imB * dU;
            avx -= unx * da;
            avy -= uny * da;
            avz -= unz * da;
            bvx += unx * db;
            bvy += uny * db;
            bvz += unz * db;
            awx -= C[o + 33]! * dU;
            awy -= C[o + 34]! * dU;
            awz -= C[o + 35]! * dU;
            bwx += C[o + 36]! * dU;
            bwy += C[o + 37]! * dU;
            bwz += C[o + 38]! * dU;
          }

          B[a + 7] = avx;
          B[a + 8] = avy;
          B[a + 9] = avz;
          B[b + 7] = bvx;
          B[b + 8] = bvy;
          B[b + 9] = bvz;
          B[a + 10] = awx;
          B[a + 11] = awy;
          B[a + 12] = awz;
          B[b + 10] = bwx;
          B[b + 11] = bwy;
          B[b + 12] = bwz;

          if (C[o + 45]! || C[o + 46]!) {
            const ps =
              nx * (B[b + 13]! - B[a + 13]!) +
              ny * (B[b + 14]! - B[a + 14]!) +
              nz * (B[b + 15]! - B[a + 15]!) +
              (C[o + 18]! * B[b + 16]! + C[o + 19]! * B[b + 17]! + C[o + 20]! * B[b + 18]!) -
              (C[o + 15]! * B[a + 16]! + C[o + 16]! * B[a + 17]! + C[o + 17]! * B[a + 18]!);
            const ds = Math.max(-C[o + 46]!, (C[o + 45]! - ps) * C[o + 39]!);
            C[o + 46]! += ds;
            B[a + 13]! -= nx * imA * ds;
            B[a + 14]! -= ny * imA * ds;
            B[a + 15]! -= nz * imA * ds;
            B[b + 13]! += nx * imB * ds;
            B[b + 14]! += ny * imB * ds;
            B[b + 15]! += nz * imB * ds;
            B[a + 16]! -= C[o + 21]! * ds;
            B[a + 17]! -= C[o + 22]! * ds;
            B[a + 18]! -= C[o + 23]! * ds;
            B[b + 16]! += C[o + 24]! * ds;
            B[b + 17]! += C[o + 25]! * ds;
            B[b + 18]! += C[o + 26]! * ds;
          }

          checksum += nextN;
        }
      }

      return checksum;
    },
    runAwakeIteration: compact => {
      let sum = 0;

      if (compact) {
        const aw = fix.awakeIndices;

        for (let k = 0; k < aw.length; k++) {
          const o = aw[k]! * BODY_STRIDE;
          B[o + 8]! -= 9.81 * (1 / 240);
          B[o + 0]! += B[o + 7]! * (1 / 240);
          B[o + 1]! += B[o + 8]! * (1 / 240);
          B[o + 2]! += B[o + 9]! * (1 / 240);
          sum += B[o + 1]!;
        }
      } else {
        const sl = fix.sleepFlags;

        for (let i = 0; i < nB; i++) {
          if (sl[i]) {
            continue;
          }

          const o = i * BODY_STRIDE;
          B[o + 8]! -= 9.81 * (1 / 240);
          B[o + 0]! += B[o + 7]! * (1 / 240);
          B[o + 1]! += B[o + 8]! * (1 / 240);
          B[o + 2]! += B[o + 9]! * (1 / 240);
          sum += B[o + 1]!;
        }
      }

      return sum;
    },
  };
};

type FloatArrayCtor = Float64ArrayConstructor | Float32ArrayConstructor;

const createSoaHarness = (
  fix: FixtureData,
  kind: 'soa-f64' | 'soa-f32' | 'mixed-soa',
  PosCtor: FloatArrayCtor,
  VelCtor: FloatArrayCtor,
  ImpCtor: FloatArrayCtor,
): LayoutHarness => {
  const nB = fix.nBodies;
  const nC = fix.nContacts;

  const px = new PosCtor(nB);
  const py = new PosCtor(nB);
  const pz = new PosCtor(nB);
  const qx = new PosCtor(nB);
  const qy = new PosCtor(nB);
  const qz = new PosCtor(nB);
  const qw = new PosCtor(nB);
  const vx = new VelCtor(nB);
  const vy = new VelCtor(nB);
  const vz = new VelCtor(nB);
  const wx = new VelCtor(nB);
  const wy = new VelCtor(nB);
  const wz = new VelCtor(nB);
  const pushX = new VelCtor(nB);
  const pushY = new VelCtor(nB);
  const pushZ = new VelCtor(nB);
  const turnX = new VelCtor(nB);
  const turnY = new VelCtor(nB);
  const turnZ = new VelCtor(nB);
  const iix = new VelCtor(nB);
  const iiy = new VelCtor(nB);
  const iiz = new VelCtor(nB);
  const axx = new VelCtor(nB);
  const axy = new VelCtor(nB);
  const axz = new VelCtor(nB);
  const ayx = new VelCtor(nB);
  const ayy = new VelCtor(nB);
  const ayz = new VelCtor(nB);
  const azx = new VelCtor(nB);
  const azy = new VelCtor(nB);
  const azz = new VelCtor(nB);
  const invMass = new VelCtor(nB);

  for (let i = 0; i < nB; i++) {
    px[i] = fix.initPos[i * 3]!;
    py[i] = fix.initPos[i * 3 + 1]!;
    pz[i] = fix.initPos[i * 3 + 2]!;
    qw[i] = 1;
    vx[i] = fix.initVel[i * 3]!;
    vy[i] = fix.initVel[i * 3 + 1]!;
    vz[i] = fix.initVel[i * 3 + 2]!;
    wx[i] = fix.initAng[i * 3]!;
    wy[i] = fix.initAng[i * 3 + 1]!;
    wz[i] = fix.initAng[i * 3 + 2]!;
    iix[i] = fix.initInvI[i * 3]!;
    iiy[i] = fix.initInvI[i * 3 + 1]!;
    iiz[i] = fix.initInvI[i * 3 + 2]!;
    axx[i] = 1;
    ayy[i] = 1;
    azz[i] = 1;
    invMass[i] = fix.initInvMass[i]!;
  }

  const makeContacts = () => {
    const c = {
      nx: new VelCtor(nC),
      ny: new VelCtor(nC),
      nz: new VelCtor(nC),
      tx: new VelCtor(nC),
      ty: new VelCtor(nC),
      tz: new VelCtor(nC),
      ux: new VelCtor(nC),
      uy: new VelCtor(nC),
      uz: new VelCtor(nC),
      rax: new VelCtor(nC),
      ray: new VelCtor(nC),
      raz: new VelCtor(nC),
      rbx: new VelCtor(nC),
      rby: new VelCtor(nC),
      rbz: new VelCtor(nC),
      jax: new VelCtor(nC),
      jay: new VelCtor(nC),
      jaz: new VelCtor(nC),
      jbx: new VelCtor(nC),
      jby: new VelCtor(nC),
      jbz: new VelCtor(nC),
      iax: new VelCtor(nC),
      iay: new VelCtor(nC),
      iaz: new VelCtor(nC),
      ibx: new VelCtor(nC),
      iby: new VelCtor(nC),
      ibz: new VelCtor(nC),
      tiax: new VelCtor(nC),
      tiay: new VelCtor(nC),
      tiaz: new VelCtor(nC),
      tibx: new VelCtor(nC),
      tiby: new VelCtor(nC),
      tibz: new VelCtor(nC),
      uiax: new VelCtor(nC),
      uiay: new VelCtor(nC),
      uiaz: new VelCtor(nC),
      uibx: new VelCtor(nC),
      uiby: new VelCtor(nC),
      uibz: new VelCtor(nC),
      massN: new VelCtor(nC),
      massT: new VelCtor(nC),
      massU: new VelCtor(nC),
      impN: new ImpCtor(nC),
      impT: new ImpCtor(nC),
      impU: new ImpCtor(nC),
      bias: new VelCtor(nC),
      split: new ImpCtor(nC),
      friction: new VelCtor(nC),
    };

    for (let i = 0; i < nC; i++) {
      const nx = fix.initNormals[i * 3]!;
      const ny = fix.initNormals[i * 3 + 1]!;
      const nz = fix.initNormals[i * 3 + 2]!;
      c.nx[i] = nx;
      c.ny[i] = ny;
      c.nz[i] = nz;
      const t0 = Math.abs(nx) > 0.7 ? -ny : 0;
      const t1 = Math.abs(nx) > 0.7 ? nx : -nz;
      const t2 = Math.abs(nx) > 0.7 ? 0 : ny;
      const ti = 1 / Math.hypot(t0, t1, t2);
      c.tx[i] = t0 * ti;
      c.ty[i] = t1 * ti;
      c.tz[i] = t2 * ti;
      c.ux[i] = ny * c.tz[i]! - nz * c.ty[i]!;
      c.uy[i] = nz * c.tx[i]! - nx * c.tz[i]!;
      c.uz[i] = nx * c.ty[i]! - ny * c.tx[i]!;
      c.rax[i] = fix.initArms[i * 6]!;
      c.ray[i] = fix.initArms[i * 6 + 1]!;
      c.raz[i] = fix.initArms[i * 6 + 2]!;
      c.rbx[i] = fix.initArms[i * 6 + 3]!;
      c.rby[i] = fix.initArms[i * 6 + 4]!;
      c.rbz[i] = fix.initArms[i * 6 + 5]!;
      c.bias[i] = fix.initBias[i]!;
      c.friction[i] = 0.5;
    }

    return c;
  };

  const cSeq = makeContacts();
  const cIrreg = makeContacts();

  const prepare = (C: ReturnType<typeof makeContacts>, pA: Int32Array, pB: Int32Array) => {
    let checksum = 0;

    for (let i = 0; i < nC; i++) {
      const a = pA[i]!;
      const b = pB[i]!;
      const nx = C.nx[i]!;
      const ny = C.ny[i]!;
      const nz = C.nz[i]!;
      const jax = C.ray[i]! * nz - C.raz[i]! * ny;
      const jay = C.raz[i]! * nx - C.rax[i]! * nz;
      const jaz = C.rax[i]! * ny - C.ray[i]! * nx;
      C.jax[i] = jax;
      C.jay[i] = jay;
      C.jaz[i] = jaz;
      const ax0 = axx[a]! * jax + axy[a]! * jay + axz[a]! * jaz;
      const ay0 = ayx[a]! * jax + ayy[a]! * jay + ayz[a]! * jaz;
      const az0 = azx[a]! * jax + azy[a]! * jay + azz[a]! * jaz;
      const aix = ax0 * iix[a]!;
      const aiy = ay0 * iiy[a]!;
      const aiz = az0 * iiz[a]!;
      const iaMass = ax0 * aix + ay0 * aiy + az0 * aiz;
      const iax = axx[a]! * aix + ayx[a]! * aiy + azx[a]! * aiz;
      const iay = axy[a]! * aix + ayy[a]! * aiy + azy[a]! * aiz;
      const iaz = axz[a]! * aix + ayz[a]! * aiy + azz[a]! * aiz;
      C.iax[i] = iax;
      C.iay[i] = iay;
      C.iaz[i] = iaz;

      const jbx = C.rby[i]! * nz - C.rbz[i]! * ny;
      const jby = C.rbz[i]! * nx - C.rbx[i]! * nz;
      const jbz = C.rbx[i]! * ny - C.rby[i]! * nx;
      C.jbx[i] = jbx;
      C.jby[i] = jby;
      C.jbz[i] = jbz;
      const bx0 = axx[b]! * jbx + axy[b]! * jby + axz[b]! * jbz;
      const by0 = ayx[b]! * jbx + ayy[b]! * jby + ayz[b]! * jbz;
      const bz0 = azx[b]! * jbx + azy[b]! * jby + azz[b]! * jbz;
      const bix = bx0 * iix[b]!;
      const biy = by0 * iiy[b]!;
      const biz = bz0 * iiz[b]!;
      const ibMass = bx0 * bix + by0 * biy + bz0 * biz;
      const ibx = axx[b]! * bix + ayx[b]! * biy + azx[b]! * biz;
      const iby = axy[b]! * bix + ayy[b]! * biy + azy[b]! * biz;
      const ibz = axz[b]! * bix + ayz[b]! * biy + azz[b]! * biz;
      C.ibx[i] = ibx;
      C.iby[i] = iby;
      C.ibz[i] = ibz;

      const mN = 1 / (invMass[a]! + invMass[b]! + iaMass + ibMass);
      C.massN[i] = mN;
      C.massT[i] = mN * 0.9;
      C.massU[i] = mN * 0.9;
      C.tiax[i] = iax * 0.5;
      C.tiay[i] = iay * 0.5;
      C.tiaz[i] = iaz * 0.5;
      C.tibx[i] = ibx * 0.5;
      C.tiby[i] = iby * 0.5;
      C.tibz[i] = ibz * 0.5;
      C.uiax[i] = iax * 0.5;
      C.uiay[i] = iay * 0.5;
      C.uiaz[i] = iaz * 0.5;
      C.uibx[i] = ibx * 0.5;
      C.uiby[i] = iby * 0.5;
      C.uibz[i] = ibz * 0.5;
      C.impN[i] = 0;
      C.impT[i] = 0;
      C.impU[i] = 0;
      C.split[i] = 0;
      checksum += mN;
    }

    return checksum;
  };

  prepare(cSeq, fix.pairASeq, fix.pairBSeq);
  prepare(cIrreg, fix.pairAIrreg, fix.pairBIrreg);

  return {
    kind,
    runIntegrate: h => {
      let sum = 0;

      for (let i = 0; i < nB; i++) {
        if (!invMass[i]!) {
          continue;
        }

        vy[i]! -= 9.81 * h;
        const twx = wx[i]! + turnX[i]!;
        const twy = wy[i]! + turnY[i]!;
        const twz = wz[i]! + turnZ[i]!;
        const l = Math.sqrt(twx * twx + twy * twy + twz * twz);

        if (l > 0) {
          const half = 0.5 * h * l;
          const k = Math.sin(half) / l;
          const cw = Math.cos(half);
          const x = qx[i]!;
          const y = qy[i]!;
          const z = qz[i]!;
          const w = qw[i]!;
          const nx = cw * x + k * (w * twx + twy * z - twz * y);
          const ny = cw * y + k * (w * twy + twz * x - twx * z);
          const nz = cw * z + k * (w * twz + twx * y - twy * x);
          const nw = cw * w - k * (x * twx + y * twy + z * twz);
          const inv = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz + nw * nw);
          const rqx = nx * inv;
          const rqy = ny * inv;
          const rqz = nz * inv;
          const rqw = nw * inv;
          qx[i] = rqx;
          qy[i] = rqy;
          qz[i] = rqz;
          qw[i] = rqw;
          const x2 = rqx + rqx;
          const y2 = rqy + rqy;
          const z2 = rqz + rqz;
          const xx = rqx * x2;
          const xy = rqx * y2;
          const xz = rqx * z2;
          const yy = rqy * y2;
          const yz = rqy * z2;
          const zz = rqz * z2;
          const wx2 = rqw * x2;
          const wy2 = rqw * y2;
          const wz2 = rqw * z2;
          axx[i] = 1 - (yy + zz);
          axy[i] = xy + wz2;
          axz[i] = xz - wy2;
          ayx[i] = xy - wz2;
          ayy[i] = 1 - (xx + zz);
          ayz[i] = yz + wx2;
          azx[i] = xz + wy2;
          azy[i] = yz - wx2;
          azz[i] = 1 - (xx + yy);
        }

        px[i]! += (vx[i]! + pushX[i]!) * h;
        py[i]! += (vy[i]! + pushY[i]!) * h;
        pz[i]! += (vz[i]! + pushZ[i]!) * h;
        pushX[i] = pushY[i] = pushZ[i] = 0;
        turnX[i] = turnY[i] = turnZ[i] = 0;
        sum += py[i]!;
      }

      return sum;
    },
    runInverseInertia: () => {
      let sum = 0;
      const pv = fix.probeVecs;

      for (let i = 0; i < nB; i++) {
        const vx0 = pv[i * 3]!;
        const vy0 = pv[i * 3 + 1]!;
        const vz0 = pv[i * 3 + 2]!;
        const x = axx[i]! * vx0 + axy[i]! * vy0 + axz[i]! * vz0;
        const y = ayx[i]! * vx0 + ayy[i]! * vy0 + ayz[i]! * vz0;
        const z = azx[i]! * vx0 + azy[i]! * vy0 + azz[i]! * vz0;
        const ix = x * iix[i]!;
        const iy = y * iiy[i]!;
        const iz = z * iiz[i]!;
        const qf = x * ix + y * iy + z * iz;
        const rx = axx[i]! * ix + ayx[i]! * iy + azx[i]! * iz;
        const ry = axy[i]! * ix + ayy[i]! * iy + azy[i]! * iz;
        const rz = axz[i]! * ix + ayz[i]! * iy + azz[i]! * iz;
        sum += qf + rx + ry + rz;
      }

      return sum;
    },
    runPrepareContacts: irregular =>
      prepare(irregular ? cIrreg : cSeq, irregular ? fix.pairAIrreg : fix.pairASeq, irregular ? fix.pairBIrreg : fix.pairBSeq),
    runSolveContacts: (iterations, irregular) => {
      const C = irregular ? cIrreg : cSeq;
      const pA = irregular ? fix.pairAIrreg : fix.pairASeq;
      const pB = irregular ? fix.pairBIrreg : fix.pairBSeq;
      const {
        nx: cnx,
        ny: cny,
        nz: cnz,
        tx: ctx,
        ty: cty,
        tz: ctz,
        ux: cux,
        uy: cuy,
        uz: cuz,
        rax,
        ray,
        raz,
        rbx,
        rby,
        rbz,
        jax,
        jay,
        jaz,
        jbx,
        jby,
        jbz,
        iax,
        iay,
        iaz,
        ibx,
        iby,
        ibz,
        tiax,
        tiay,
        tiaz,
        tibx,
        tiby,
        tibz,
        uiax,
        uiay,
        uiaz,
        uibx,
        uiby,
        uibz,
        massN,
        massT,
        massU,
        impN,
        impT,
        impU,
        bias,
        split,
        friction,
      } = C;
      let checksum = 0;

      for (let it = 0; it < iterations; it++) {
        for (let i = 0; i < nC; i++) {
          const a = pA[i]!;
          const b = pB[i]!;
          const nx0 = cnx[i]!;
          const ny0 = cny[i]!;
          const nz0 = cnz[i]!;
          const imA = invMass[a]!;
          const imB = invMass[b]!;
          let avx = vx[a]!;
          let avy = vy[a]!;
          let avz = vz[a]!;
          let bvx = vx[b]!;
          let bvy = vy[b]!;
          let bvz = vz[b]!;
          let awx = wx[a]!;
          let awy = wy[a]!;
          let awz = wz[a]!;
          let bwx = wx[b]!;
          let bwy = wy[b]!;
          let bwz = wz[b]!;

          const vn =
            nx0 * (bvx - avx) +
            ny0 * (bvy - avy) +
            nz0 * (bvz - avz) +
            (jbx[i]! * bwx + jby[i]! * bwy + jbz[i]! * bwz) -
            (jax[i]! * awx + jay[i]! * awy + jaz[i]! * awz);
          const nextN = Math.max(0, impN[i]! - massN[i]! * vn);
          const dN = nextN - impN[i]!;
          impN[i] = nextN;

          if (dN !== 0) {
            const da = imA * dN;
            const db = imB * dN;
            avx -= nx0 * da;
            avy -= ny0 * da;
            avz -= nz0 * da;
            bvx += nx0 * db;
            bvy += ny0 * db;
            bvz += nz0 * db;
            awx -= iax[i]! * dN;
            awy -= iay[i]! * dN;
            awz -= iaz[i]! * dN;
            bwx += ibx[i]! * dN;
            bwy += iby[i]! * dN;
            bwz += ibz[i]! * dN;
          }

          const rvx = bvx - avx + (bwy * rbz[i]! - bwz * rby[i]!) - (awy * raz[i]! - awz * ray[i]!);
          const rvy = bvy - avy + (bwz * rbx[i]! - bwx * rbz[i]!) - (awz * rax[i]! - awx * raz[i]!);
          const rvz = bvz - avz + (bwx * rby[i]! - bwy * rbx[i]!) - (awx * ray[i]! - awy * rax[i]!);
          const tnx = ctx[i]!;
          const tny = cty[i]!;
          const tnz = ctz[i]!;
          const unx = cux[i]!;
          const uny = cuy[i]!;
          const unz = cuz[i]!;
          const tx0 = impT[i]! - massT[i]! * (tnx * rvx + tny * rvy + tnz * rvz);
          const ty0 = impU[i]! - massU[i]! * (unx * rvx + uny * rvy + unz * rvz);
          const cap = nextN * friction[i]!;
          const len = tx0 * tx0 + ty0 * ty0;
          const sc = len > cap * cap ? cap / Math.sqrt(len) : 1;
          const nT = tx0 * sc;
          const nU = ty0 * sc;
          const dT = nT - impT[i]!;
          const dU = nU - impU[i]!;
          impT[i] = nT;
          impU[i] = nU;

          if (dT !== 0) {
            const da = imA * dT;
            const db = imB * dT;
            avx -= tnx * da;
            avy -= tny * da;
            avz -= tnz * da;
            bvx += tnx * db;
            bvy += tny * db;
            bvz += tnz * db;
            awx -= tiax[i]! * dT;
            awy -= tiay[i]! * dT;
            awz -= tiaz[i]! * dT;
            bwx += tibx[i]! * dT;
            bwy += tiby[i]! * dT;
            bwz += tibz[i]! * dT;
          }

          if (dU !== 0) {
            const da = imA * dU;
            const db = imB * dU;
            avx -= unx * da;
            avy -= uny * da;
            avz -= unz * da;
            bvx += unx * db;
            bvy += uny * db;
            bvz += unz * db;
            awx -= uiax[i]! * dU;
            awy -= uiay[i]! * dU;
            awz -= uiaz[i]! * dU;
            bwx += uibx[i]! * dU;
            bwy += uiby[i]! * dU;
            bwz += uibz[i]! * dU;
          }

          vx[a] = avx;
          vy[a] = avy;
          vz[a] = avz;
          vx[b] = bvx;
          vy[b] = bvy;
          vz[b] = bvz;
          wx[a] = awx;
          wy[a] = awy;
          wz[a] = awz;
          wx[b] = bwx;
          wy[b] = bwy;
          wz[b] = bwz;

          if (bias[i]! || split[i]!) {
            const ps =
              nx0 * (pushX[b]! - pushX[a]!) +
              ny0 * (pushY[b]! - pushY[a]!) +
              nz0 * (pushZ[b]! - pushZ[a]!) +
              (jbx[i]! * turnX[b]! + jby[i]! * turnY[b]! + jbz[i]! * turnZ[b]!) -
              (jax[i]! * turnX[a]! + jay[i]! * turnY[a]! + jaz[i]! * turnZ[a]!);
            const ds = Math.max(-split[i]!, (bias[i]! - ps) * massN[i]!);
            split[i]! += ds;
            pushX[a]! -= nx0 * imA * ds;
            pushY[a]! -= ny0 * imA * ds;
            pushZ[a]! -= nz0 * imA * ds;
            pushX[b]! += nx0 * imB * ds;
            pushY[b]! += ny0 * imB * ds;
            pushZ[b]! += nz0 * imB * ds;
            turnX[a]! -= iax[i]! * ds;
            turnY[a]! -= iay[i]! * ds;
            turnZ[a]! -= iaz[i]! * ds;
            turnX[b]! += ibx[i]! * ds;
            turnY[b]! += iby[i]! * ds;
            turnZ[b]! += ibz[i]! * ds;
          }

          checksum += nextN;
        }
      }

      return checksum;
    },
    runAwakeIteration: compact => {
      let sum = 0;

      if (compact) {
        const aw = fix.awakeIndices;

        for (let k = 0; k < aw.length; k++) {
          const i = aw[k]!;
          vy[i]! -= 9.81 * (1 / 240);
          px[i]! += vx[i]! * (1 / 240);
          py[i]! += vy[i]! * (1 / 240);
          pz[i]! += vz[i]! * (1 / 240);
          sum += py[i]!;
        }
      } else {
        const sl = fix.sleepFlags;

        for (let i = 0; i < nB; i++) {
          if (sl[i]) {
            continue;
          }

          vy[i]! -= 9.81 * (1 / 240);
          px[i]! += vx[i]! * (1 / 240);
          py[i]! += vy[i]! * (1 / 240);
          pz[i]! += vz[i]! * (1 / 240);
          sum += py[i]!;
        }
      }

      return sum;
    },
  };
};

// AoSoA-4 (Float64): tiles of 4 bodies, 32 fields per tile = 128 doubles per tile
const createAosoaF64Harness = (fix: FixtureData): LayoutHarness => {
  const nB = fix.nBodies;
  const nC = fix.nContacts;
  const tilesB = Math.ceil(nB / 4);
  const B = new Float64Array(tilesB * BODY_STRIDE * 4);
  const idxB = (i: number, field: number) => ((i >> 2) * BODY_STRIDE + field) * 4 + (i & 3);

  for (let i = 0; i < nB; i++) {
    B[idxB(i, 0)] = fix.initPos[i * 3]!;
    B[idxB(i, 1)] = fix.initPos[i * 3 + 1]!;
    B[idxB(i, 2)] = fix.initPos[i * 3 + 2]!;
    B[idxB(i, 6)] = 1;
    B[idxB(i, 7)] = fix.initVel[i * 3]!;
    B[idxB(i, 8)] = fix.initVel[i * 3 + 1]!;
    B[idxB(i, 9)] = fix.initVel[i * 3 + 2]!;
    B[idxB(i, 10)] = fix.initAng[i * 3]!;
    B[idxB(i, 11)] = fix.initAng[i * 3 + 1]!;
    B[idxB(i, 12)] = fix.initAng[i * 3 + 2]!;
    B[idxB(i, 19)] = fix.initInvI[i * 3]!;
    B[idxB(i, 20)] = fix.initInvI[i * 3 + 1]!;
    B[idxB(i, 21)] = fix.initInvI[i * 3 + 2]!;
    B[idxB(i, 22)] = 1;
    B[idxB(i, 26)] = 1;
    B[idxB(i, 30)] = 1;
    B[idxB(i, 31)] = fix.initInvMass[i]!;
  }

  const tilesC = Math.ceil(nC / 4);
  const idxC = (c: number, field: number) => ((c >> 2) * CONTACT_STRIDE + field) * 4 + (c & 3);

  const makeC = () => {
    const C = new Float64Array(tilesC * CONTACT_STRIDE * 4);

    for (let c = 0; c < nC; c++) {
      const nx = fix.initNormals[c * 3]!;
      const ny = fix.initNormals[c * 3 + 1]!;
      const nz = fix.initNormals[c * 3 + 2]!;
      C[idxC(c, 0)] = nx;
      C[idxC(c, 1)] = ny;
      C[idxC(c, 2)] = nz;
      const t0 = Math.abs(nx) > 0.7 ? -ny : 0;
      const t1 = Math.abs(nx) > 0.7 ? nx : -nz;
      const t2 = Math.abs(nx) > 0.7 ? 0 : ny;
      const ti = 1 / Math.hypot(t0, t1, t2);
      C[idxC(c, 3)] = t0 * ti;
      C[idxC(c, 4)] = t1 * ti;
      C[idxC(c, 5)] = t2 * ti;
      C[idxC(c, 6)] = ny * C[idxC(c, 5)]! - nz * C[idxC(c, 4)]!;
      C[idxC(c, 7)] = nz * C[idxC(c, 3)]! - nx * C[idxC(c, 5)]!;
      C[idxC(c, 8)] = nx * C[idxC(c, 4)]! - ny * C[idxC(c, 3)]!;
      C[idxC(c, 9)] = fix.initArms[c * 6]!;
      C[idxC(c, 10)] = fix.initArms[c * 6 + 1]!;
      C[idxC(c, 11)] = fix.initArms[c * 6 + 2]!;
      C[idxC(c, 12)] = fix.initArms[c * 6 + 3]!;
      C[idxC(c, 13)] = fix.initArms[c * 6 + 4]!;
      C[idxC(c, 14)] = fix.initArms[c * 6 + 5]!;
      C[idxC(c, 45)] = fix.initBias[c]!;
      C[idxC(c, 47)] = 0.5;
    }

    return C;
  };

  const CSeq = makeC();
  const CIrreg = makeC();

  const prepare = (C: Float64Array, pA: Int32Array, pB: Int32Array) => {
    let checksum = 0;

    for (let c = 0; c < nC; c++) {
      const a = pA[c]!;
      const b = pB[c]!;
      const ba = (a >> 2) * 128 + (a & 3);
      const bb = (b >> 2) * 128 + (b & 3);
      const bc = (c >> 2) * 192 + (c & 3);
      const nx = C[bc + 0]!;
      const ny = C[bc + 4]!;
      const nz = C[bc + 8]!;
      const jax = C[bc + 40]! * nz - C[bc + 44]! * ny;
      const jay = C[bc + 44]! * nx - C[bc + 36]! * nz;
      const jaz = C[bc + 36]! * ny - C[bc + 40]! * nx;
      C[bc + 60] = jax;
      C[bc + 64] = jay;
      C[bc + 68] = jaz;
      const ax0 = B[ba + 88]! * jax + B[ba + 92]! * jay + B[ba + 96]! * jaz;
      const ay0 = B[ba + 100]! * jax + B[ba + 104]! * jay + B[ba + 108]! * jaz;
      const az0 = B[ba + 112]! * jax + B[ba + 116]! * jay + B[ba + 120]! * jaz;
      const aix = ax0 * B[ba + 76]!;
      const aiy = ay0 * B[ba + 80]!;
      const aiz = az0 * B[ba + 84]!;
      const iaMass = ax0 * aix + ay0 * aiy + az0 * aiz;
      const iax = B[ba + 88]! * aix + B[ba + 100]! * aiy + B[ba + 112]! * aiz;
      const iay = B[ba + 92]! * aix + B[ba + 104]! * aiy + B[ba + 116]! * aiz;
      const iaz = B[ba + 96]! * aix + B[ba + 108]! * aiy + B[ba + 120]! * aiz;
      C[bc + 84] = iax;
      C[bc + 88] = iay;
      C[bc + 92] = iaz;

      const jbx = C[bc + 52]! * nz - C[bc + 56]! * ny;
      const jby = C[bc + 56]! * nx - C[bc + 48]! * nz;
      const jbz = C[bc + 48]! * ny - C[bc + 52]! * nx;
      C[bc + 72] = jbx;
      C[bc + 76] = jby;
      C[bc + 80] = jbz;
      const bx0 = B[bb + 88]! * jbx + B[bb + 92]! * jby + B[bb + 96]! * jbz;
      const by0 = B[bb + 100]! * jbx + B[bb + 104]! * jby + B[bb + 108]! * jbz;
      const bz0 = B[bb + 112]! * jbx + B[bb + 116]! * jby + B[bb + 120]! * jbz;
      const bix = bx0 * B[bb + 76]!;
      const biy = by0 * B[bb + 80]!;
      const biz = bz0 * B[bb + 84]!;
      const ibMass = bx0 * bix + by0 * biy + bz0 * biz;
      const ibx = B[bb + 88]! * bix + B[bb + 100]! * biy + B[bb + 112]! * biz;
      const iby = B[bb + 92]! * bix + B[bb + 104]! * biy + B[bb + 116]! * biz;
      const ibz = B[bb + 96]! * bix + B[bb + 108]! * biy + B[bb + 120]! * biz;
      C[bc + 96] = ibx;
      C[bc + 100] = iby;
      C[bc + 104] = ibz;

      const mN = 1 / (B[ba + 124]! + B[bb + 124]! + iaMass + ibMass);
      C[bc + 156] = mN;
      C[bc + 160] = mN * 0.9;
      C[bc + 164] = mN * 0.9;
      C[bc + 108] = iax * 0.5;
      C[bc + 112] = iay * 0.5;
      C[bc + 116] = iaz * 0.5;
      C[bc + 120] = ibx * 0.5;
      C[bc + 124] = iby * 0.5;
      C[bc + 128] = ibz * 0.5;
      C[bc + 132] = iax * 0.5;
      C[bc + 136] = iay * 0.5;
      C[bc + 140] = iaz * 0.5;
      C[bc + 144] = ibx * 0.5;
      C[bc + 148] = iby * 0.5;
      C[bc + 152] = ibz * 0.5;
      C[bc + 168] = 0;
      C[bc + 172] = 0;
      C[bc + 176] = 0;
      C[bc + 184] = 0;
      checksum += mN;
    }

    return checksum;
  };

  prepare(CSeq, fix.pairASeq, fix.pairBSeq);
  prepare(CIrreg, fix.pairAIrreg, fix.pairBIrreg);

  return {
    kind: 'aosoa-f64-4',
    runIntegrate: h => {
      let sum = 0;

      for (let i = 0; i < nB; i++) {
        const o = (i >> 2) * 128 + (i & 3);

        if (!B[o + 124]!) {
          continue;
        }

        B[o + 32]! -= 9.81 * h;
        const wx = B[o + 40]! + B[o + 64]!;
        const wy = B[o + 44]! + B[o + 68]!;
        const wz = B[o + 48]! + B[o + 72]!;
        const l = Math.sqrt(wx * wx + wy * wy + wz * wz);

        if (l > 0) {
          const half = 0.5 * h * l;
          const k = Math.sin(half) / l;
          const cw = Math.cos(half);
          const qx = B[o + 12]!;
          const qy = B[o + 16]!;
          const qz = B[o + 20]!;
          const qw = B[o + 24]!;
          const nx = cw * qx + k * (qw * wx + wy * qz - wz * qy);
          const ny = cw * qy + k * (qw * wy + wz * qx - wx * qz);
          const nz = cw * qz + k * (qw * wz + wx * qy - wy * qx);
          const nw = cw * qw - k * (qx * wx + qy * wy + qz * wz);
          const inv = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz + nw * nw);
          const rqx = nx * inv;
          const rqy = ny * inv;
          const rqz = nz * inv;
          const rqw = nw * inv;
          B[o + 12] = rqx;
          B[o + 16] = rqy;
          B[o + 20] = rqz;
          B[o + 24] = rqw;
          const x2 = rqx + rqx;
          const y2 = rqy + rqy;
          const z2 = rqz + rqz;
          const xx = rqx * x2;
          const xy = rqx * y2;
          const xz = rqx * z2;
          const yy = rqy * y2;
          const yz = rqy * z2;
          const zz = rqz * z2;
          const wx2 = rqw * x2;
          const wy2 = rqw * y2;
          const wz2 = rqw * z2;
          B[o + 88] = 1 - (yy + zz);
          B[o + 92] = xy + wz2;
          B[o + 96] = xz - wy2;
          B[o + 100] = xy - wz2;
          B[o + 104] = 1 - (xx + zz);
          B[o + 108] = yz + wx2;
          B[o + 112] = xz + wy2;
          B[o + 116] = yz - wx2;
          B[o + 120] = 1 - (xx + yy);
        }

        B[o + 0]! += (B[o + 28]! + B[o + 52]!) * h;
        B[o + 4]! += (B[o + 32]! + B[o + 56]!) * h;
        B[o + 8]! += (B[o + 36]! + B[o + 60]!) * h;
        B[o + 52] = B[o + 56] = B[o + 60] = 0;
        B[o + 64] = B[o + 68] = B[o + 72] = 0;
        sum += B[o + 4]!;
      }

      return sum;
    },
    runInverseInertia: () => {
      let sum = 0;
      const pv = fix.probeVecs;

      for (let i = 0; i < nB; i++) {
        const o = (i >> 2) * 128 + (i & 3);
        const vx = pv[i * 3]!;
        const vy = pv[i * 3 + 1]!;
        const vz = pv[i * 3 + 2]!;
        const x = B[o + 88]! * vx + B[o + 92]! * vy + B[o + 96]! * vz;
        const y = B[o + 100]! * vx + B[o + 104]! * vy + B[o + 108]! * vz;
        const z = B[o + 112]! * vx + B[o + 116]! * vy + B[o + 120]! * vz;
        const ix = x * B[o + 76]!;
        const iy = y * B[o + 80]!;
        const iz = z * B[o + 84]!;
        const qf = x * ix + y * iy + z * iz;
        const rx = B[o + 88]! * ix + B[o + 100]! * iy + B[o + 112]! * iz;
        const ry = B[o + 92]! * ix + B[o + 104]! * iy + B[o + 116]! * iz;
        const rz = B[o + 96]! * ix + B[o + 108]! * iy + B[o + 120]! * iz;
        sum += qf + rx + ry + rz;
      }

      return sum;
    },
    runPrepareContacts: irregular =>
      prepare(irregular ? CIrreg : CSeq, irregular ? fix.pairAIrreg : fix.pairASeq, irregular ? fix.pairBIrreg : fix.pairBSeq),
    runSolveContacts: (iterations, irregular) => {
      const C = irregular ? CIrreg : CSeq;
      const pA = irregular ? fix.pairAIrreg : fix.pairASeq;
      const pB = irregular ? fix.pairBIrreg : fix.pairBSeq;
      let checksum = 0;

      for (let it = 0; it < iterations; it++) {
        for (let c = 0; c < nC; c++) {
          const bc = (c >> 2) * 192 + (c & 3);
          const a = pA[c]!;
          const b = pB[c]!;
          const ba = (a >> 2) * 128 + (a & 3);
          const bb = (b >> 2) * 128 + (b & 3);
          const nx = C[bc + 0]!;
          const ny = C[bc + 4]!;
          const nz = C[bc + 8]!;
          const imA = B[ba + 124]!;
          const imB = B[bb + 124]!;
          let avx = B[ba + 28]!;
          let avy = B[ba + 32]!;
          let avz = B[ba + 36]!;
          let bvx = B[bb + 28]!;
          let bvy = B[bb + 32]!;
          let bvz = B[bb + 36]!;
          let awx = B[ba + 40]!;
          let awy = B[ba + 44]!;
          let awz = B[ba + 48]!;
          let bwx = B[bb + 40]!;
          let bwy = B[bb + 44]!;
          let bwz = B[bb + 48]!;

          const vn =
            nx * (bvx - avx) +
            ny * (bvy - avy) +
            nz * (bvz - avz) +
            (C[bc + 72]! * bwx + C[bc + 76]! * bwy + C[bc + 80]! * bwz) -
            (C[bc + 60]! * awx + C[bc + 64]! * awy + C[bc + 68]! * awz);
          const nextN = Math.max(0, C[bc + 168]! - C[bc + 156]! * vn);
          const dN = nextN - C[bc + 168]!;
          C[bc + 168] = nextN;

          if (dN !== 0) {
            const da = imA * dN;
            const db = imB * dN;
            avx -= nx * da;
            avy -= ny * da;
            avz -= nz * da;
            bvx += nx * db;
            bvy += ny * db;
            bvz += nz * db;
            awx -= C[bc + 84]! * dN;
            awy -= C[bc + 88]! * dN;
            awz -= C[bc + 92]! * dN;
            bwx += C[bc + 96]! * dN;
            bwy += C[bc + 100]! * dN;
            bwz += C[bc + 104]! * dN;
          }

          const vx = bvx - avx + (bwy * C[bc + 56]! - bwz * C[bc + 52]!) - (awy * C[bc + 44]! - awz * C[bc + 40]!);
          const vy = bvy - avy + (bwz * C[bc + 48]! - bwx * C[bc + 56]!) - (awz * C[bc + 36]! - awx * C[bc + 44]!);
          const vz = bvz - avz + (bwx * C[bc + 52]! - bwy * C[bc + 48]!) - (awx * C[bc + 40]! - awy * C[bc + 36]!);
          const tnx = C[bc + 12]!;
          const tny = C[bc + 16]!;
          const tnz = C[bc + 20]!;
          const unx = C[bc + 24]!;
          const uny = C[bc + 28]!;
          const unz = C[bc + 32]!;
          const tx = C[bc + 172]! - C[bc + 160]! * (tnx * vx + tny * vy + tnz * vz);
          const ty = C[bc + 176]! - C[bc + 164]! * (unx * vx + uny * vy + unz * vz);
          const cap = nextN * C[bc + 188]!;
          const len = tx * tx + ty * ty;
          const sc = len > cap * cap ? cap / Math.sqrt(len) : 1;
          const nT = tx * sc;
          const nU = ty * sc;
          const dT = nT - C[bc + 172]!;
          const dU = nU - C[bc + 176]!;
          C[bc + 172] = nT;
          C[bc + 176] = nU;

          if (dT !== 0) {
            const da = imA * dT;
            const db = imB * dT;
            avx -= tnx * da;
            avy -= tny * da;
            avz -= tnz * da;
            bvx += tnx * db;
            bvy += tny * db;
            bvz += tnz * db;
            awx -= C[bc + 108]! * dT;
            awy -= C[bc + 112]! * dT;
            awz -= C[bc + 116]! * dT;
            bwx += C[bc + 120]! * dT;
            bwy += C[bc + 124]! * dT;
            bwz += C[bc + 128]! * dT;
          }

          if (dU !== 0) {
            const da = imA * dU;
            const db = imB * dU;
            avx -= unx * da;
            avy -= uny * da;
            avz -= unz * da;
            bvx += unx * db;
            bvy += uny * db;
            bvz += unz * db;
            awx -= C[bc + 132]! * dU;
            awy -= C[bc + 136]! * dU;
            awz -= C[bc + 140]! * dU;
            bwx += C[bc + 144]! * dU;
            bwy += C[bc + 148]! * dU;
            bwz += C[bc + 152]! * dU;
          }

          B[ba + 28] = avx;
          B[ba + 32] = avy;
          B[ba + 36] = avz;
          B[bb + 28] = bvx;
          B[bb + 32] = bvy;
          B[bb + 36] = bvz;
          B[ba + 40] = awx;
          B[ba + 44] = awy;
          B[ba + 48] = awz;
          B[bb + 40] = bwx;
          B[bb + 44] = bwy;
          B[bb + 48] = bwz;
          checksum += nextN;
        }
      }

      return checksum;
    },
    runAwakeIteration: compact => {
      let sum = 0;

      if (compact) {
        const aw = fix.awakeIndices;

        for (let k = 0; k < aw.length; k++) {
          const i = aw[k]!;
          const o = (i >> 2) * 128 + (i & 3);
          B[o + 32]! -= 9.81 * (1 / 240);
          B[o + 0]! += B[o + 28]! * (1 / 240);
          B[o + 4]! += B[o + 32]! * (1 / 240);
          B[o + 8]! += B[o + 36]! * (1 / 240);
          sum += B[o + 4]!;
        }
      } else {
        const sl = fix.sleepFlags;

        for (let i = 0; i < nB; i++) {
          if (sl[i]) {
            continue;
          }

          const o = (i >> 2) * 128 + (i & 3);
          B[o + 32]! -= 9.81 * (1 / 240);
          B[o + 0]! += B[o + 28]! * (1 / 240);
          B[o + 4]! += B[o + 32]! * (1 / 240);
          B[o + 8]! += B[o + 36]! * (1 / 240);
          sum += B[o + 4]!;
        }
      }

      return sum;
    },
  };
};

// --- Broadphase BVH traversal experiment (Object Branch vs Flat SoA f64 vs Flat SoA f32) ---
const benchBroadphaseBvh = (nLeaves: number, seed: number) => {
  const rng = mulberry32(seed);
  // Build balanced binary BVH over nLeaves boxes
  const leafMinX = new Float64Array(nLeaves);
  const leafMinY = new Float64Array(nLeaves);
  const leafMinZ = new Float64Array(nLeaves);
  const leafMaxX = new Float64Array(nLeaves);
  const leafMaxY = new Float64Array(nLeaves);
  const leafMaxZ = new Float64Array(nLeaves);

  for (let i = 0; i < nLeaves; i++) {
    const x = (rng() - 0.5) * 40;
    const y = (rng() - 0.5) * 40;
    const z = (rng() - 0.5) * 40;
    const r = 0.5 + rng() * 0.7;
    leafMinX[i] = x - r;
    leafMinY[i] = y - r;
    leafMinZ[i] = z - r;
    leafMaxX[i] = x + r;
    leafMaxY[i] = y + r;
    leafMaxZ[i] = z + r;
  }

  // Sort leaves by X then recursively build a balanced BVH
  interface BvhObjNode {
    minX: number;
    minY: number;
    minZ: number;
    maxX: number;
    maxY: number;
    maxZ: number;
    left: number;
    right: number;
    leaf: number;
  }

  const nodes: BvhObjNode[] = [];
  const order = Array.from({ length: nLeaves }, (_, i) => i).sort((a, b) => leafMinX[a]! - leafMinX[b]!);

  const build = (lo: number, hi: number): number => {
    const id = nodes.length;
    nodes.push({ minX: 0, minY: 0, minZ: 0, maxX: 0, maxY: 0, maxZ: 0, left: -1, right: -1, leaf: -1 });

    if (hi - lo === 1) {
      const idx = order[lo]!;
      const n = nodes[id]!;
      n.minX = leafMinX[idx]!;
      n.minY = leafMinY[idx]!;
      n.minZ = leafMinZ[idx]!;
      n.maxX = leafMaxX[idx]!;
      n.maxY = leafMaxY[idx]!;
      n.maxZ = leafMaxZ[idx]!;
      n.leaf = idx;

      return id;
    }

    const mid = (lo + hi) >> 1;
    const l = build(lo, mid);
    const r = build(mid, hi);
    const ln = nodes[l]!;
    const rn = nodes[r]!;
    const n = nodes[id]!;
    n.left = l;
    n.right = r;
    n.minX = Math.min(ln.minX, rn.minX);
    n.minY = Math.min(ln.minY, rn.minY);
    n.minZ = Math.min(ln.minZ, rn.minZ);
    n.maxX = Math.max(ln.maxX, rn.maxX);
    n.maxY = Math.max(ln.maxY, rn.maxY);
    n.maxZ = Math.max(ln.maxZ, rn.maxZ);

    return id;
  };

  const root = build(0, nLeaves);
  const N = nodes.length;
  const f64MinX = new Float64Array(N);
  const f64MinY = new Float64Array(N);
  const f64MinZ = new Float64Array(N);
  const f64MaxX = new Float64Array(N);
  const f64MaxY = new Float64Array(N);
  const f64MaxZ = new Float64Array(N);
  const f32MinX = new Float32Array(N);
  const f32MinY = new Float32Array(N);
  const f32MinZ = new Float32Array(N);
  const f32MaxX = new Float32Array(N);
  const f32MaxY = new Float32Array(N);
  const f32MaxZ = new Float32Array(N);
  const leftArr = new Int32Array(N);
  const rightArr = new Int32Array(N);
  const leafArr = new Int32Array(N);

  for (let i = 0; i < N; i++) {
    const n = nodes[i]!;
    f64MinX[i] = n.minX;
    f64MinY[i] = n.minY;
    f64MinZ[i] = n.minZ;
    f64MaxX[i] = n.maxX;
    f64MaxY[i] = n.maxY;
    f64MaxZ[i] = n.maxZ;
    f32MinX[i] = n.minX;
    f32MinY[i] = n.minY;
    f32MinZ[i] = n.minZ;
    f32MaxX[i] = n.maxX;
    f32MaxY[i] = n.maxY;
    f32MaxZ[i] = n.maxZ;
    leftArr[i] = n.left;
    rightArr[i] = n.right;
    leafArr[i] = n.leaf;
  }

  const stack = new Int32Array(256);

  const queryObj = () => {
    let hits = 0;

    for (let q = 0; q < nLeaves; q++) {
      const x0 = leafMinX[q]!;
      const y0 = leafMinY[q]!;
      const z0 = leafMinZ[q]!;
      const x1 = leafMaxX[q]!;
      const y1 = leafMaxY[q]!;
      const z1 = leafMaxZ[q]!;
      let sp = 1;
      stack[0] = root;

      while (sp > 0) {
        const n = nodes[stack[--sp]!]!;

        if (!(x1 >= n.minX && x0 <= n.maxX && y1 >= n.minY && y0 <= n.maxY && z1 >= n.minZ && z0 <= n.maxZ)) {
          continue;
        }

        if (n.leaf >= 0) {
          hits++;
        } else {
          stack[sp++] = n.left;
          stack[sp++] = n.right;
        }
      }
    }

    return hits;
  };

  const querySoa = (
    minX: Float64Array | Float32Array,
    minY: Float64Array | Float32Array,
    minZ: Float64Array | Float32Array,
    maxX: Float64Array | Float32Array,
    maxY: Float64Array | Float32Array,
    maxZ: Float64Array | Float32Array,
  ) => {
    let hits = 0;

    for (let q = 0; q < nLeaves; q++) {
      const x0 = leafMinX[q]!;
      const y0 = leafMinY[q]!;
      const z0 = leafMinZ[q]!;
      const x1 = leafMaxX[q]!;
      const y1 = leafMaxY[q]!;
      const z1 = leafMaxZ[q]!;
      let sp = 1;
      stack[0] = root;

      while (sp > 0) {
        const id = stack[--sp]!;

        if (!(x1 >= minX[id]! && x0 <= maxX[id]! && y1 >= minY[id]! && y0 <= maxY[id]! && z1 >= minZ[id]! && z0 <= maxZ[id]!)) {
          continue;
        }

        if (leafArr[id]! >= 0) {
          hits++;
        } else {
          stack[sp++] = leftArr[id]!;
          stack[sp++] = rightArr[id]!;
        }
      }
    }

    return hits;
  };

  const timeIt = (fn: () => number, warmup = 30, iters = 120): TimingStats => {
    let sink = 0;

    for (let i = 0; i < warmup; i++) {
      sink += fn();
    }

    const samples = new Float64Array(iters);

    for (let i = 0; i < iters; i++) {
      const t0 = performance.now();
      sink += fn();
      samples[i] = performance.now() - t0;
    }

    void sink;

    return computeStats(samples);
  };

  return {
    nLeaves,
    objBvh: timeIt(queryObj),
    soaF64Bvh: timeIt(() => querySoa(f64MinX, f64MinY, f64MinZ, f64MaxX, f64MaxY, f64MaxZ)),
    soaF32Bvh: timeIt(() => querySoa(f32MinX, f32MinY, f32MinZ, f32MaxX, f32MaxY, f32MaxZ)),
  };
};

// --- Lifecycle & SolverBody Gather/Scatter cost ---
const benchLifecycleAndGatherScatter = (nBodies: number) => {
  const objs: NestedBody[] = Array.from({ length: nBodies }, (_, i) => {
    const b = new NestedBody();
    b.id = i;
    b.pos.y = i * 0.1;
    b.lv.x = 1;
    b.av.y = 0.5;
    b.invMass = 1;

    return b;
  });

  // Compact SolverBody SoA buffer (position delta + velocity + invMass + invI)
  const svx = new Float64Array(nBodies);
  const svy = new Float64Array(nBodies);
  const svz = new Float64Array(nBodies);
  const swx = new Float64Array(nBodies);
  const swy = new Float64Array(nBodies);
  const swz = new Float64Array(nBodies);
  const spx = new Float64Array(nBodies);
  const spy = new Float64Array(nBodies);
  const spz = new Float64Array(nBodies);
  const sim = new Float64Array(nBodies);

  const gatherScatter = () => {
    for (let i = 0; i < nBodies; i++) {
      const b = objs[i]!;
      spx[i] = b.pos.x;
      spy[i] = b.pos.y;
      spz[i] = b.pos.z;
      svx[i] = b.lv.x;
      svy[i] = b.lv.y;
      svz[i] = b.lv.z;
      swx[i] = b.av.x;
      swy[i] = b.av.y;
      swz[i] = b.av.z;
      sim[i] = b.invMass;
    }

    for (let i = 0; i < nBodies; i++) {
      const b = objs[i]!;
      b.pos.x = spx[i]!;
      b.pos.y = spy[i]!;
      b.pos.z = spz[i]!;
      b.lv.x = svx[i]!;
      b.lv.y = svy[i]!;
      b.lv.z = svz[i]!;
      b.av.x = swx[i]!;
      b.av.y = swy[i]!;
      b.av.z = swz[i]!;
    }

    return objs[0]!.pos.y;
  };

  // Dynamic create + swap-remove + 2x SoA growth cycle (1000 bodies)
  const soaGrowthChurn = () => {
    let cap = 64;
    let len = 0;
    let arrX = new Float64Array(cap);
    let arrY = new Float64Array(cap);
    let arrZ = new Float64Array(cap);
    const idToSlot = new Int32Array(nBodies * 2).fill(-1);
    let slotToId = new Int32Array(cap);

    for (let id = 0; id < nBodies; id++) {
      if (len === cap) {
        cap *= 2;
        const nx = new Float64Array(cap);
        const ny = new Float64Array(cap);
        const nz = new Float64Array(cap);
        const ns = new Int32Array(cap);
        nx.set(arrX);
        ny.set(arrY);
        nz.set(arrZ);
        ns.set(slotToId);
        arrX = nx;
        arrY = ny;
        arrZ = nz;
        slotToId = ns;
      }

      arrX[len] = id;
      arrY[len] = id * 0.5;
      arrZ[len] = id * 0.25;
      idToSlot[id] = len;
      slotToId[len] = id;
      len++;
    }

    // Swap-remove half the bodies
    for (let id = 0; id < nBodies; id += 2) {
      const slot = idToSlot[id]!;
      const last = --len;

      if (slot !== last) {
        const tailId = slotToId[last]!;
        arrX[slot] = arrX[last]!;
        arrY[slot] = arrY[last]!;
        arrZ[slot] = arrZ[last]!;
        slotToId[slot] = tailId;
        idToSlot[tailId] = slot;
      }

      idToSlot[id] = -1;
    }

    return len + arrX[0]!;
  };

  const objChurn = () => {
    const list: NestedBody[] = [];

    for (let id = 0; id < nBodies; id++) {
      const b = new NestedBody();
      b.id = id;
      b.pos.x = id;
      list.push(b);
    }

    for (let id = nBodies - 2; id >= 0; id -= 2) {
      const last = list.pop()!;

      if (id < list.length) {
        list[id] = last;
      }
    }

    return list.length;
  };

  const timeIt = (fn: () => number, warmup = 20, iters = 100): TimingStats => {
    let s = 0;

    for (let i = 0; i < warmup; i++) {
      s += fn();
    }

    const arr = new Float64Array(iters);

    for (let i = 0; i < iters; i++) {
      const t0 = performance.now();
      s += fn();
      arr[i] = performance.now() - t0;
    }

    void s;

    return computeStats(arr);
  };

  return {
    nBodies,
    gatherScatterMs: timeIt(gatherScatter),
    soaGrowthAndSwapRemoveMs: timeIt(soaGrowthChurn, 10, 50),
    objCreateAndSwapRemoveMs: timeIt(objChurn, 10, 50),
  };
};

const createHarness = (kind: LayoutKind, fix: FixtureData): LayoutHarness => {
  switch (kind) {
    case 'obj-f64':
      return createObjHarness(fix);
    case 'flat-obj-f64':
      return createFlatObjHarness(fix);
    case 'aos-f64':
      return createAosF64Harness(fix);
    case 'soa-f64':
      return createSoaHarness(fix, 'soa-f64', Float64Array, Float64Array, Float64Array);
    case 'soa-f32':
      return createSoaHarness(fix, 'soa-f32', Float32Array, Float32Array, Float32Array);
    case 'mixed-soa':
      return createSoaHarness(fix, 'mixed-soa', Float64Array, Float32Array, Float64Array);
    case 'aosoa-f64-4':
      return createAosoaF64Harness(fix);
  }
};

const runSingleLayout = async (kind: LayoutKind) => {
  const scales = [
    { label: 'small', nBodies: 64, nContacts: 128, warmup: 80, iters: 300 },
    { label: 'medium', nBodies: 512, nContacts: 1024, warmup: 50, iters: 160 },
    { label: 'large', nBodies: 4096, nContacts: 8192, warmup: 20, iters: 50 },
  ] as const;

  const results: Record<string, Record<string, TimingStats>> = {};
  let solveAllocBytesPerStep = 0;

  for (const scale of scales) {
    const fix = buildFixture(scale.nBodies, scale.nContacts, 2026);
    const harness = createHarness(kind, fix);

    const timeKernel = (fn: () => number) => {
      let sink = 0;

      for (let i = 0; i < scale.warmup; i++) {
        sink += fn();
      }

      if (typeof global.gc === 'function') {
        global.gc();
      }

      const samples = new Float64Array(scale.iters);

      for (let i = 0; i < scale.iters; i++) {
        const t0 = performance.now();
        sink += fn();
        samples[i] = performance.now() - t0;
      }

      void sink;

      return computeStats(samples);
    };

    results[scale.label] = {
      integrate: timeKernel(() => harness.runIntegrate(1 / 240)),
      inverseInertia: timeKernel(() => harness.runInverseInertia()),
      prepareSeq: timeKernel(() => harness.runPrepareContacts(false)),
      prepareIrreg: timeKernel(() => harness.runPrepareContacts(true)),
      solveSeq10: timeKernel(() => harness.runSolveContacts(10, false)),
      solveIrreg10: timeKernel(() => harness.runSolveContacts(10, true)),
      awakeCompact: timeKernel(() => harness.runAwakeIteration(true)),
      awakeMaskScan: timeKernel(() => harness.runAwakeIteration(false)),
    };

    if (scale.label === 'medium') {
      const alloc = await sampleAllocations(
        () => {
          harness.runPrepareContacts(true);
          harness.runSolveContacts(10, true);
          harness.runIntegrate(1 / 240);
        },
        { warmupSteps: 60, steps: 200, samplingInterval: 512 },
      );
      solveAllocBytesPerStep = alloc.bytesPerStep;
    }
  }

  return { kind, scales: results, mediumStepAllocBytesPerStep: solveAllocBytesPerStep };
};

const { values } = parseArgs({
  options: {
    mode: { type: 'string', default: 'suite' },
    layout: { type: 'string' },
    rounds: { type: 'string', default: '3' },
    out: { type: 'string' },
  },
});

const worktreeRoot = resolve(import.meta.dirname, '../../..');

const main = async () => {
  if (values.mode === 'single') {
    const kind = (values.layout ?? 'obj-f64') as LayoutKind;
    const res = await runSingleLayout(kind);
    console.log(JSON.stringify(res));

    return;
  }

  const rounds = Math.max(1, Number(values.rounds));
  const scriptPath = resolve(import.meta.dirname, 'data-layout-bench.ts');
  const candidates = LAYOUT_KINDS.map(kind => ({ id: kind, args: ['--mode', 'single', '--layout', kind] }));

  type SingleResult = Awaited<ReturnType<typeof runSingleLayout>>;
  const fresh = runFreshProcessComparison<SingleResult>(scriptPath, candidates, { rounds, cwd: worktreeRoot });

  const aggregated: Record<
    string,
    {
      scales: Record<string, Record<string, { medianMs: number; p95Ms: number; spanMs: number; runMediansMs: number[] }>>;
      mediumAllocBytesPerStep: number;
    }
  > = {};

  for (const kind of LAYOUT_KINDS) {
    const runs = fresh.resultsByCandidate[kind]!;
    const scalesOut: Record<string, Record<string, { medianMs: number; p95Ms: number; spanMs: number; runMediansMs: number[] }>> = {};

    for (const scaleLabel of Object.keys(runs[0]!.scales)) {
      scalesOut[scaleLabel] = {};

      for (const kernel of Object.keys(runs[0]!.scales[scaleLabel]!)) {
        const meds = runs.map(r => r.scales[scaleLabel]![kernel]!.medianMs);
        const p95s = runs.map(r => r.scales[scaleLabel]![kernel]!.p95Ms);
        const ms = computeStats(meds);
        scalesOut[scaleLabel]![kernel] = {
          medianMs: ms.medianMs,
          p95Ms: computeStats(p95s).medianMs,
          spanMs: ms.maxMs - ms.minMs,
          runMediansMs: meds,
        };
      }
    }

    aggregated[kind] = {
      scales: scalesOut,
      mediumAllocBytesPerStep: computeStats(runs.map(r => r.mediumStepAllocBytesPerStep)).medianMs,
    };
  }

  const bvh = [64, 512, 4096].map(n => benchBroadphaseBvh(n, 777));
  const lifecycle = [64, 512, 4096].map(n => benchLifecycleAndGatherScatter(n));

  const payload = {
    provenance: collectProvenance(worktreeRoot),
    rounds,
    orderPerRound: fresh.orderPerRound,
    layouts: aggregated,
    broadphaseBvh: bvh,
    lifecycleAndGatherScatter: lifecycle,
  };

  const outPath = values.out ? resolve(values.out) : resolve(worktreeRoot, '.workspace/physics-modernization-results/data-layout.json');
  writeJsonArtifact(outPath, payload);
  console.log(JSON.stringify({ ok: true, outPath, layouts: LAYOUT_KINDS.length, rounds }));
};

await main();
