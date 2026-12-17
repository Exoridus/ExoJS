import type { Body } from './Body';
import type { Child } from './Collider3D';
import { type Aabb3D } from './geometry';
import {
  estimateMaxAngularSpeed,
  fillSweptAabb,
  type HybridWorldHost,
  type LocalSweepScratch,
  needsBodyLocalSweep,
} from './HybridCcdBounds';
import type { Joint } from './Joint3D';
import { Vec } from './math';
import type { Pair } from './Pair';
import type { FrozenRotation } from './Rotation';

const ID_STRIDE = 0x4000000;
const TRI_ID_LIMIT = 0x20000;
const TRI_INDEX_LIMIT = 0x80000;

export const len3 = (x: number, y: number, z: number): number => {
  const s = x * x + y * y + z * z;

  return s < 1e150 ? Math.sqrt(s) : Math.hypot(x, y, z);
};

export const pairKey = (a: number, b: number): number | string => (a < ID_STRIDE && b < ID_STRIDE ? a * ID_STRIDE + b : `${a}:${b}`);

export const triPairKey = (x: number, y: number, tri: number): number | string => {
  const t = tri + 1;

  return x < TRI_ID_LIMIT && y < TRI_ID_LIMIT && t >= 0 && t < TRI_INDEX_LIMIT
    ? (x * TRI_ID_LIMIT + y) * TRI_INDEX_LIMIT + t
    : `${x}:${y}:${tri}`;
};

export interface PendingImpact {
  valid: boolean;
  tEvent: number;
  a: Body | null;
  b: Body | null;
  x: Body | Child | null;
  y: Body | Child | null;
  triIndex: number;
  sensor: boolean;
  nx: number;
  ny: number;
  nz: number;
  wx: number;
  wy: number;
  wz: number;
}

export const createPendingImpact = (): PendingImpact => ({
  valid: false,
  tEvent: Infinity,
  a: null,
  b: null,
  x: null,
  y: null,
  triIndex: -1,
  sensor: false,
  nx: 0,
  ny: 0,
  nz: 0,
  wx: 0,
  wy: 0,
  wz: 0,
});

export const collectImpactIslandJoints = (pairs: readonly Pair[], joints: Joint[], bodies: Body[], seen: Set<Body>): Joint[] => {
  joints.length = 0;
  bodies.length = 0;
  seen.clear();

  const pushBody = (body: Body): void => {
    if (body.invMass && !seen.has(body)) {
      seen.add(body);
      bodies.push(body);
    }
  };

  for (let i = 0; i < pairs.length; i++) {
    const p = pairs[i]!;
    pushBody(p.a);
    pushBody(p.b);
  }

  for (let i = 0; i < bodies.length; i++) {
    const cur = bodies[i]!;
    const list = cur.joints;

    if (!list) {
      continue;
    }

    for (let k = 0; k < list.length; k++) {
      const j = list[k]!;
      const other = j.other(cur);

      if (!other.active) {
        continue;
      }

      if (!joints.includes(j)) {
        j.refreshImpactPose();
        joints.push(j);
      }

      pushBody(other);
    }
  }

  return joints;
};

/**
 * Reusable conservative swept-connectivity partitioner for independent fractional TOI groups.
 *
 * Computes full-substep conservative swept AABBs for all active bodies, seeds BFS from bodies
 * requiring swept CCD, and closes transitively over joints, active contacts, and swept-AABB
 * overlaps. Any remaining deferred bodies are provably disjoint from the swept group over `[0, h]`
 * unless a subsequent impact expands a group member's swept bounds to touch them, in which case
 * `pullOverlappingDeferred` synchronizes and merges the newly reachable component at `elapsed`.
 */
export class SweptGroupPartition {
  public states = new Uint8Array(0);
  public flatBounds = new Float64Array(0);
  public deferredCount = 0;

  private _queue = new Int32Array(0);
  private readonly _tmpMin = new Vec();
  private readonly _tmpMax = new Vec();

  private _ensureCapacity(count: number): void {
    if (this.states.length < count) {
      const cap = Math.max(count, 64);
      this.states = new Uint8Array(cap);
      this.flatBounds = new Float64Array(cap * 6);
      this._queue = new Int32Array(cap);
    }
  }

  public build(
    host: HybridWorldHost,
    active: readonly Body[],
    h: number,
    admission: FrozenRotation,
    scratch: LocalSweepScratch,
    advanceSphere: (b: Body) => void,
    outGroup: Body[],
  ): void {
    const n = active.length;
    this._ensureCapacity(n);
    const states = this.states;
    const flat = this.flatBounds;
    const queue = this._queue;
    let qHead = 0;
    let qTail = 0;
    let nonStatic = 0;

    for (let i = 0; i < n; i++) {
      const b = active[i]!;

      if (b.ccd === 'static') {
        states[i] = 2;
        advanceSphere(b);
        continue;
      }

      nonStatic++;
      states[i] = 0;
      let escalated = needsBodyLocalSweep(host, b, active, h, scratch);
      let omegaMax = estimateMaxAngularSpeed(b);

      if (escalated && b.inertiaClass === 'triaxial') {
        admission.freeze(b, h);
        const turn = b.turn;
        const rate = admission.maxAngularSpeed + len3(turn.x, turn.y, turn.z);
        omegaMax = rate;
        escalated = needsBodyLocalSweep(host, b, active, h, scratch, rate);
      }

      fillSweptAabb(b, omegaMax, h, this._tmpMin, this._tmpMax);
      const o = i * 6;
      flat[o] = this._tmpMin.x;
      flat[o + 1] = this._tmpMin.y;
      flat[o + 2] = this._tmpMin.z;
      flat[o + 3] = this._tmpMax.x;
      flat[o + 4] = this._tmpMax.y;
      flat[o + 5] = this._tmpMax.z;

      if (escalated) {
        states[i] = 1;
        queue[qTail++] = i;
      }
    }

    qHead = this._expandBfs(active, n, qHead, qTail);
    this.deferredCount = nonStatic - qHead;
    outGroup.length = 0;

    for (let i = 0; i < qHead; i++) {
      outGroup.push(active[queue[i]!]!);
    }
  }

  /**
   * Pull any deferred body whose full-substep swept AABB overlaps `bounds` (plus its transitive
   * joint, contact, and swept-AABB component in the deferred set) into the swept group.
   */
  public pullOverlappingDeferred(active: readonly Body[], initialCount: number, bounds: Aabb3D, outPulled: Body[]): void {
    if (this.deferredCount === 0) {
      return;
    }

    const states = this.states;
    const flat = this.flatBounds;
    const queue = this._queue;
    const minX = bounds.min.x;
    const minY = bounds.min.y;
    const minZ = bounds.min.z;
    const maxX = bounds.max.x;
    const maxY = bounds.max.y;
    const maxZ = bounds.max.z;
    let qTail = 0;

    for (let i = 0; i < initialCount; i++) {
      if (states[i] !== 0) {
        continue;
      }

      const o = i * 6;

      if (
        maxX >= flat[o]! &&
        minX <= flat[o + 3]! &&
        maxY >= flat[o + 1]! &&
        minY <= flat[o + 4]! &&
        maxZ >= flat[o + 2]! &&
        minZ <= flat[o + 5]!
      ) {
        states[i] = 1;
        queue[qTail++] = i;
      }
    }

    if (qTail === 0) {
      return;
    }

    const total = this._expandBfs(active, initialCount, 0, qTail);
    this.deferredCount -= total;

    for (let i = 0; i < total; i++) {
      outPulled.push(active[queue[i]!]!);
    }
  }

  private _enqueueIfDeferred(active: readonly Body[], n: number, body: Body, tail: number): number {
    const s = body.slot;

    if (s >= 0 && s < n && active[s] === body && this.states[s] === 0) {
      this.states[s] = 1;
      this._queue[tail++] = s;
    }

    return tail;
  }

  private _expandBfs(active: readonly Body[], n: number, qHead: number, qTail: number): number {
    const states = this.states;
    const flat = this.flatBounds;
    const queue = this._queue;
    let head = qHead;
    let tail = qTail;

    while (head < tail) {
      const u = queue[head++]!;
      const bu = active[u]!;
      const joints = bu.joints;

      if (joints) {
        for (let k = 0; k < joints.length; k++) {
          tail = this._enqueueIfDeferred(active, n, joints[k]!.other(bu), tail);
        }
      }

      if (bu.links.size > 0) {
        for (const p of bu.links.values()) {
          tail = this._enqueueIfDeferred(active, n, p.a === bu ? p.b : p.a, tail);
        }
      }

      tail = this._enqueueSweptOverlaps(u, n, states, flat, tail);
    }

    return tail;
  }

  private _enqueueSweptOverlaps(u: number, n: number, states: Uint8Array, flat: Float64Array, tail: number): number {
    const uo = u * 6;
    const uMinX = flat[uo]!;
    const uMinY = flat[uo + 1]!;
    const uMinZ = flat[uo + 2]!;
    const uMaxX = flat[uo + 3]!;
    const uMaxY = flat[uo + 4]!;
    const uMaxZ = flat[uo + 5]!;

    for (let v = 0; v < n; v++) {
      if (states[v] !== 0) {
        continue;
      }

      const vo = v * 6;

      if (
        uMaxX >= flat[vo]! &&
        uMinX <= flat[vo + 3]! &&
        uMaxY >= flat[vo + 1]! &&
        uMinY <= flat[vo + 4]! &&
        uMaxZ >= flat[vo + 2]! &&
        uMinZ <= flat[vo + 5]!
      ) {
        states[v] = 1;
        this._queue[tail++] = v;
      }
    }

    return tail;
  }
}
