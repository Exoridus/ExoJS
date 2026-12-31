import type { QuaternionLike } from '#math/Quaternion';
import type { Vector3Like as V } from '#math/Vector3';

import { reduceSimplexSignedVolume, reduceSimplexVoronoi } from './convexSimplex';
import {
  type ConvexDistanceScratch,
  DistanceAlgorithm,
  DistanceStatus,
  evalMinkowskiCoreSupportInA,
  prepareRelativeTransform,
  type SupportShapeDesc,
  SupportShapeKind,
} from './convexSupport';

export interface DistanceOptions {
  readonly algorithm?: DistanceAlgorithm;
  readonly useFastPaths?: boolean;
  readonly useHillClimbing?: boolean;
  readonly maxIterations?: number;
  readonly relTol?: number;
  readonly absTol?: number;
  readonly warmStartDir?: V | null;
  readonly warmStartLocal?: boolean;
  readonly hintA?: number;
  readonly hintB?: number;
}

const DEFAULT_MAX_ITERATIONS = 64;
const DEFAULT_REL_TOL = 1e-13;
const DEFAULT_ABS_TOL = 1e-26;
const ZERO_DIST_SQ = 1e-28;
const FP_MARGIN_ULPS = 64;

/** Compute a conservative IEEE-754 floating-point safety margin for local-space distance certification. */
const computeFpMargin = (a: SupportShapeDesc, b: SupportShapeDesc, pA: V, pB: V, scratch: ConvexDistanceScratch): number => {
  const f = scratch.f;
  const relDist = Math.hypot(f[27]!, f[28]!, f[29]!);
  const localScale = Math.max(1, a.outerRadius + b.outerRadius + relDist);
  const worldScale = Math.max(Math.abs(pA.x), Math.abs(pA.y), Math.abs(pA.z), Math.abs(pB.x), Math.abs(pB.y), Math.abs(pB.z));

  return FP_MARGIN_ULPS * Number.EPSILON * (localScale + a.radius + b.radius) + 4 * Number.EPSILON * worldScale;
};

/**
 * Evaluate exact separating-plane separation along unit local normal (lnx, lny, lnz) using exact
 * linear support (never hill-climbing) to produce a certified lower bound on Euclidean distance.
 */
const certifyDualLowerBound = (
  a: SupportShapeDesc,
  b: SupportShapeDesc,
  lnx: number,
  lny: number,
  lnz: number,
  primalDist: number,
  fpMargin: number,
  scratch: ConvexDistanceScratch,
): number => {
  const f = scratch.f;
  // Exact global support: max_{x in A_core} n.x and min_{y in B_core} n.y (via support of B along -n).
  evalMinkowskiCoreSupportInA(a, b, lnx, lny, lnz, false, scratch);
  const maxProjA = f[49]! * lnx + f[50]! * lny + f[51]! * lnz;
  const minProjB = f[52]! * lnx + f[53]! * lny + f[54]! * lnz;
  const rawPlaneSep = minProjB - maxProjA - (a.radius + b.radius);
  f[67] = rawPlaneSep;

  // Lower bound cannot exceed primal witness distance and must subtract the IEEE-754 safety margin.
  return Math.max(0, Math.min(primalDist, rawPlaneSep) - fpMargin);
};

/** Transform local-A witnesses and unit normal into world space and write final distance fields. */
const writeFinalWorldOutput = (
  a: SupportShapeDesc,
  b: SupportShapeDesc,
  pA: V,
  coreDist: number,
  lnx: number,
  lny: number,
  lnz: number,
  lax: number,
  lay: number,
  laz: number,
  lbx: number,
  lby: number,
  lbz: number,
  status: DistanceStatus,
  fromAnalyticalFastPath: boolean,
  scratch: ConvexDistanceScratch,
): void => {
  const f = scratch.f;
  const rA = a.radius;
  const rB = b.radius;
  const rSum = rA + rB;
  const marginPen = coreDist <= rSum ? Math.max(0, rSum - coreDist) : 0;
  const finalDist = status === DistanceStatus.separated ? Math.max(0, coreDist - rSum) : 0;
  const fpMargin = f[66]!;

  // Offset core witnesses onto outer surfaces along A->B normal when a valid direction exists.
  const hasNormal = lnx * lnx + lny * lny + lnz * lnz > 0.25;
  const wax = hasNormal ? lax + rA * lnx : lax;
  const way = hasNormal ? lay + rA * lny : lay;
  const waz = hasNormal ? laz + rA * lnz : laz;
  const wbx = hasNormal ? lbx - rB * lnx : lbx;
  const wby = hasNormal ? lby - rB * lny : lby;
  const wbz = hasNormal ? lbz - rB * lnz : lbz;

  const a00 = f[0]!;
  const a01 = f[1]!;
  const a02 = f[2]!;
  const a10 = f[3]!;
  const a11 = f[4]!;
  const a12 = f[5]!;
  const a20 = f[6]!;
  const a21 = f[7]!;
  const a22 = f[8]!;

  f[30] = finalDist;
  f[31] = lnx;
  f[32] = lny;
  f[33] = lnz;
  f[34] = a00 * lnx + a01 * lny + a02 * lnz;
  f[35] = a10 * lnx + a11 * lny + a12 * lnz;
  f[36] = a20 * lnx + a21 * lny + a22 * lnz;

  f[43] = wax;
  f[44] = way;
  f[45] = waz;
  f[46] = wbx;
  f[47] = wby;
  f[48] = wbz;

  f[37] = pA.x + a00 * wax + a01 * way + a02 * waz;
  f[38] = pA.y + a10 * wax + a11 * way + a12 * waz;
  f[39] = pA.z + a20 * wax + a21 * way + a22 * waz;
  f[40] = pA.x + a00 * wbx + a01 * wby + a02 * wbz;
  f[41] = pA.y + a10 * wbx + a11 * wby + a12 * wbz;
  f[42] = pA.z + a20 * wbx + a21 * wby + a22 * wbz;

  f[58] = coreDist;
  f[59] = marginPen;
  f[66] = fpMargin;

  if (status === DistanceStatus.overlapping || !hasNormal) {
    f[64] = 0;
    f[65] = 0;
    f[67] = 0;
  } else if (fromAnalyticalFastPath) {
    f[64] = Math.max(0, finalDist - fpMargin);
    f[65] = finalDist + fpMargin;
    f[67] = finalDist;
  } else {
    // Always certify GJK lower bound via exact global support along the separating normal.
    const primalForBound = status === DistanceStatus.separated ? finalDist : Math.max(0, coreDist - rSum);
    f[64] = certifyDualLowerBound(a, b, lnx, lny, lnz, primalForBound, fpMargin, scratch);
    f[65] = primalForBound + fpMargin;
  }

  scratch.i[0] = status;
};

/** Finalize distance output from a core-witness pair `(lax, lay, laz)` and `(lbx, lby, lbz)` in A's frame. */
const finalizeCorePair = (
  a: SupportShapeDesc,
  b: SupportShapeDesc,
  pA: V,
  lax: number,
  lay: number,
  laz: number,
  lbx: number,
  lby: number,
  lbz: number,
  forceStatus: DistanceStatus | null,
  fromAnalyticalFastPath: boolean,
  scratch: ConvexDistanceScratch,
): DistanceStatus => {
  const dx = lbx - lax;
  const dy = lby - lay;
  const dz = lbz - laz;
  const dSq = dx * dx + dy * dy + dz * dz;
  const coreDist = Math.sqrt(dSq);
  const rSum = a.radius + b.radius;

  let lnx = 1;
  let lny = 0;
  let lnz = 0;

  if (coreDist > 1e-15) {
    const inv = 1 / coreDist;
    lnx = dx * inv;
    lny = dy * inv;
    lnz = dz * inv;
  }

  let status: DistanceStatus;

  if (forceStatus !== null) {
    status = forceStatus;
  } else if (coreDist <= rSum) {
    status = DistanceStatus.overlapping;
  } else {
    status = DistanceStatus.separated;
  }

  writeFinalWorldOutput(a, b, pA, coreDist, lnx, lny, lnz, lax, lay, laz, lbx, lby, lbz, status, fromAnalyticalFastPath, scratch);

  return status;
};

// ============================================================================
// Specialized analytical primitive distance fast paths (local A coordinates)
// ============================================================================

const clampVal = (x: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, x));

const distanceSphereSphereFast = (pA: V, a: SupportShapeDesc, b: SupportShapeDesc, scratch: ConvexDistanceScratch): DistanceStatus => {
  const f = scratch.f;
  scratch.i[7] = 1;

  return finalizeCorePair(a, b, pA, 0, 0, 0, f[27]!, f[28]!, f[29]!, null, true, scratch);
};

const distanceSphereCapsuleFast = (pA: V, a: SupportShapeDesc, b: SupportShapeDesc, scratch: ConvexDistanceScratch): DistanceStatus => {
  const f = scratch.f;
  // B's local Y axis in A's frame is column 1 of R_{B->A}: (f[19], f[22], f[25]).
  const ux = f[19]!;
  const uy = f[22]!;
  const uz = f[25]!;
  const tx = f[27]!;
  const ty = f[28]!;
  const tz = f[29]!;
  const s = clampVal(-(tx * ux + ty * uy + tz * uz), -b.halfHeight, b.halfHeight);
  scratch.i[7] = 1;

  return finalizeCorePair(a, b, pA, 0, 0, 0, tx + s * ux, ty + s * uy, tz + s * uz, null, true, scratch);
};

const distanceCapsuleSphereFast = (pA: V, a: SupportShapeDesc, b: SupportShapeDesc, scratch: ConvexDistanceScratch): DistanceStatus => {
  const f = scratch.f;
  const s = clampVal(f[28]!, -a.halfHeight, a.halfHeight);
  scratch.i[7] = 1;

  return finalizeCorePair(a, b, pA, 0, s, 0, f[27]!, f[28]!, f[29]!, null, true, scratch);
};

const distanceSphereBoxFast = (pA: V, a: SupportShapeDesc, boxB: SupportShapeDesc, scratch: ConvexDistanceScratch): DistanceStatus => {
  const f = scratch.f;
  // Express A's center (0,0,0 in A-local) in B's local frame: p = -R_{B->A}^T * t_{B->A}.
  const tx = f[27]!;
  const ty = f[28]!;
  const tz = f[29]!;
  const r00 = f[18]!;
  const r01 = f[19]!;
  const r02 = f[20]!;
  const r10 = f[21]!;
  const r11 = f[22]!;
  const r12 = f[23]!;
  const r20 = f[24]!;
  const r21 = f[25]!;
  const r22 = f[26]!;

  const px = -(r00 * tx + r10 * ty + r20 * tz);
  const py = -(r01 * tx + r11 * ty + r21 * tz);
  const pz = -(r02 * tx + r12 * ty + r22 * tz);

  const qx = clampVal(px, -boxB.hx, boxB.hx);
  const qy = clampVal(py, -boxB.hy, boxB.hy);
  const qz = clampVal(pz, -boxB.hz, boxB.hz);

  const lbx = tx + r00 * qx + r01 * qy + r02 * qz;
  const lby = ty + r10 * qx + r11 * qy + r12 * qz;
  const lbz = tz + r20 * qx + r21 * qy + r22 * qz;
  scratch.i[7] = 1;

  return finalizeCorePair(a, boxB, pA, 0, 0, 0, lbx, lby, lbz, null, true, scratch);
};

const distanceBoxSphereFast = (pA: V, boxA: SupportShapeDesc, b: SupportShapeDesc, scratch: ConvexDistanceScratch): DistanceStatus => {
  const f = scratch.f;
  const tx = f[27]!;
  const ty = f[28]!;
  const tz = f[29]!;
  const lax = clampVal(tx, -boxA.hx, boxA.hx);
  const lay = clampVal(ty, -boxA.hy, boxA.hy);
  const laz = clampVal(tz, -boxA.hz, boxA.hz);
  scratch.i[7] = 1;

  return finalizeCorePair(boxA, b, pA, lax, lay, laz, tx, ty, tz, null, true, scratch);
};

/** Exact segment-to-segment distance in A's local frame (handles near-parallel shafts cleanly). */
const distanceCapsuleCapsuleFast = (pA: V, a: SupportShapeDesc, b: SupportShapeDesc, scratch: ConvexDistanceScratch): DistanceStatus => {
  const f = scratch.f;
  const ha = a.halfHeight;
  const hb = b.halfHeight;
  // Segment A: (0, s, 0), s in [-ha, ha], direction d1 = (0, 1, 0).
  // Segment B: t + u * d2, u in [-hb, hb], direction d2 = (f[19], f[22], f[25]).
  const ux = f[19]!;
  const uy = f[22]!;
  const uz = f[25]!;
  const tx = f[27]!;
  const ty = f[28]!;
  const tz = f[29]!;

  // Minimize ||(0, s, 0) - (t + u * d2)||^2; d1.d1 = 1, d2.d2 = 1, bDot = d1.d2 = uy.
  const cDot = -ty; // d1 . (-t)
  const fDot = -(tx * ux + ty * uy + tz * uz); // d2 . (-t)
  const denom = 1 - uy * uy;

  let s: number;
  let u: number;

  if (denom > 1e-14) {
    s = clampVal((uy * fDot - cDot) / denom, -ha, ha);
    u = clampVal(s * uy + fDot, -hb, hb);
    s = clampVal(u * uy - cDot, -ha, ha);
  } else {
    // Nearly parallel shafts: evaluate exact projected midpoint and both endpoint projections.
    const u0 = clampVal(ha * uy + fDot, -hb, hb);
    const s0 = clampVal(u0 * uy - cDot, -ha, ha);
    const dx0 = tx + u0 * ux;
    const dy0 = ty + u0 * uy - s0;
    const dz0 = tz + u0 * uz;
    let bestD = dx0 * dx0 + dy0 * dy0 + dz0 * dz0;
    s = s0;
    u = u0;

    const u1 = clampVal(-ha * uy + fDot, -hb, hb);
    const s1 = clampVal(u1 * uy - cDot, -ha, ha);
    const dx1 = tx + u1 * ux;
    const dy1 = ty + u1 * uy - s1;
    const dz1 = tz + u1 * uz;
    const d1 = dx1 * dx1 + dy1 * dy1 + dz1 * dz1;

    if (d1 < bestD) {
      bestD = d1;
      s = s1;
      u = u1;
    }

    // Also test exact center crossing (critical when squared sine is below machine epsilon).
    const crossU = clampVal(fDot, -hb, hb);
    const crossS = clampVal(crossU * uy - cDot, -ha, ha);
    const dxc = tx + crossU * ux;
    const dyc = ty + crossU * uy - crossS;
    const dzc = tz + crossU * uz;
    const dc = dxc * dxc + dyc * dyc + dzc * dzc;

    if (dc < bestD) {
      s = crossS;
      u = crossU;
    }
  }

  scratch.i[7] = 1;

  return finalizeCorePair(a, b, pA, 0, s, 0, tx + u * ux, ty + u * uy, tz + u * uz, null, true, scratch);
};

/** Exact closest point from sphere center to an open triangle in A's local frame. */
const distanceSphereTriangleFast = (pA: V, a: SupportShapeDesc, tri: SupportShapeDesc, scratch: ConvexDistanceScratch): DistanceStatus => {
  const f = scratch.f;
  const r00 = f[18]!;
  const r01 = f[19]!;
  const r02 = f[20]!;
  const r10 = f[21]!;
  const r11 = f[22]!;
  const r12 = f[23]!;
  const r20 = f[24]!;
  const r21 = f[25]!;
  const r22 = f[26]!;
  const tx = f[27]!;
  const ty = f[28]!;
  const tz = f[29]!;

  // Transform the 3 triangle vertices into A's local frame and reuse exact Voronoi triangle projection!
  scratch.sWx[0] = tx + r00 * tri.t0x + r01 * tri.t0y + r02 * tri.t0z;
  scratch.sWy[0] = ty + r10 * tri.t0x + r11 * tri.t0y + r12 * tri.t0z;
  scratch.sWz[0] = tz + r20 * tri.t0x + r21 * tri.t0y + r22 * tri.t0z;
  scratch.sWx[1] = tx + r00 * tri.t1x + r01 * tri.t1y + r02 * tri.t1z;
  scratch.sWy[1] = ty + r10 * tri.t1x + r11 * tri.t1y + r12 * tri.t1z;
  scratch.sWz[1] = tz + r20 * tri.t1x + r21 * tri.t1y + r22 * tri.t1z;
  scratch.sWx[2] = tx + r00 * tri.t2x + r01 * tri.t2y + r02 * tri.t2z;
  scratch.sWy[2] = ty + r10 * tri.t2x + r11 * tri.t2y + r12 * tri.t2z;
  scratch.sWz[2] = tz + r20 * tri.t2x + r21 * tri.t2y + r22 * tri.t2z;
  scratch.i[5] = 3;
  reduceSimplexVoronoi(scratch);
  scratch.i[7] = 1;

  return finalizeCorePair(a, tri, pA, 0, 0, 0, f[55]!, f[56]!, f[57]!, null, true, scratch);
};

const tryPrimitiveFastPath = (pA: V, a: SupportShapeDesc, b: SupportShapeDesc, scratch: ConvexDistanceScratch): DistanceStatus | null => {
  const ka = a.kind;
  const kb = b.kind;

  if (ka === SupportShapeKind.sphere) {
    if (kb === SupportShapeKind.sphere) {
      return distanceSphereSphereFast(pA, a, b, scratch);
    }

    if (kb === SupportShapeKind.capsule) {
      return distanceSphereCapsuleFast(pA, a, b, scratch);
    }

    if (kb === SupportShapeKind.box) {
      return distanceSphereBoxFast(pA, a, b, scratch);
    }

    if (kb === SupportShapeKind.triangle) {
      return distanceSphereTriangleFast(pA, a, b, scratch);
    }
  }

  if (kb === SupportShapeKind.sphere) {
    if (ka === SupportShapeKind.capsule) {
      return distanceCapsuleSphereFast(pA, a, b, scratch);
    }

    if (ka === SupportShapeKind.box) {
      return distanceBoxSphereFast(pA, a, b, scratch);
    }
  }

  if (ka === SupportShapeKind.capsule && kb === SupportShapeKind.capsule) {
    return distanceCapsuleCapsuleFast(pA, a, b, scratch);
  }

  return null;
};

// ============================================================================
// Shared GJK core primitives (zero allocations, A-local coordinates)
// ============================================================================

const pushSupportToSimplex = (scratch: ConvexDistanceScratch, slot: number): void => {
  const f = scratch.f;
  const ax = f[49]!;
  const ay = f[50]!;
  const az = f[51]!;
  const bx = f[52]!;
  const by = f[53]!;
  const bz = f[54]!;
  scratch.sAx[slot] = ax;
  scratch.sAy[slot] = ay;
  scratch.sAz[slot] = az;
  scratch.sBx[slot] = bx;
  scratch.sBy[slot] = by;
  scratch.sBz[slot] = bz;
  scratch.sWx[slot] = ax - bx;
  scratch.sWy[slot] = ay - by;
  scratch.sWz[slot] = az - bz;
  scratch.sIdA[slot] = scratch.i[9]!;
  scratch.sIdB[slot] = scratch.i[10]!;
};

const isDuplicateSupport = (scratch: ConvexDistanceScratch, size: number, dupTolSq: number): boolean => {
  const f = scratch.f;
  const wx = f[49]! - f[52]!;
  const wy = f[50]! - f[53]!;
  const wz = f[51]! - f[54]!;
  const idA = scratch.i[9]!;
  const idB = scratch.i[10]!;

  for (let k = 0; k < size; k++) {
    if (scratch.sIdA[k] === idA && scratch.sIdB[k] === idB) {
      return true;
    }

    const dx = scratch.sWx[k]! - wx;
    const dy = scratch.sWy[k]! - wy;
    const dz = scratch.sWz[k]! - wz;

    if (dx * dx + dy * dy + dz * dz <= dupTolSq) {
      return true;
    }
  }

  return false;
};

const reconstructCoreWitnesses = (
  a: SupportShapeDesc,
  b: SupportShapeDesc,
  pA: V,
  forceStatus: DistanceStatus | null,
  scratch: ConvexDistanceScratch,
): DistanceStatus => {
  const size = scratch.i[5]!;
  let lax = 0;
  let lay = 0;
  let laz = 0;
  let lbx = 0;
  let lby = 0;
  let lbz = 0;

  for (let k = 0; k < size; k++) {
    const l = scratch.sLambda[k]!;
    lax += l * scratch.sAx[k]!;
    lay += l * scratch.sAy[k]!;
    laz += l * scratch.sAz[k]!;
    lbx += l * scratch.sBx[k]!;
    lby += l * scratch.sBy[k]!;
    lbz += l * scratch.sBz[k]!;
  }

  return finalizeCorePair(a, b, pA, lax, lay, laz, lbx, lby, lbz, forceStatus, false, scratch);
};

const pickInitialSearchDir = (options: DistanceOptions | undefined, scratch: ConvexDistanceScratch): void => {
  const f = scratch.f;
  const warm = options?.warmStartDir;

  if (warm) {
    let dx = warm.x;
    let dy = warm.y;
    let dz = warm.z;

    if (options.warmStartLocal !== true) {
      // World -> A-local via R_A^T
      const lx = f[0]! * dx + f[3]! * dy + f[6]! * dz;
      const ly = f[1]! * dx + f[4]! * dy + f[7]! * dz;
      const lz = f[2]! * dx + f[5]! * dy + f[8]! * dz;
      dx = lx;
      dy = ly;
      dz = lz;
    }

    if (dx * dx + dy * dy + dz * dz > 1e-24) {
      // Search along +A->B for A and -A->B for B => minkowski support along +normal
      f[60] = dx;
      f[61] = dy;
      f[62] = dz;

      return;
    }
  }

  const tx = f[27]!;
  const ty = f[28]!;
  const tz = f[29]!;

  if (tx * tx + ty * ty + tz * tz > 1e-24) {
    f[60] = tx;
    f[61] = ty;
    f[62] = tz;
  } else {
    f[60] = 1;
    f[61] = 0;
    f[62] = 0;
  }
};

// ============================================================================
// GJK Solvers: Conventional Voronoi, Signed-Volume, and Selective GJK++
// ============================================================================

const runStandardGjk = (
  pA: V,
  a: SupportShapeDesc,
  b: SupportShapeDesc,
  useSignedVolume: boolean,
  useHillClimb: boolean,
  maxIterations: number,
  relTol: number,
  absTol: number,
  scratch: ConvexDistanceScratch,
): DistanceStatus => {
  const f = scratch.f;
  const si = scratch.i;
  const scale = Math.max(1, a.outerRadius + b.outerRadius + Math.hypot(f[27]!, f[28]!, f[29]!));
  const zeroSq = ZERO_DIST_SQ * scale * scale;
  const dupTolSq = 1e-24 * scale * scale;

  // Initial vertex
  evalMinkowskiCoreSupportInA(a, b, f[60]!, f[61]!, f[62]!, useHillClimb, scratch);
  pushSupportToSimplex(scratch, 0);
  scratch.sLambda[0] = 1;
  si[5] = 1;

  let vx = scratch.sWx[0]!;
  let vy = scratch.sWy[0]!;
  let vz = scratch.sWz[0]!;
  let vSq = vx * vx + vy * vy + vz * vz;

  for (let iter = 1; iter <= maxIterations; iter++) {
    si[1] = iter;

    if (vSq <= zeroSq) {
      f[63] = 0;

      return reconstructCoreWitnesses(a, b, pA, DistanceStatus.overlapping, scratch);
    }

    // Search along -v to minimize v . w over W = A - B.
    evalMinkowskiCoreSupportInA(a, b, -vx, -vy, -vz, useHillClimb, scratch);
    const wx = f[49]! - f[52]!;
    const wy = f[50]! - f[53]!;
    const wz = f[51]! - f[54]!;
    const dualGap = vSq - (vx * wx + vy * wy + vz * wz);
    f[63] = dualGap;

    if (dualGap <= relTol * vSq + absTol || isDuplicateSupport(scratch, si[5], dupTolSq)) {
      return reconstructCoreWitnesses(a, b, pA, null, scratch);
    }

    const size: number = si[5];

    if (size >= 4) {
      return reconstructCoreWitnesses(a, b, pA, DistanceStatus.degenerate, scratch);
    }

    pushSupportToSimplex(scratch, size);
    si[5] = size + 1;

    const contained = useSignedVolume ? reduceSimplexSignedVolume(scratch) : reduceSimplexVoronoi(scratch);

    if (contained) {
      f[63] = 0;

      return reconstructCoreWitnesses(a, b, pA, DistanceStatus.overlapping, scratch);
    }

    const nvx = f[55]!;
    const nvy = f[56]!;
    const nvz = f[57]!;
    const nvSq = nvx * nvx + nvy * nvy + nvz * nvz;

    if (nvSq >= vSq - 1e-15 * vSq) {
      // Numerical precision floor reached: accept if dual gap is within scale-aware tolerance, otherwise mark degenerate.
      if (dualGap <= 1e-6 * vSq + 1e-12 * scale * scale) {
        return reconstructCoreWitnesses(a, b, pA, null, scratch);
      }

      if (useSignedVolume) {
        // Retry reduction with conventional Voronoi before giving up.
        scratch.i[6] = 1;

        if (reduceSimplexVoronoi(scratch)) {
          return reconstructCoreWitnesses(a, b, pA, DistanceStatus.overlapping, scratch);
        }

        const rvx = f[55]!;
        const rvy = f[56]!;
        const rvz = f[57]!;
        const rvSq = rvx * rvx + rvy * rvy + rvz * rvz;

        if (rvSq < vSq) {
          vx = rvx;
          vy = rvy;
          vz = rvz;
          vSq = rvSq;
          continue;
        }
      }

      return reconstructCoreWitnesses(a, b, pA, DistanceStatus.degenerate, scratch);
    }

    vx = nvx;
    vy = nvy;
    vz = nvz;
    vSq = nvSq;
  }

  return reconstructCoreWitnesses(a, b, pA, DistanceStatus.maxIterations, scratch);
};

/**
 * Selective GJK++ (Nesterov-momentum-accelerated signed-volume GJK with strict monotone safeguard).
 *
 * Applies momentum extrapolation `y = v + beta * (v - v_prev)` with `beta = m / (m + 3)` and
 * verifies strict dual improvement before accepting the accelerated support point; on any
 * non-improving step, resets momentum and falls back immediately to an exact `-v` signed-volume step.
 */
const runAcceleratedGjk = (
  pA: V,
  a: SupportShapeDesc,
  b: SupportShapeDesc,
  useHillClimb: boolean,
  maxIterations: number,
  relTol: number,
  absTol: number,
  scratch: ConvexDistanceScratch,
): DistanceStatus => {
  const f = scratch.f;
  const si = scratch.i;
  const scale = Math.max(1, a.outerRadius + b.outerRadius + Math.hypot(f[27]!, f[28]!, f[29]!));
  const zeroSq = ZERO_DIST_SQ * scale * scale;
  const dupTolSq = 1e-24 * scale * scale;

  evalMinkowskiCoreSupportInA(a, b, f[60]!, f[61]!, f[62]!, useHillClimb, scratch);
  pushSupportToSimplex(scratch, 0);
  scratch.sLambda[0] = 1;
  si[5] = 1;

  let vx = scratch.sWx[0]!;
  let vy = scratch.sWy[0]!;
  let vz = scratch.sWz[0]!;
  let vSq = vx * vx + vy * vy + vz * vz;
  let prevVx = vx;
  let prevVy = vy;
  let prevVz = vz;
  let momentumStep = 0;

  for (let iter = 1; iter <= maxIterations; iter++) {
    si[1] = iter;

    if (vSq <= zeroSq) {
      f[63] = 0;

      return reconstructCoreWitnesses(a, b, pA, DistanceStatus.overlapping, scratch);
    }

    let usedMomentum = false;
    let dualGap = 0;

    if (momentumStep >= 1) {
      const beta = momentumStep / (momentumStep + 3);
      const yx = vx + beta * (vx - prevVx);
      const yy = vy + beta * (vy - prevVy);
      const yz = vz + beta * (vz - prevVz);

      if (yx * yx + yy * yy + yz * yz > zeroSq) {
        evalMinkowskiCoreSupportInA(a, b, -yx, -yy, -yz, useHillClimb, scratch);
        const wx = f[49]! - f[52]!;
        const wy = f[50]! - f[53]!;
        const wz = f[51]! - f[54]!;
        dualGap = vSq - (vx * wx + vy * wy + vz * wz);

        if (dualGap > relTol * vSq + absTol && !isDuplicateSupport(scratch, si[5], dupTolSq)) {
          usedMomentum = true;
          si[11] = si[11]! + 1;
        } else {
          si[12] = si[12]! + 1;
          momentumStep = 0;
        }
      }
    }

    if (!usedMomentum) {
      evalMinkowskiCoreSupportInA(a, b, -vx, -vy, -vz, useHillClimb, scratch);
      const wx = f[49]! - f[52]!;
      const wy = f[50]! - f[53]!;
      const wz = f[51]! - f[54]!;
      dualGap = vSq - (vx * wx + vy * wy + vz * wz);
      f[63] = dualGap;

      if (dualGap <= relTol * vSq + absTol || isDuplicateSupport(scratch, si[5], dupTolSq)) {
        return reconstructCoreWitnesses(a, b, pA, null, scratch);
      }
    } else {
      f[63] = dualGap;
    }

    const size: number = si[5];

    if (size >= 4) {
      return reconstructCoreWitnesses(a, b, pA, DistanceStatus.degenerate, scratch);
    }

    pushSupportToSimplex(scratch, size);
    si[5] = size + 1;

    if (reduceSimplexSignedVolume(scratch)) {
      f[63] = 0;

      return reconstructCoreWitnesses(a, b, pA, DistanceStatus.overlapping, scratch);
    }

    const nvx = f[55]!;
    const nvy = f[56]!;
    const nvz = f[57]!;
    const nvSq = nvx * nvx + nvy * nvy + nvz * nvz;

    if (nvSq < vSq - 1e-15 * vSq) {
      prevVx = vx;
      prevVy = vy;
      prevVz = vz;
      vx = nvx;
      vy = nvy;
      vz = nvz;
      vSq = nvSq;
      momentumStep++;
    } else if (usedMomentum) {
      // Accelerated step stalled: sync v with reduced simplex, reset momentum, and retry with exact -v.
      vx = nvx;
      vy = nvy;
      vz = nvz;
      vSq = nvSq;
      momentumStep = 0;
      si[12] = si[12]! + 1;
    } else if (dualGap <= 1e-6 * vSq + 1e-12 * scale * scale) {
      return reconstructCoreWitnesses(a, b, pA, null, scratch);
    } else {
      return reconstructCoreWitnesses(a, b, pA, DistanceStatus.degenerate, scratch);
    }
  }

  return reconstructCoreWitnesses(a, b, pA, DistanceStatus.maxIterations, scratch);
};

// ============================================================================
// Public internal entry points
// ============================================================================

const resetDistanceScratch = (scratch: ConvexDistanceScratch, options?: DistanceOptions): void => {
  const si = scratch.i;
  si[0] = DistanceStatus.separated;
  si[1] = 0;
  si[2] = 0;
  si[3] = options?.hintA ?? 0;
  si[4] = options?.hintB ?? 0;
  si[5] = 0;
  si[6] = 0;
  si[7] = 0;
  si[11] = 0;
  si[12] = 0;
};

/**
 * Compute exact Euclidean separation distance, closest world witnesses, unit A->B separating normal,
 * and explicit convergence status between two convex shapes (or a convex solid and an open triangle).
 *
 * All geometry evaluation runs in A's local coordinate frame to preserve precision at large world
 * translations (1e7+ m), writing all outputs into caller-owned `scratch` with zero heap allocations.
 */
export const computeConvexDistance = (
  a: SupportShapeDesc,
  pA: V,
  qA: QuaternionLike,
  b: SupportShapeDesc,
  pB: V,
  qB: QuaternionLike,
  scratch: ConvexDistanceScratch,
  options?: DistanceOptions,
): DistanceStatus => {
  resetDistanceScratch(scratch, options);
  prepareRelativeTransform(pA, qA, pB, qB, scratch.f);
  scratch.f[66] = computeFpMargin(a, b, pA, pB, scratch);

  const algorithm = options?.algorithm ?? DistanceAlgorithm.auto;

  if (options?.useFastPaths !== false && algorithm === DistanceAlgorithm.auto) {
    const fast = tryPrimitiveFastPath(pA, a, b, scratch);

    if (fast !== null) {
      scratch.i[8] = DistanceAlgorithm.auto;

      return fast;
    }
  }

  pickInitialSearchDir(options, scratch);

  const useHillClimb = options?.useHillClimbing !== false;
  const maxIterations = options?.maxIterations ?? DEFAULT_MAX_ITERATIONS;
  const relTol = options?.relTol ?? DEFAULT_REL_TOL;
  const absTol = options?.absTol ?? DEFAULT_ABS_TOL;

  if (algorithm === DistanceAlgorithm.conventional) {
    scratch.i[8] = DistanceAlgorithm.conventional;

    return runStandardGjk(pA, a, b, false, useHillClimb, maxIterations, relTol, absTol, scratch);
  }

  if (algorithm === DistanceAlgorithm.accelerated) {
    scratch.i[8] = DistanceAlgorithm.accelerated;

    return runAcceleratedGjk(pA, a, b, useHillClimb, maxIterations, relTol, absTol, scratch);
  }

  scratch.i[8] = DistanceAlgorithm.signedVolume;

  return runStandardGjk(pA, a, b, true, useHillClimb, maxIterations, relTol, absTol, scratch);
};
