import type { QuaternionLike } from '@codexo/exojs/spatial';

import type { CookedConvexMeta } from './ConvexMetadata';
import type { Hull } from './geometry';

export const isConvexSatPair = (x: Hull, y: Hull): boolean =>
  (x.meta !== null || y.meta !== null) && (x.meta !== null || x.box) && (y.meta !== null || y.box);

/** Feature class of a SAT separating or minimum-penetration axis. */
export const SatAxisKind = {
  none: 0,
  faceA: 1,
  faceB: 2,
  edge: 3,
} as const;
export type SatAxisKind = (typeof SatAxisKind)[keyof typeof SatAxisKind];

/** Optional counters for narrowphase qualification and instrumentation. */
export interface SatCounters {
  faceTestsTotal: number;
  faceTestsEliminated: number;
  edgePairsTotal: number;
  edgePairsEliminatedGauss: number;
  edgePairsEliminatedSphere: number;
  edgePairsEvaluated: number;
  supportQueries: number;
  hillClimbQueries: number;
  hillClimbFallbacks: number;
  earlyExits: number;
  cacheHits: number;
  clipCalls: number;
  edgeWitnessCalls: number;
  edgeWitnessFastPath: number;
}

export const createSatCounters = (): SatCounters => ({
  faceTestsTotal: 0,
  faceTestsEliminated: 0,
  edgePairsTotal: 0,
  edgePairsEliminatedGauss: 0,
  edgePairsEliminatedSphere: 0,
  edgePairsEvaluated: 0,
  supportQueries: 0,
  hillClimbQueries: 0,
  hillClimbFallbacks: 0,
  earlyExits: 0,
  cacheHits: 0,
  clipCalls: 0,
  edgeWitnessCalls: 0,
  edgeWitnessFastPath: 0,
});

/** Configuration options for local-space convex SAT evaluation. */
export interface SatOptions {
  readonly useInscribedSphereCulling?: boolean;
  readonly useGaussMapPruning?: boolean;
  readonly useHillClimbing?: boolean;
  readonly hillClimbThreshold?: number;
  readonly useCachedAxis?: boolean;
  /** Signed separation threshold for early exit (0 for discrete, >0 for speculative). */
  readonly earlyExitMargin?: number;
  readonly counters?: SatCounters;
}

export const DEFAULT_HILL_CLIMB_THRESHOLD = 32;
export const EDGE_TIE_EPS = 1e-12;

/**
 * Caller-owned persistent separating-axis and support-vertex cache for one collider pair.
 *
 * Ownership contract:
 * - Owned explicitly by a world-owned ConvexPairCacheStore or Pair record, never in module globals.
 * - Retested against current geometry and margin on every query; a cached overlap never proves contact.
 * - Must be reset when either shape changes, a collider is removed, or frames become incompatible.
 */
export class ConvexPairCache {
  public kind: SatAxisKind = SatAxisKind.none;
  public idxA = 0;
  public idxB = 0;
  public hintA = 0;
  public hintB = 0;
  /** Opaque shape-identity tokens owned by the caller (e.g. CookedConvexMeta or shape object). */
  public tokenA: object | null = null;
  public tokenB: object | null = null;
  /** Caller-owned monotonic frame/step stamp for stale-entry eviction. */
  public stamp = -1;

  public reset(): void {
    this.kind = SatAxisKind.none;
    this.idxA = 0;
    this.idxB = 0;
    this.hintA = 0;
    this.hintB = 0;
    this.tokenA = null;
    this.tokenB = null;
    this.stamp = -1;
  }

  public isCompatible(tokenA: object, tokenB: object): boolean {
    return this.tokenA === tokenA && this.tokenB === tokenB;
  }

  /** Verify token identity and feature index bounds against active metadata. */
  public validateOrReset(tokenA: object, tokenB: object, a: CookedConvexMeta, b: CookedConvexMeta): boolean {
    if (this.tokenA !== tokenA || this.tokenB !== tokenB) {
      this.reset();
      this.tokenA = tokenA;
      this.tokenB = tokenB;

      return false;
    }

    const outOfBounds =
      (this.kind === SatAxisKind.faceA && (this.idxA < 0 || this.idxA >= a.faceCount)) ||
      (this.kind === SatAxisKind.faceB && (this.idxB < 0 || this.idxB >= b.faceCount)) ||
      (this.kind === SatAxisKind.edge && (this.idxA < 0 || this.idxA >= a.edgeCount || this.idxB < 0 || this.idxB >= b.edgeCount));

    if (outOfBounds) {
      this.kind = SatAxisKind.none;
      this.idxA = 0;
      this.idxB = 0;
    }

    if (this.hintA < 0 || this.hintA >= a.vertexCount) {
      this.hintA = 0;
    }

    if (this.hintB < 0 || this.hintB >= b.vertexCount) {
      this.hintB = 0;
    }

    return true;
  }
}

export interface CacheableBody {
  readonly id: number;
  readonly compound: { readonly children: readonly object[] } | null;
}

const MAX_POOLED_CACHES = 4096;

/**
 * World-owned persistent separating-axis cache table keyed by canonical collider object identity.
 *
 * Designed for future integration in PhysicsWorld3D without relying on dense body indices or
 * overlapping-only Pair objects (so separated broadphase candidates also retain hints).
 */
export class ConvexPairCacheStore {
  private readonly _byFirst = new Map<object, Map<object, ConvexPairCache>>();
  private readonly _bySecond = new Map<object, Set<object>>();
  private readonly _pool: ConvexPairCache[] = [];
  private _size = 0;

  private _recycle(entry: ConvexPairCache): void {
    entry.reset();

    if (this._pool.length < MAX_POOLED_CACHES) {
      this._pool.push(entry);
    }
  }

  public get size(): number {
    return this._size;
  }

  public get pooledCount(): number {
    return this._pool.length;
  }

  public get(colliderA: object, colliderB: object): ConvexPairCache | undefined {
    return this._byFirst.get(colliderA)?.get(colliderB);
  }

  public acquire(colliderA: object, colliderB: object, stamp: number): ConvexPairCache {
    let row = this._byFirst.get(colliderA);
    let entry = row?.get(colliderB);

    if (entry) {
      entry.stamp = stamp;

      return entry;
    }

    if (!row) {
      row = new Map<object, ConvexPairCache>();
      this._byFirst.set(colliderA, row);
    }

    let back = this._bySecond.get(colliderB);

    if (!back) {
      back = new Set<object>();
      this._bySecond.set(colliderB, back);
    }

    entry = this._pool.pop() ?? new ConvexPairCache();
    entry.reset();
    entry.stamp = stamp;
    row.set(colliderB, entry);
    back.add(colliderA);
    this._size++;

    return entry;
  }

  public invalidatePair(colliderA: object, colliderB: object): boolean {
    const row = this._byFirst.get(colliderA);
    const entry = row?.get(colliderB);

    if (!entry) {
      return false;
    }

    row!.delete(colliderB);

    if (row!.size === 0) {
      this._byFirst.delete(colliderA);
    }

    this._detachReverse(colliderA, colliderB);
    this._recycle(entry);
    this._size--;

    return true;
  }

  public invalidateCollider(collider: object): number {
    let removed = 0;
    const outgoing = this._byFirst.get(collider);

    if (outgoing) {
      for (const [other, entry] of outgoing) {
        this._detachReverse(collider, other);
        this._recycle(entry);
        removed++;
      }

      this._byFirst.delete(collider);
    }

    const incoming = this._bySecond.get(collider);

    if (incoming) {
      for (const first of incoming) {
        const row = this._byFirst.get(first);
        const entry = row?.get(collider);

        if (entry) {
          row!.delete(collider);

          if (row!.size === 0) {
            this._byFirst.delete(first);
          }

          this._recycle(entry);
          removed++;
        }
      }

      this._bySecond.delete(collider);
    }

    this._size -= removed;

    return removed;
  }

  public invalidateBody(body: CacheableBody): void {
    this.invalidateCollider(body);
    const children = body.compound?.children;

    if (children) {
      for (let i = 0; i < children.length; i++) {
        this.invalidateCollider(children[i]!);
      }
    }
  }

  public invalidateBodyPair(a: CacheableBody, b: CacheableBody): void {
    const first = a.id < b.id ? a : b;
    const second = a.id < b.id ? b : a;
    const firstChildren = first.compound?.children;
    const secondChildren = second.compound?.children;
    const nA = firstChildren?.length ?? 0;
    const nB = secondChildren?.length ?? 0;

    for (let i = -1; i < nA; i++) {
      const x = i < 0 ? first : firstChildren![i]!;

      for (let j = -1; j < nB; j++) {
        const y = j < 0 ? second : secondChildren![j]!;
        this.invalidatePair(x, y);
      }
    }
  }

  public pruneStale(minStamp: number): number {
    let removed = 0;

    for (const [first, row] of this._byFirst) {
      for (const [second, entry] of row) {
        if (entry.stamp < minStamp) {
          row.delete(second);
          this._detachReverse(first, second);
          this._recycle(entry);
          removed++;
        }
      }

      if (row.size === 0) {
        this._byFirst.delete(first);
      }
    }

    this._size -= removed;

    return removed;
  }

  public clear(): void {
    for (const row of this._byFirst.values()) {
      for (const entry of row.values()) {
        entry.reset();
      }
    }

    this._byFirst.clear();
    this._bySecond.clear();
    this._pool.length = 0;
    this._size = 0;
  }

  private _detachReverse(first: object, second: object): void {
    const back = this._bySecond.get(second);

    if (back) {
      back.delete(first);

      if (back.size === 0) {
        this._bySecond.delete(second);
      }
    }
  }
}

// ============================================================================
// Immutable read-only box topology shared across per-instance box scratch views
// ============================================================================
interface BoxTopology {
  readonly fnx: Float64Array;
  readonly fny: Float64Array;
  readonly fnz: Float64Array;
  readonly faceOffsets: Uint16Array;
  readonly faceVerts: Uint16Array;
  readonly edgeV0: Uint16Array;
  readonly edgeV1: Uint16Array;
  readonly edgeF0: Uint16Array;
  readonly edgeF1: Uint16Array;
  readonly edx: Float64Array;
  readonly edy: Float64Array;
  readonly edz: Float64Array;
  readonly adjOffsets: Uint16Array;
  readonly adjNeighbors: Uint16Array;
}

const BOX_FACE_LOOPS: ReadonlyArray<readonly number[]> = [
  [0, 4, 6, 2],
  [1, 3, 7, 5],
  [0, 1, 5, 4],
  [2, 6, 7, 3],
  [0, 2, 3, 1],
  [4, 5, 7, 6],
];
const BOX_EDGE_PAIRS = [0, 1, 2, 3, 4, 5, 6, 7, 0, 2, 1, 3, 4, 6, 5, 7, 0, 4, 1, 5, 2, 6, 3, 7] as const;

const createBoxTopology = (): BoxTopology => {
  const fnx = new Float64Array([-1, 1, 0, 0, 0, 0]);
  const fny = new Float64Array([0, 0, -1, 1, 0, 0]);
  const fnz = new Float64Array([0, 0, 0, 0, -1, 1]);
  const faceOffsets = new Uint16Array([0, 4, 8, 12, 16, 20, 24]);
  const faceVerts = new Uint16Array(24);
  const halfEdgeFace = new Map<number, number>();
  const adjSets: Array<Set<number>> = Array.from({ length: 8 }, () => new Set<number>());
  let cursor = 0;

  for (let f = 0; f < 6; f++) {
    const loop = BOX_FACE_LOOPS[f]!;

    for (let k = 0; k < 4; k++) {
      const a = loop[k]!;
      const b = loop[(k + 1) & 3]!;
      faceVerts[cursor++] = a;
      halfEdgeFace.set(a * 16 + b, f);
      adjSets[a]!.add(b);
      adjSets[b]!.add(a);
    }
  }

  const edgeV0 = new Uint16Array(12);
  const edgeV1 = new Uint16Array(12);
  const edgeF0 = new Uint16Array(12);
  const edgeF1 = new Uint16Array(12);
  const edx = new Float64Array(12);
  const edy = new Float64Array(12);
  const edz = new Float64Array(12);

  for (let e = 0; e < 12; e++) {
    const a = BOX_EDGE_PAIRS[e * 2]!;
    const b = BOX_EDGE_PAIRS[e * 2 + 1]!;
    const forwardFace = halfEdgeFace.get(a * 16 + b)!;
    const reverseFace = halfEdgeFace.get(b * 16 + a)!;
    const ux = (b & 1 ? 1 : -1) - (a & 1 ? 1 : -1);
    const uy = (b & 2 ? 1 : -1) - (a & 2 ? 1 : -1);
    const uz = (b & 4 ? 1 : -1) - (a & 4 ? 1 : -1);
    const inv = 1 / Math.hypot(ux, uy, uz);
    const dx = ux * inv;
    const dy = uy * inv;
    const dz = uz * inv;
    const cx = fny[reverseFace]! * fnz[forwardFace]! - fnz[reverseFace]! * fny[forwardFace]!;
    const cy = fnz[reverseFace]! * fnx[forwardFace]! - fnx[reverseFace]! * fnz[forwardFace]!;
    const cz = fnx[reverseFace]! * fny[forwardFace]! - fny[reverseFace]! * fnx[forwardFace]!;
    edgeV0[e] = a;
    edgeV1[e] = b;
    edx[e] = dx;
    edy[e] = dy;
    edz[e] = dz;

    if (cx * dx + cy * dy + cz * dz >= 0) {
      edgeF0[e] = forwardFace;
      edgeF1[e] = reverseFace;
    } else {
      edgeF0[e] = reverseFace;
      edgeF1[e] = forwardFace;
    }
  }

  const adjOffsets = new Uint16Array(9);
  const adjNeighbors = new Uint16Array(24);
  let adjCursor = 0;

  for (let i = 0; i < 8; i++) {
    adjOffsets[i] = adjCursor;

    for (const nb of adjSets[i]!) {
      adjNeighbors[adjCursor++] = nb;
    }
  }

  adjOffsets[8] = adjCursor;

  return Object.freeze({
    fnx,
    fny,
    fnz,
    faceOffsets,
    faceVerts,
    edgeV0,
    edgeV1,
    edgeF0,
    edgeF1,
    edx,
    edy,
    edz,
    adjOffsets,
    adjNeighbors,
  });
};

const BOX_TOPO = createBoxTopology();

export interface MutableBoxMeta extends CookedConvexMeta {
  outerRadius: number;
  inRadius: number;
}

const createBoxMetaScratch = (): MutableBoxMeta => {
  const vx = new Float64Array(8);
  const vy = new Float64Array(8);
  const vz = new Float64Array(8);
  const fd = new Float64Array(6);

  return {
    vertexCount: 8,
    faceCount: 6,
    edgeCount: 12,
    vx,
    vy,
    vz,
    fnx: BOX_TOPO.fnx,
    fny: BOX_TOPO.fny,
    fnz: BOX_TOPO.fnz,
    fd,
    faceOffsets: BOX_TOPO.faceOffsets,
    faceVerts: BOX_TOPO.faceVerts,
    edgeV0: BOX_TOPO.edgeV0,
    edgeV1: BOX_TOPO.edgeV1,
    edgeF0: BOX_TOPO.edgeF0,
    edgeF1: BOX_TOPO.edgeF1,
    edx: BOX_TOPO.edx,
    edy: BOX_TOPO.edy,
    edz: BOX_TOPO.edz,
    adjOffsets: BOX_TOPO.adjOffsets,
    adjNeighbors: BOX_TOPO.adjNeighbors,
    outerRadius: 0,
    inCenterX: 0,
    inCenterY: 0,
    inCenterZ: 0,
    inRadius: 0,
    memoryBytes: vx.byteLength * 3 + fd.byteLength,
  };
};

/** Populate a caller-owned box metadata scratch view from box half-extents with zero allocations. */
export const fillBoxMeta = (meta: MutableBoxMeta, hx: number, hy: number, hz: number): CookedConvexMeta => {
  const { vx, vy, vz, fd } = meta;
  vx[0] = -hx;
  vx[1] = hx;
  vx[2] = -hx;
  vx[3] = hx;
  vx[4] = -hx;
  vx[5] = hx;
  vx[6] = -hx;
  vx[7] = hx;
  vy[0] = -hy;
  vy[1] = -hy;
  vy[2] = hy;
  vy[3] = hy;
  vy[4] = -hy;
  vy[5] = -hy;
  vy[6] = hy;
  vy[7] = hy;
  vz[0] = -hz;
  vz[1] = -hz;
  vz[2] = -hz;
  vz[3] = -hz;
  vz[4] = hz;
  vz[5] = hz;
  vz[6] = hz;
  vz[7] = hz;
  fd[0] = hx;
  fd[1] = hx;
  fd[2] = hy;
  fd[3] = hy;
  fd[4] = hz;
  fd[5] = hz;
  meta.outerRadius = Math.hypot(hx, hy, hz);
  meta.inRadius = Math.max(0, Math.min(hx, hy, hz) * (1 - 64 * Number.EPSILON));

  return meta;
};

/**
 * Instance-owned, allocation-free scratch storage for local-space convex SAT,
 * support queries, clipping, and edge-witness generation.
 */
export class ConvexSatScratch {
  public bFnx: Float64Array<ArrayBuffer> = new Float64Array(64);
  public bFny: Float64Array<ArrayBuffer> = new Float64Array(64);
  public bFnz: Float64Array<ArrayBuffer> = new Float64Array(64);
  public bFaceDot: Float64Array<ArrayBuffer> = new Float64Array(64);
  public bEdx: Float64Array<ArrayBuffer> = new Float64Array(96);
  public bEdy: Float64Array<ArrayBuffer> = new Float64Array(96);
  public bEdz: Float64Array<ArrayBuffer> = new Float64Array(96);
  public bDxcX: Float64Array<ArrayBuffer> = new Float64Array(96);
  public bDxcY: Float64Array<ArrayBuffer> = new Float64Array(96);
  public bDxcZ: Float64Array<ArrayBuffer> = new Float64Array(96);

  public clipInX: Float64Array<ArrayBuffer> = new Float64Array(32);
  public clipInY: Float64Array<ArrayBuffer> = new Float64Array(32);
  public clipInZ: Float64Array<ArrayBuffer> = new Float64Array(32);
  public clipOutX: Float64Array<ArrayBuffer> = new Float64Array(32);
  public clipOutY: Float64Array<ArrayBuffer> = new Float64Array(32);
  public clipOutZ: Float64Array<ArrayBuffer> = new Float64Array(32);
  public readonly selected = new Int32Array(4);

  /** Reusable per-instance box metadata views (zero cooking, zero global state). */
  public readonly boxMetaA: MutableBoxMeta = createBoxMetaScratch();
  public readonly boxMetaB: MutableBoxMeta = createBoxMetaScratch();

  /**
   * Flat Float64 register spill buffer to avoid V8 HeapNumber boxing:
   *  [0..8]   R_A (row-major 3x3)
   *  [9..17]  R_B (row-major 3x3)
   *  [18..26] R_{B->A} = R_A^T * R_B
   *  [27..29] t_{B->A} = R_A^T * (pB - pA)
   *  [30]     bestSep / final separation
   *  [31..33] bestNormalLocal (A -> B in A's frame)
   *  [34..36] normalWorld (A -> B in world frame)
   *  [37]     last support value
   *  [38..40] dc (cB - cA in A's frame)
   *  [41]     sumInR
   *  [42]     fpTol
   *  [43]     cullBound
   *  [44]     cachedSep
   *  [45..47] cachedNormalLocal
   */
  public readonly f: Float64Array<ArrayBuffer> = new Float64Array(48);

  /**
   * Flat Int32 status/index fields:
   *  [0] colliding (0 or 1), [1] axisKind, [2] idxA, [3] idxB, [4] hintA, [5] hintB,
   *  [6] last support vertex index, [7] cachedFaceA, [8] cachedFaceB,
   *  [9] cachedFallbackKind, [10] cachedFallbackIdxA, [11] cachedFallbackIdxB
   */
  public readonly i: Int32Array<ArrayBuffer> = new Int32Array(12);

  public ensureFaceCapacity(count: number): void {
    if (count <= this.bFnx.length) {
      return;
    }

    let cap = this.bFnx.length;

    while (cap < count) {
      cap <<= 1;
    }

    this.bFnx = new Float64Array(cap);
    this.bFny = new Float64Array(cap);
    this.bFnz = new Float64Array(cap);
    this.bFaceDot = new Float64Array(cap);
  }

  public ensureEdgeCapacity(count: number): void {
    if (count <= this.bEdx.length) {
      return;
    }

    let cap = this.bEdx.length;

    while (cap < count) {
      cap <<= 1;
    }

    this.bEdx = new Float64Array(cap);
    this.bEdy = new Float64Array(cap);
    this.bEdz = new Float64Array(cap);
    this.bDxcX = new Float64Array(cap);
    this.bDxcY = new Float64Array(cap);
    this.bDxcZ = new Float64Array(cap);
  }

  public ensureClipCapacity(count: number): void {
    if (count <= this.clipInX.length) {
      return;
    }

    let cap = this.clipInX.length;

    while (cap < count) {
      cap <<= 1;
    }

    const resize = (src: Float64Array<ArrayBuffer>): Float64Array<ArrayBuffer> => {
      const dst = new Float64Array(cap);
      dst.set(src);

      return dst;
    };

    this.clipInX = resize(this.clipInX);
    this.clipInY = resize(this.clipInY);
    this.clipInZ = resize(this.clipInZ);
    this.clipOutX = new Float64Array(cap);
    this.clipOutY = new Float64Array(cap);
    this.clipOutZ = new Float64Array(cap);
  }

  public get separation(): number {
    return this.f[30]!;
  }

  public get colliding(): boolean {
    return this.i[0] === 1;
  }

  public get axisKind(): SatAxisKind {
    return this.i[1] as SatAxisKind;
  }

  public get idxA(): number {
    return this.i[2]!;
  }

  public get idxB(): number {
    return this.i[3]!;
  }

  public get hintA(): number {
    return this.i[4]!;
  }

  public get hintB(): number {
    return this.i[5]!;
  }

  public get normalLocalX(): number {
    return this.f[31]!;
  }

  public get normalLocalY(): number {
    return this.f[32]!;
  }

  public get normalLocalZ(): number {
    return this.f[33]!;
  }

  public get normalWorldX(): number {
    return this.f[34]!;
  }

  public get normalWorldY(): number {
    return this.f[35]!;
  }

  public get normalWorldZ(): number {
    return this.f[36]!;
  }
}

// ============================================================================
// Reusable support primitives (also building blocks for GJK / distance / casts)
// ============================================================================

/** Exact linear minimum support dot product along local direction (dx, dy, dz). */
export const supportMinLinear = (m: CookedConvexMeta, dx: number, dy: number, dz: number): number => {
  const vx = m.vx;
  const vy = m.vy;
  const vz = m.vz;
  const n = m.vertexCount;
  let best = vx[0]! * dx + vy[0]! * dy + vz[0]! * dz;

  for (let i = 1; i < n; i++) {
    const d = vx[i]! * dx + vy[i]! * dy + vz[i]! * dz;

    if (d < best) {
      best = d;
    }
  }

  return best;
};

/** Exact linear maximum support dot product along local direction (dx, dy, dz). */
export const supportMaxLinear = (m: CookedConvexMeta, dx: number, dy: number, dz: number): number => {
  const vx = m.vx;
  const vy = m.vy;
  const vz = m.vz;
  const n = m.vertexCount;
  let best = vx[0]! * dx + vy[0]! * dy + vz[0]! * dz;

  for (let i = 1; i < n; i++) {
    const d = vx[i]! * dx + vy[i]! * dy + vz[i]! * dz;

    if (d > best) {
      best = d;
    }
  }

  return best;
};

/** Exact linear minimum support returning value and storing vertex index in scratch.i[6]. */
export const supportMinLinearIndexed = (m: CookedConvexMeta, dx: number, dy: number, dz: number, scratch: ConvexSatScratch): number => {
  const vx = m.vx;
  const vy = m.vy;
  const vz = m.vz;
  const n = m.vertexCount;
  let best = vx[0]! * dx + vy[0]! * dy + vz[0]! * dz;
  let idx = 0;

  for (let i = 1; i < n; i++) {
    const d = vx[i]! * dx + vy[i]! * dy + vz[i]! * dz;

    if (d < best) {
      best = d;
      idx = i;
    }
  }

  scratch.f[37] = best;
  scratch.i[6] = idx;

  return best;
};

/** Exact linear maximum support returning value and storing vertex index in scratch.i[6]. */
export const supportMaxLinearIndexed = (m: CookedConvexMeta, dx: number, dy: number, dz: number, scratch: ConvexSatScratch): number => {
  const vx = m.vx;
  const vy = m.vy;
  const vz = m.vz;
  const n = m.vertexCount;
  let best = vx[0]! * dx + vy[0]! * dy + vz[0]! * dz;
  let idx = 0;

  for (let i = 1; i < n; i++) {
    const d = vx[i]! * dx + vy[i]! * dy + vz[i]! * dz;

    if (d > best) {
      best = d;
      idx = i;
    }
  }

  scratch.f[37] = best;
  scratch.i[6] = idx;

  return best;
};

/**
 * Adaptive vertex-adjacency hill climbing for minimum support along unit local direction (dx, dy, dz).
 * Falls back to exact linear scan on flat plateaus, near-tie ambiguity, or step-budget exhaustion.
 */
export const supportMinHillClimb = (
  m: CookedConvexMeta,
  dx: number,
  dy: number,
  dz: number,
  startIdx: number,
  scratch: ConvexSatScratch,
  counters?: SatCounters,
): number => {
  if (counters) {
    counters.hillClimbQueries++;
  }

  const vx = m.vx;
  const vy = m.vy;
  const vz = m.vz;
  const off = m.adjOffsets;
  const nbs = m.adjNeighbors;
  const n = m.vertexCount;
  let cur = startIdx >= 0 && startIdx < n ? startIdx : 0;
  let best = vx[cur]! * dx + vy[cur]! * dy + vz[cur]! * dz;
  const plateauEps = 64 * Number.EPSILON * (m.outerRadius + 1);

  for (let step = 0; step < n; step++) {
    let next = -1;
    let ambiguous = false;
    const end = off[cur + 1]!;

    for (let k = off[cur]!; k < end; k++) {
      const nb = nbs[k]!;
      const d = vx[nb]! * dx + vy[nb]! * dy + vz[nb]! * dz;

      if (d < best) {
        best = d;
        next = nb;
        ambiguous = false;
      } else if (next < 0 && d <= best + plateauEps) {
        ambiguous = true;
      }
    }

    if (next < 0) {
      if (ambiguous) {
        if (counters) {
          counters.hillClimbFallbacks++;
        }

        return supportMinLinearIndexed(m, dx, dy, dz, scratch);
      }

      scratch.f[37] = best;
      scratch.i[6] = cur;

      return best;
    }

    cur = next;
  }

  if (counters) {
    counters.hillClimbFallbacks++;
  }

  return supportMinLinearIndexed(m, dx, dy, dz, scratch);
};

export const evalSupportMinA = (
  a: CookedConvexMeta,
  nxA: number,
  nyA: number,
  nzA: number,
  useHcA: boolean,
  scratch: ConvexSatScratch,
  counters?: SatCounters,
): number => {
  if (counters) {
    counters.supportQueries++;
  }

  if (useHcA) {
    const v = supportMinHillClimb(a, nxA, nyA, nzA, scratch.i[4]!, scratch, counters);
    scratch.i[4] = scratch.i[6]!;

    return v;
  }

  return supportMinLinear(a, nxA, nyA, nzA);
};

export const evalSupportMaxA = (
  a: CookedConvexMeta,
  nxA: number,
  nyA: number,
  nzA: number,
  useHcA: boolean,
  scratch: ConvexSatScratch,
  counters?: SatCounters,
): number => {
  if (counters) {
    counters.supportQueries++;
  }

  if (useHcA) {
    const v = supportMinHillClimb(a, -nxA, -nyA, -nzA, scratch.i[4]!, scratch, counters);
    scratch.i[4] = scratch.i[6]!;

    return -v;
  }

  return supportMaxLinear(a, nxA, nyA, nzA);
};

export const evalSupportMinB = (
  b: CookedConvexMeta,
  nxA: number,
  nyA: number,
  nzA: number,
  useHcB: boolean,
  scratch: ConvexSatScratch,
  counters?: SatCounters,
): number => {
  if (counters) {
    counters.supportQueries++;
  }

  const f = scratch.f;
  const bx = f[18]! * nxA + f[21]! * nyA + f[24]! * nzA;
  const by = f[19]! * nxA + f[22]! * nyA + f[25]! * nzA;
  const bz = f[20]! * nxA + f[23]! * nyA + f[26]! * nzA;
  const projT = f[27]! * nxA + f[28]! * nyA + f[29]! * nzA;

  if (useHcB) {
    const v = supportMinHillClimb(b, bx, by, bz, scratch.i[5]!, scratch, counters);
    scratch.i[5] = scratch.i[6]!;

    return projT + v;
  }

  return projT + supportMinLinear(b, bx, by, bz);
};

export const evalSupportMaxB = (
  b: CookedConvexMeta,
  nxA: number,
  nyA: number,
  nzA: number,
  useHcB: boolean,
  scratch: ConvexSatScratch,
  counters?: SatCounters,
): number => {
  if (counters) {
    counters.supportQueries++;
  }

  const f = scratch.f;
  const bx = f[18]! * nxA + f[21]! * nyA + f[24]! * nzA;
  const by = f[19]! * nxA + f[22]! * nyA + f[25]! * nzA;
  const bz = f[20]! * nxA + f[23]! * nyA + f[26]! * nzA;
  const projT = f[27]! * nxA + f[28]! * nyA + f[29]! * nzA;

  if (useHcB) {
    const v = supportMinHillClimb(b, -bx, -by, -bz, scratch.i[5]!, scratch, counters);
    scratch.i[5] = scratch.i[6]!;

    return projT - v;
  }

  return projT + supportMaxLinear(b, bx, by, bz);
};

/** Write 3x3 column-basis rotation matrix from quaternion into `out[offset..offset+8]` (row-major). */
export const writeRotationMatrix = (q: QuaternionLike, out: Float64Array, offset: number): void => {
  let x = q.x;
  let y = q.y;
  let z = q.z;
  let w = q.w;
  const lenSq = x * x + y * y + z * z + w * w;

  if (Math.abs(lenSq - 1) > 1e-12 && lenSq > 0) {
    const inv = 1 / Math.sqrt(lenSq);
    x *= inv;
    y *= inv;
    z *= inv;
    w *= inv;
  }

  const x2 = x + x;
  const y2 = y + y;
  const z2 = z + z;
  const xx = x * x2;
  const xy = x * y2;
  const xz = x * z2;
  const yy = y * y2;
  const yz = y * z2;
  const zz = z * z2;
  const wx = w * x2;
  const wy = w * y2;
  const wz = w * z2;
  out[offset] = 1 - (yy + zz);
  out[offset + 1] = xy - wz;
  out[offset + 2] = xz + wy;
  out[offset + 3] = xy + wz;
  out[offset + 4] = 1 - (xx + zz);
  out[offset + 5] = yz - wx;
  out[offset + 6] = xz - wy;
  out[offset + 7] = yz + wx;
  out[offset + 8] = 1 - (xx + yy);
};
