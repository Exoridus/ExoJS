import type { QuaternionLike } from '#math/Quaternion';
import type { Vector3Like as V } from '#math/Vector3';

import { DEFAULT_HILL_CLIMB_THRESHOLD, writeRotationMatrix } from './ConvexCache';
import type { CookedConvexMeta } from './ConvexMetadata';
import type { Hull } from './geometry';

/** Supported convex or open-triangle shape kinds for local-space support and distance queries. */
export const SupportShapeKind = {
  sphere: 0,
  capsule: 1,
  box: 2,
  convex: 3,
  triangle: 4,
} as const;
export type SupportShapeKind = (typeof SupportShapeKind)[keyof typeof SupportShapeKind];

/** Explicit convergence status returned by distance queries. */
export const DistanceStatus = {
  separated: 0,
  overlapping: 1,
  maxIterations: 2,
  degenerate: 3,
} as const;
export type DistanceStatus = (typeof DistanceStatus)[keyof typeof DistanceStatus];

/** Selectable distance solver algorithm for production execution and differential testing. */
export const DistanceAlgorithm = {
  auto: 0,
  conventional: 1,
  signedVolume: 2,
  accelerated: 3,
} as const;
export type DistanceAlgorithm = (typeof DistanceAlgorithm)[keyof typeof DistanceAlgorithm];

/**
 * Reusable, allocation-free descriptor for any convex solid or open triangle.
 *
 * Spheres and capsules decompose into a core (point or Y-segment) plus a spherical
 * Minkowski margin `radius`, allowing exact Euclidean distance convergence in 1-3 iterations.
 * Open triangles set `isOpenSurface = true` and must never assume closed-solid thickness.
 */
export interface SupportShapeDesc {
  kind: SupportShapeKind;
  /** Spherical Minkowski margin (sphere/capsule radius; 0 for box/convex/triangle). */
  radius: number;
  /** Capsule shaft half-length along local Y (0 for other shapes). */
  halfHeight: number;
  /** Box half-extents in local coordinates. */
  hx: number;
  hy: number;
  hz: number;
  /** Cooked polyhedral metadata for convex hulls (null for primitives/triangles). */
  meta: CookedConvexMeta | null;
  /** Open triangle vertices in the triangle's local frame (usually world-relative). */
  t0x: number;
  t0y: number;
  t0z: number;
  t1x: number;
  t1y: number;
  t1z: number;
  t2x: number;
  t2y: number;
  t2z: number;
  /** True for open surface triangles (zero thickness, two-sided). */
  isOpenSurface: boolean;
  /** Conservative outer bounding radius around local origin. */
  outerRadius: number;
}

export const createSupportShapeDesc = (): SupportShapeDesc => ({
  kind: SupportShapeKind.sphere,
  radius: 0,
  halfHeight: 0,
  hx: 0,
  hy: 0,
  hz: 0,
  meta: null,
  t0x: 0,
  t0y: 0,
  t0z: 0,
  t1x: 0,
  t1y: 0,
  t1z: 0,
  t2x: 0,
  t2y: 0,
  t2z: 0,
  isOpenSurface: false,
  outerRadius: 0,
});

export const fillSupportSphere = (radius: number, dst: SupportShapeDesc): SupportShapeDesc => {
  dst.kind = SupportShapeKind.sphere;
  dst.radius = radius;
  dst.halfHeight = 0;
  dst.hx = 0;
  dst.hy = 0;
  dst.hz = 0;
  dst.meta = null;
  dst.isOpenSurface = false;
  dst.outerRadius = radius;

  return dst;
};

export const fillSupportCapsule = (radius: number, halfHeight: number, dst: SupportShapeDesc): SupportShapeDesc => {
  dst.kind = SupportShapeKind.capsule;
  dst.radius = radius;
  dst.halfHeight = halfHeight;
  dst.hx = 0;
  dst.hy = halfHeight;
  dst.hz = 0;
  dst.meta = null;
  dst.isOpenSurface = false;
  dst.outerRadius = radius + halfHeight;

  return dst;
};

export const fillSupportBox = (hx: number, hy: number, hz: number, dst: SupportShapeDesc): SupportShapeDesc => {
  dst.kind = SupportShapeKind.box;
  dst.radius = 0;
  dst.halfHeight = 0;
  dst.hx = hx;
  dst.hy = hy;
  dst.hz = hz;
  dst.meta = null;
  dst.isOpenSurface = false;
  dst.outerRadius = Math.hypot(hx, hy, hz);

  return dst;
};

export const fillSupportConvex = (meta: CookedConvexMeta, dst: SupportShapeDesc): SupportShapeDesc => {
  dst.kind = SupportShapeKind.convex;
  dst.radius = 0;
  dst.halfHeight = 0;
  dst.hx = 0;
  dst.hy = 0;
  dst.hz = 0;
  dst.meta = meta;
  dst.isOpenSurface = false;
  dst.outerRadius = meta.outerRadius;

  return dst;
};

export const fillSupportTriangle = (t0: V, t1: V, t2: V, dst: SupportShapeDesc): SupportShapeDesc => {
  dst.kind = SupportShapeKind.triangle;
  dst.radius = 0;
  dst.halfHeight = 0;
  dst.hx = 0;
  dst.hy = 0;
  dst.hz = 0;
  dst.meta = null;
  dst.t0x = t0.x;
  dst.t0y = t0.y;
  dst.t0z = t0.z;
  dst.t1x = t1.x;
  dst.t1y = t1.y;
  dst.t1z = t1.z;
  dst.t2x = t2.x;
  dst.t2y = t2.y;
  dst.t2z = t2.z;
  dst.isOpenSurface = true;
  dst.outerRadius = Math.max(Math.hypot(t0.x, t0.y, t0.z), Math.hypot(t1.x, t1.y, t1.z), Math.hypot(t2.x, t2.y, t2.z));

  return dst;
};

/** Populate a SupportShapeDesc directly from an existing Hull collider with zero allocations. */
export const fillSupportFromHull = (hull: Hull, dst: SupportShapeDesc): SupportShapeDesc => {
  if (hull.meta) {
    return fillSupportConvex(hull.meta, dst);
  }

  if (hull.box) {
    return fillSupportBox(hull.extent[0]!, hull.extent[1]!, hull.extent[2]!, dst);
  }

  if (hull.half > 0) {
    return fillSupportCapsule(hull.radius, hull.half, dst);
  }

  return fillSupportSphere(hull.radius, dst);
};

/**
 * Caller-owned, zero-global-state scratch buffer for local-space support and GJK distance queries.
 *
 * Float buffer `f` layout (64 Float64 entries):
 *  [0..8]   R_A (row-major 3x3)
 *  [9..17]  R_B (row-major 3x3)
 *  [18..26] R_{B->A} = R_A^T * R_B
 *  [27..29] t_{B->A} = R_A^T * (pB - pA)
 *  [30]     distance (Euclidean >= 0 when separated, 0 when overlapping)
 *  [31..33] localNormal (unit A -> B in A's frame)
 *  [34..36] normalWorld (unit A -> B in world frame)
 *  [37..39] pointAWorld (closest witness on A in world frame)
 *  [40..42] pointBWorld (closest witness on B in world frame)
 *  [43..45] localPointA (closest witness on A in A's frame)
 *  [46..48] localPointB (closest witness on B in A's frame)
 *  [49..51] temp support point A (A-local)
 *  [52..54] temp support point B (B-local)
 *  [55..57] temp v (closest point on simplex in A-local)
 *  [58]     coreDistance (distance between uninflated cores)
 *  [59]     penetrationMargin (rA + rB - coreDistance when cores separated but margins overlap; 0 otherwise)
 *  [60..62] warmStartDirLocal (optional search direction in A-local frame)
 *  [63]     lastDualGap
 *  [64]     distanceLowerBound (certified lower bound along normalWorld including FP safety margin)
 *  [65]     distanceUpperBound (primal upper bound + FP safety margin)
 *  [66]     fpMargin (conservative IEEE-754 safety margin applied to bounds)
 *  [67]     rawDualPlaneSeparation (uncapped exact separating-plane gap along normalWorld)
 *
 * Int buffer `i` layout (16 Int32 entries):
 *  [0] status (DistanceStatus)
 *  [1] iterations
 *  [2] supportQueries
 *  [3] hintA
 *  [4] hintB
 *  [5] simplexSize (1..4)
 *  [6] usedFallback (0 or 1)
 *  [7] usedFastPath (0 or 1)
 *  [8] algorithmUsed (DistanceAlgorithm)
 *  [9] lastSupportIdA
 *  [10] lastSupportIdB
 *  [11] momentumAccepted
 *  [12] momentumRejected
 */
export class ConvexDistanceScratch {
  public readonly f: Float64Array<ArrayBuffer> = new Float64Array(68);
  public readonly i: Int32Array<ArrayBuffer> = new Int32Array(16);

  // Simplex storage (up to 4 vertices, newest appended at index `size`).
  public readonly sAx: Float64Array<ArrayBuffer> = new Float64Array(4);
  public readonly sAy: Float64Array<ArrayBuffer> = new Float64Array(4);
  public readonly sAz: Float64Array<ArrayBuffer> = new Float64Array(4);
  public readonly sBx: Float64Array<ArrayBuffer> = new Float64Array(4);
  public readonly sBy: Float64Array<ArrayBuffer> = new Float64Array(4);
  public readonly sBz: Float64Array<ArrayBuffer> = new Float64Array(4);
  public readonly sWx: Float64Array<ArrayBuffer> = new Float64Array(4);
  public readonly sWy: Float64Array<ArrayBuffer> = new Float64Array(4);
  public readonly sWz: Float64Array<ArrayBuffer> = new Float64Array(4);
  public readonly sLambda: Float64Array<ArrayBuffer> = new Float64Array(4);
  public readonly sIdA: Int32Array<ArrayBuffer> = new Int32Array(4);
  public readonly sIdB: Int32Array<ArrayBuffer> = new Int32Array(4);

  // Scratch sub-simplex storage for evaluating candidate faces/edges without heap allocations.
  public readonly tmpIdx: Int32Array<ArrayBuffer> = new Int32Array(4);
  public readonly tmpLambda: Float64Array<ArrayBuffer> = new Float64Array(4);
  public readonly bestIdx: Int32Array<ArrayBuffer> = new Int32Array(4);
  public readonly bestLambda: Float64Array<ArrayBuffer> = new Float64Array(4);

  public readonly shapeA: SupportShapeDesc = createSupportShapeDesc();
  public readonly shapeB: SupportShapeDesc = createSupportShapeDesc();

  public get status(): DistanceStatus {
    return this.i[0] as DistanceStatus;
  }

  public get distance(): number {
    return this.f[30]!;
  }

  /** Mathematically certified lower bound on separation along normalWorld, including IEEE-754 FP margin. */
  public get distanceLowerBound(): number {
    return this.f[64]!;
  }

  /** Conservative upper bound on Euclidean separation (primal witness distance + FP margin). */
  public get distanceUpperBound(): number {
    return this.f[65]!;
  }

  /** Conservative IEEE-754 floating-point safety margin subtracted from distanceLowerBound. */
  public get fpMargin(): number {
    return this.f[66]!;
  }

  /** Last GJK primal-dual gap (m^2). */
  public get dualGap(): number {
    return this.f[63]!;
  }

  public get coreDistance(): number {
    return this.f[58]!;
  }

  public get penetrationMargin(): number {
    return this.f[59]!;
  }

  public get iterations(): number {
    return this.i[1]!;
  }

  public get supportQueries(): number {
    return this.i[2]!;
  }

  public get hintA(): number {
    return this.i[3]!;
  }

  public get hintB(): number {
    return this.i[4]!;
  }

  public get simplexSize(): number {
    return this.i[5]!;
  }

  public get usedFallback(): boolean {
    return this.i[6] === 1;
  }

  public get usedFastPath(): boolean {
    return this.i[7] === 1;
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

  public get witnessAx(): number {
    return this.f[37]!;
  }

  public get witnessAy(): number {
    return this.f[38]!;
  }

  public get witnessAz(): number {
    return this.f[39]!;
  }

  public get witnessBx(): number {
    return this.f[40]!;
  }

  public get witnessBy(): number {
    return this.f[41]!;
  }

  public get witnessBz(): number {
    return this.f[42]!;
  }
}

/**
 * Compute world rotation matrices R_A, R_B and relative transform T_{B->A} = (R_A^T * R_B, R_A^T * (pB - pA))
 * directly into `f[0..29]` to maintain precision at arbitrarily large world coordinates.
 */
export const prepareRelativeTransform = (pA: V, qA: QuaternionLike, pB: V, qB: QuaternionLike, f: Float64Array): void => {
  writeRotationMatrix(qA, f, 0);
  writeRotationMatrix(qB, f, 9);

  const a00 = f[0]!;
  const a01 = f[1]!;
  const a02 = f[2]!;
  const a10 = f[3]!;
  const a11 = f[4]!;
  const a12 = f[5]!;
  const a20 = f[6]!;
  const a21 = f[7]!;
  const a22 = f[8]!;

  const b00 = f[9]!;
  const b01 = f[10]!;
  const b02 = f[11]!;
  const b10 = f[12]!;
  const b11 = f[13]!;
  const b12 = f[14]!;
  const b20 = f[15]!;
  const b21 = f[16]!;
  const b22 = f[17]!;

  // R_{B->A} = R_A^T * R_B
  f[18] = a00 * b00 + a10 * b10 + a20 * b20;
  f[19] = a00 * b01 + a10 * b11 + a20 * b21;
  f[20] = a00 * b02 + a10 * b12 + a20 * b22;
  f[21] = a01 * b00 + a11 * b10 + a21 * b20;
  f[22] = a01 * b01 + a11 * b11 + a21 * b21;
  f[23] = a01 * b02 + a11 * b12 + a21 * b22;
  f[24] = a02 * b00 + a12 * b10 + a22 * b20;
  f[25] = a02 * b01 + a12 * b11 + a22 * b21;
  f[26] = a02 * b02 + a12 * b12 + a22 * b22;

  const dx = pB.x - pA.x;
  const dy = pB.y - pA.y;
  const dz = pB.z - pA.z;
  f[27] = a00 * dx + a10 * dy + a20 * dz;
  f[28] = a01 * dx + a11 * dy + a21 * dz;
  f[29] = a02 * dx + a12 * dy + a22 * dz;
};

/** Exact linear maximum support vertex index on a cooked convex hull along local direction (dx, dy, dz). */
export const supportVertexLinear = (meta: CookedConvexMeta, dx: number, dy: number, dz: number): number => {
  const vx = meta.vx;
  const vy = meta.vy;
  const vz = meta.vz;
  const n = meta.vertexCount;
  let best = vx[0]! * dx + vy[0]! * dy + vz[0]! * dz;
  let idx = 0;

  for (let i = 1; i < n; i++) {
    const d = vx[i]! * dx + vy[i]! * dy + vz[i]! * dz;

    if (d > best) {
      best = d;
      idx = i;
    }
  }

  return idx;
};

/**
 * Adjacency-guided hill climbing for maximum support vertex on large convex hulls,
 * with exact linear fallback on plateaus, near-ties, or step-budget exhaustion.
 */
export const supportVertexHillClimb = (meta: CookedConvexMeta, dx: number, dy: number, dz: number, startIdx: number): number => {
  const vx = meta.vx;
  const vy = meta.vy;
  const vz = meta.vz;
  const off = meta.adjOffsets;
  const nbs = meta.adjNeighbors;
  const n = meta.vertexCount;
  let cur = startIdx >= 0 && startIdx < n ? startIdx : 0;
  let best = vx[cur]! * dx + vy[cur]! * dy + vz[cur]! * dz;
  const dLen = Math.hypot(dx, dy, dz);
  const plateauEps = 64 * Number.EPSILON * (meta.outerRadius * dLen + 1);

  for (let step = 0; step < n; step++) {
    let next = -1;
    let ambiguous = false;
    const end = off[cur + 1]!;

    for (let k = off[cur]!; k < end; k++) {
      const nb = nbs[k]!;
      const d = vx[nb]! * dx + vy[nb]! * dy + vz[nb]! * dz;

      if (d > best + plateauEps) {
        best = d;
        next = nb;
        ambiguous = false;
      } else if (d >= best - plateauEps) {
        ambiguous = true;
      }
    }

    if (next >= 0) {
      cur = next;
    } else if (!ambiguous) {
      return cur;
    } else {
      return supportVertexLinear(meta, dx, dy, dz);
    }
  }

  return supportVertexLinear(meta, dx, dy, dz);
};

/**
 * Evaluate the local-space support point of the uninflated core of `shape` along `(dx, dy, dz)`.
 * Writes `(sx, sy, sz)` into `f[outOff..outOff+2]` and returns the discrete feature/vertex ID.
 */
export const evalCoreSupportLocal = (
  shape: SupportShapeDesc,
  dx: number,
  dy: number,
  dz: number,
  hint: number,
  useHillClimb: boolean,
  f: Float64Array,
  outOff: number,
): number => {
  switch (shape.kind) {
    case SupportShapeKind.sphere:
      f[outOff] = 0;
      f[outOff + 1] = 0;
      f[outOff + 2] = 0;

      return 0;
    case SupportShapeKind.capsule: {
      const sy = dy >= 0 ? shape.halfHeight : -shape.halfHeight;
      f[outOff] = 0;
      f[outOff + 1] = sy;
      f[outOff + 2] = 0;

      return dy >= 0 ? 1 : 0;
    }
    case SupportShapeKind.box: {
      const bx = dx >= 0 ? shape.hx : -shape.hx;
      const by = dy >= 0 ? shape.hy : -shape.hy;
      const bz = dz >= 0 ? shape.hz : -shape.hz;
      f[outOff] = bx;
      f[outOff + 1] = by;
      f[outOff + 2] = bz;

      return (dx >= 0 ? 1 : 0) | (dy >= 0 ? 2 : 0) | (dz >= 0 ? 4 : 0);
    }
    case SupportShapeKind.convex: {
      const meta = shape.meta!;
      const idx =
        useHillClimb && meta.vertexCount >= DEFAULT_HILL_CLIMB_THRESHOLD
          ? supportVertexHillClimb(meta, dx, dy, dz, hint)
          : supportVertexLinear(meta, dx, dy, dz);
      f[outOff] = meta.vx[idx]!;
      f[outOff + 1] = meta.vy[idx]!;
      f[outOff + 2] = meta.vz[idx]!;

      return idx;
    }
    case SupportShapeKind.triangle: {
      const d0 = shape.t0x * dx + shape.t0y * dy + shape.t0z * dz;
      const d1 = shape.t1x * dx + shape.t1y * dy + shape.t1z * dz;
      const d2 = shape.t2x * dx + shape.t2y * dy + shape.t2z * dz;

      if (d0 >= d1 && d0 >= d2) {
        f[outOff] = shape.t0x;
        f[outOff + 1] = shape.t0y;
        f[outOff + 2] = shape.t0z;

        return 0;
      }

      if (d1 >= d2) {
        f[outOff] = shape.t1x;
        f[outOff + 1] = shape.t1y;
        f[outOff + 2] = shape.t1z;

        return 1;
      }

      f[outOff] = shape.t2x;
      f[outOff + 1] = shape.t2y;
      f[outOff + 2] = shape.t2z;

      return 2;
    }
    default:
      f[outOff] = 0;
      f[outOff + 1] = 0;
      f[outOff + 2] = 0;

      return 0;
  }
};

/**
 * Evaluate the full local-space support point (including sphere/capsule inflation radius)
 * along `(dx, dy, dz)`. Useful for exact support-map verification and general bounds.
 */
export const evalFullSupportLocal = (
  shape: SupportShapeDesc,
  dx: number,
  dy: number,
  dz: number,
  hint: number,
  useHillClimb: boolean,
  f: Float64Array,
  outOff: number,
): number => {
  const id = evalCoreSupportLocal(shape, dx, dy, dz, hint, useHillClimb, f, outOff);

  if (shape.radius > 0) {
    const lenSq = dx * dx + dy * dy + dz * dz;

    if (lenSq > 1e-30) {
      const scale = shape.radius / Math.sqrt(lenSq);
      f[outOff] = f[outOff]! + dx * scale;
      f[outOff + 1] = f[outOff + 1]! + dy * scale;
      f[outOff + 2] = f[outOff + 2]! + dz * scale;
    } else {
      f[outOff] = f[outOff]! + shape.radius;
    }
  }

  return id;
};

/**
 * Evaluate Minkowski-difference core support W = A_core - B_core in A's local frame
 * along search direction `(dx, dy, dz)` (maximizing d . (a - b)).
 * Stores point A in `f[49..51]`, point B (in A's frame) in `f[52..54]`, and updates `scratch.i[9..10]`.
 */
export const evalMinkowskiCoreSupportInA = (
  shapeA: SupportShapeDesc,
  shapeB: SupportShapeDesc,
  dx: number,
  dy: number,
  dz: number,
  useHillClimb: boolean,
  scratch: ConvexDistanceScratch,
): void => {
  const f = scratch.f;
  const si = scratch.i;
  si[2] = si[2]! + 1;

  const idA = evalCoreSupportLocal(shapeA, dx, dy, dz, si[3]!, useHillClimb, f, 49);
  si[3] = idA;
  si[9] = idA;

  // Transform -d into B's local frame: dB = -R_{B->A}^T * d.
  const r00 = f[18]!;
  const r01 = f[19]!;
  const r02 = f[20]!;
  const r10 = f[21]!;
  const r11 = f[22]!;
  const r12 = f[23]!;
  const r20 = f[24]!;
  const r21 = f[25]!;
  const r22 = f[26]!;
  const dbx = -(r00 * dx + r10 * dy + r20 * dz);
  const dby = -(r01 * dx + r11 * dy + r21 * dz);
  const dbz = -(r02 * dx + r12 * dy + r22 * dz);

  const idB = evalCoreSupportLocal(shapeB, dbx, dby, dbz, si[4]!, useHillClimb, f, 52);
  si[4] = idB;
  si[10] = idB;

  // Transform B support point into A's local frame: pB_in_A = t_{B->A} + R_{B->A} * sB.
  const sbx = f[52]!;
  const sby = f[53]!;
  const sbz = f[54]!;
  f[52] = f[27]! + r00 * sbx + r01 * sby + r02 * sbz;
  f[53] = f[28]! + r10 * sbx + r11 * sby + r12 * sbz;
  f[54] = f[29]! + r20 * sbx + r21 * sby + r22 * sbz;
};
