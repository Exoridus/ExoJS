import type { QuaternionLike } from '#math/Quaternion';
import type { Vector3Like as V } from '#math/Vector3';

import {
  type ConvexPairCache,
  type ConvexSatScratch,
  DEFAULT_HILL_CLIMB_THRESHOLD,
  EDGE_TIE_EPS,
  evalSupportMaxA,
  evalSupportMaxB,
  evalSupportMinA,
  evalSupportMinB,
  SatAxisKind,
  type SatCounters,
  type SatOptions,
  writeRotationMatrix,
} from './convexCache';
import type { CookedConvexMeta } from './convexMetadata';

export {
  ConvexPairCache,
  ConvexPairCacheStore,
  ConvexSatScratch,
  createSatCounters,
  DEFAULT_HILL_CLIMB_THRESHOLD,
  EDGE_TIE_EPS,
  evalSupportMaxA,
  evalSupportMaxB,
  evalSupportMinA,
  evalSupportMinB,
  fillBoxMeta,
  type MutableBoxMeta,
  SatAxisKind,
  type SatCounters,
  type SatOptions,
  supportMaxLinear,
  supportMaxLinearIndexed,
  supportMinHillClimb,
  supportMinLinear,
  supportMinLinearIndexed,
  writeRotationMatrix,
} from './convexCache';

const GAUSS_MAP_EPS = 1e-7;
const EDGE_CROSS_LEN_SQ_EPS = 1e-18;

const commitSat = (scratch: ConvexSatScratch, margin: number, cache?: ConvexPairCache): boolean => {
  const f = scratch.f;
  const si = scratch.i;
  const colliding = f[30]! <= margin;

  if (cache) {
    cache.kind = si[1] as SatAxisKind;
    cache.idxA = si[2]!;
    cache.idxB = si[3]!;
    cache.hintA = si[4]!;
    cache.hintB = si[5]!;
  }

  si[0] = colliding ? 1 : 0;
  const nx = f[31]!;
  const ny = f[32]!;
  const nz = f[33]!;
  f[34] = f[0]! * nx + f[1]! * ny + f[2]! * nz;
  f[35] = f[3]! * nx + f[4]! * ny + f[5]! * nz;
  f[36] = f[6]! * nx + f[7]! * ny + f[8]! * nz;

  return colliding;
};

const prepareRelativeFrame = (
  a: CookedConvexMeta,
  posA: V,
  rotA: QuaternionLike,
  b: CookedConvexMeta,
  posB: V,
  rotB: QuaternionLike,
  scratch: ConvexSatScratch,
): void => {
  const f = scratch.f;
  writeRotationMatrix(rotA, f, 0);
  writeRotationMatrix(rotB, f, 9);

  const ra00 = f[0]!;
  const ra01 = f[1]!;
  const ra02 = f[2]!;
  const ra10 = f[3]!;
  const ra11 = f[4]!;
  const ra12 = f[5]!;
  const ra20 = f[6]!;
  const ra21 = f[7]!;
  const ra22 = f[8]!;

  const rb00 = f[9]!;
  const rb01 = f[10]!;
  const rb02 = f[11]!;
  const rb10 = f[12]!;
  const rb11 = f[13]!;
  const rb12 = f[14]!;
  const rb20 = f[15]!;
  const rb21 = f[16]!;
  const rb22 = f[17]!;

  // Subtract world positions first to eliminate large-coordinate cancellation.
  const dpx = posB.x - posA.x;
  const dpy = posB.y - posA.y;
  const dpz = posB.z - posA.z;
  const tx = ra00 * dpx + ra10 * dpy + ra20 * dpz;
  const ty = ra01 * dpx + ra11 * dpy + ra21 * dpz;
  const tz = ra02 * dpx + ra12 * dpy + ra22 * dpz;

  const r00 = ra00 * rb00 + ra10 * rb10 + ra20 * rb20;
  const r01 = ra00 * rb01 + ra10 * rb11 + ra20 * rb21;
  const r02 = ra00 * rb02 + ra10 * rb12 + ra20 * rb22;
  const r10 = ra01 * rb00 + ra11 * rb10 + ra21 * rb20;
  const r11 = ra01 * rb01 + ra11 * rb11 + ra21 * rb21;
  const r12 = ra01 * rb02 + ra11 * rb12 + ra21 * rb22;
  const r20 = ra02 * rb00 + ra12 * rb10 + ra22 * rb20;
  const r21 = ra02 * rb01 + ra12 * rb11 + ra22 * rb21;
  const r22 = ra02 * rb02 + ra12 * rb12 + ra22 * rb22;

  f[18] = r00;
  f[19] = r01;
  f[20] = r02;
  f[21] = r10;
  f[22] = r11;
  f[23] = r12;
  f[24] = r20;
  f[25] = r21;
  f[26] = r22;
  f[27] = tx;
  f[28] = ty;
  f[29] = tz;

  const cBx = tx + r00 * b.inCenterX + r01 * b.inCenterY + r02 * b.inCenterZ;
  const cBy = ty + r10 * b.inCenterX + r11 * b.inCenterY + r12 * b.inCenterZ;
  const cBz = tz + r20 * b.inCenterX + r21 * b.inCenterY + r22 * b.inCenterZ;
  const dcx = cBx - a.inCenterX;
  const dcy = cBy - a.inCenterY;
  const dcz = cBz - a.inCenterZ;
  f[38] = dcx;
  f[39] = dcy;
  f[40] = dcz;
  f[41] = a.inRadius + b.inRadius;
  f[42] = 32 * Number.EPSILON * (Math.hypot(dcx, dcy, dcz) + a.outerRadius + b.outerRadius);
};

const initSatState = (
  a: CookedConvexMeta,
  b: CookedConvexMeta,
  scratch: ConvexSatScratch,
  cache?: ConvexPairCache,
  tokenA?: object,
  tokenB?: object,
): void => {
  const f = scratch.f;
  const si = scratch.i;

  if (cache) {
    cache.validateOrReset(tokenA ?? a, tokenB ?? b, a, b);
    si[4] = cache.hintA;
    si[5] = cache.hintB;
  } else {
    si[4] = 0;
    si[5] = 0;
  }

  f[30] = -Infinity;
  f[31] = 1;
  f[32] = 0;
  f[33] = 0;
  f[43] = -Infinity;
  f[44] = -Infinity;
  si[1] = SatAxisKind.faceA;
  si[2] = 0;
  si[3] = 0;
  si[7] = -1;
  si[8] = -1;
  si[9] = SatAxisKind.none;
};

const testCachedAxis = (
  a: CookedConvexMeta,
  b: CookedConvexMeta,
  useHcA: boolean,
  useHcB: boolean,
  margin: number,
  scratch: ConvexSatScratch,
  cache: ConvexPairCache,
  counters?: SatCounters,
): boolean => {
  const f = scratch.f;
  const si = scratch.i;
  let sep = -Infinity;
  let nx = 0;
  let ny = 0;
  let nz = 0;

  if (cache.kind === SatAxisKind.faceA) {
    const fi = cache.idxA;
    nx = a.fnx[fi]!;
    ny = a.fny[fi]!;
    nz = a.fnz[fi]!;
    sep = evalSupportMinB(b, nx, ny, nz, useHcB, scratch, counters) - a.fd[fi]!;
    si[7] = fi;
  } else if (cache.kind === SatAxisKind.faceB) {
    const fi = cache.idxB;
    const lx = b.fnx[fi]!;
    const ly = b.fny[fi]!;
    const lz = b.fnz[fi]!;
    const nBx = f[18]! * lx + f[19]! * ly + f[20]! * lz;
    const nBy = f[21]! * lx + f[22]! * ly + f[23]! * lz;
    const nBz = f[24]! * lx + f[25]! * ly + f[26]! * lz;
    nx = -nBx;
    ny = -nBy;
    nz = -nBz;
    const planeB = b.fd[fi]! + (f[27]! * nBx + f[28]! * nBy + f[29]! * nBz);
    sep = evalSupportMinA(a, nBx, nBy, nBz, useHcA, scratch, counters) - planeB;
    si[8] = fi;
  } else {
    const ea = cache.idxA;
    const eb = cache.idxB;
    const ux = a.edx[ea]!;
    const uy = a.edy[ea]!;
    const uz = a.edz[ea]!;
    const lx = b.edx[eb]!;
    const ly = b.edy[eb]!;
    const lz = b.edz[eb]!;
    const vxB = f[18]! * lx + f[19]! * ly + f[20]! * lz;
    const vyB = f[21]! * lx + f[22]! * ly + f[23]! * lz;
    const vzB = f[24]! * lx + f[25]! * ly + f[26]! * lz;
    let cx = uy * vzB - uz * vyB;
    let cy = uz * vxB - ux * vzB;
    let cz = ux * vyB - uy * vxB;
    const lenSq = cx * cx + cy * cy + cz * cz;

    if (lenSq > EDGE_CROSS_LEN_SQ_EPS) {
      const inv = 1 / Math.sqrt(lenSq);
      cx *= inv;
      cy *= inv;
      cz *= inv;
      const fa0 = a.edgeF0[ea]!;
      const fa1 = a.edgeF1[ea]!;
      const outDot = cx * (a.fnx[fa0]! + a.fnx[fa1]!) + cy * (a.fny[fa0]! + a.fny[fa1]!) + cz * (a.fnz[fa0]! + a.fnz[fa1]!);

      if (outDot < 0) {
        cx = -cx;
        cy = -cy;
        cz = -cz;
      }

      nx = cx;
      ny = cy;
      nz = cz;
      sep = evalSupportMinB(b, nx, ny, nz, useHcB, scratch, counters) - evalSupportMaxA(a, nx, ny, nz, useHcA, scratch, counters);
    }
  }

  if (sep > margin) {
    f[30] = sep;
    f[31] = nx;
    f[32] = ny;
    f[33] = nz;
    si[1] = cache.kind;
    si[2] = cache.idxA;
    si[3] = cache.idxB;

    if (counters) {
      counters.cacheHits++;
      counters.earlyExits++;
    }

    return true;
  }

  if (sep > f[43]!) {
    f[43] = cache.kind === SatAxisKind.edge ? sep - EDGE_TIE_EPS : sep;
    f[44] = sep;
    f[45] = nx;
    f[46] = ny;
    f[47] = nz;
    si[9] = cache.kind;
    si[10] = cache.idxA;
    si[11] = cache.idxB;
  }

  return false;
};

const testFacesA = (
  a: CookedConvexMeta,
  b: CookedConvexMeta,
  useSphereCull: boolean,
  useHcB: boolean,
  margin: number,
  scratch: ConvexSatScratch,
  counters?: SatCounters,
): boolean => {
  const f = scratch.f;
  const si = scratch.i;
  const dcx = f[38]!;
  const dcy = f[39]!;
  const dcz = f[40]!;
  const sumInR = f[41]!;
  const fpTol = f[42]!;
  const cachedFaceA = si[7]!;
  const cachedSepA = f[44]!;

  let bestSep = f[30]!;
  let cullBound = f[43]!;
  const aF = a.faceCount;

  for (let fi = 0; fi < aF; fi++) {
    if (counters) {
      counters.faceTestsTotal++;
    }

    const nx = a.fnx[fi]!;
    const ny = a.fny[fi]!;
    const nz = a.fnz[fi]!;
    let sep: number;

    if (fi === cachedFaceA) {
      sep = cachedSepA;
    } else {
      if (useSphereCull && cullBound > -Infinity && dcx * nx + dcy * ny + dcz * nz - sumInR + fpTol < cullBound) {
        if (counters) {
          counters.faceTestsEliminated++;
        }

        continue;
      }

      sep = evalSupportMinB(b, nx, ny, nz, useHcB, scratch, counters) - a.fd[fi]!;
    }

    if (sep > bestSep) {
      bestSep = sep;
      cullBound = Math.max(cullBound, sep);
      f[30] = sep;
      f[31] = nx;
      f[32] = ny;
      f[33] = nz;
      si[1] = SatAxisKind.faceA;
      si[2] = fi;
      si[3] = 0;

      if (sep > margin) {
        f[43] = cullBound;

        if (counters) {
          counters.earlyExits++;
        }

        return true;
      }
    }
  }

  f[43] = cullBound;

  return false;
};

const testFacesB = (
  a: CookedConvexMeta,
  b: CookedConvexMeta,
  useSphereCull: boolean,
  useHcA: boolean,
  margin: number,
  scratch: ConvexSatScratch,
  counters?: SatCounters,
): boolean => {
  const f = scratch.f;
  const si = scratch.i;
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
  const dcx = f[38]!;
  const dcy = f[39]!;
  const dcz = f[40]!;
  const sumInR = f[41]!;
  const fpTol = f[42]!;
  const cachedFaceB = si[8]!;
  const cachedSepB = f[44]!;

  const bF = b.faceCount;
  scratch.ensureFaceCapacity(bF);
  const bFnxBuf = scratch.bFnx;
  const bFnyBuf = scratch.bFny;
  const bFnzBuf = scratch.bFnz;

  let bestSep = f[30]!;
  let cullBound = f[43]!;

  for (let fi = 0; fi < bF; fi++) {
    if (counters) {
      counters.faceTestsTotal++;
    }

    const lx = b.fnx[fi]!;
    const ly = b.fny[fi]!;
    const lz = b.fnz[fi]!;
    const nBx = r00 * lx + r01 * ly + r02 * lz;
    const nBy = r10 * lx + r11 * ly + r12 * lz;
    const nBz = r20 * lx + r21 * ly + r22 * lz;
    bFnxBuf[fi] = nBx;
    bFnyBuf[fi] = nBy;
    bFnzBuf[fi] = nBz;

    let sep: number;

    if (fi === cachedFaceB) {
      sep = cachedSepB;
    } else {
      if (useSphereCull && cullBound > -Infinity && -(dcx * nBx + dcy * nBy + dcz * nBz) - sumInR + fpTol < cullBound) {
        if (counters) {
          counters.faceTestsEliminated++;
        }

        continue;
      }

      const planeB = b.fd[fi]! + (tx * nBx + ty * nBy + tz * nBz);
      sep = evalSupportMinA(a, nBx, nBy, nBz, useHcA, scratch, counters) - planeB;
    }

    if (sep > bestSep) {
      bestSep = sep;
      cullBound = Math.max(cullBound, sep);
      f[30] = sep;
      f[31] = -nBx;
      f[32] = -nBy;
      f[33] = -nBz;
      si[1] = SatAxisKind.faceB;
      si[2] = 0;
      si[3] = fi;

      if (sep > margin) {
        f[43] = cullBound;

        if (counters) {
          counters.earlyExits++;
        }

        return true;
      }
    }
  }

  f[43] = cullBound;

  return false;
};

const transformEdgesB = (b: CookedConvexMeta, useGaussMap: boolean, scratch: ConvexSatScratch): void => {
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
  const bE = b.edgeCount;
  scratch.ensureEdgeCapacity(bE);
  const bEdxBuf = scratch.bEdx;
  const bEdyBuf = scratch.bEdy;
  const bEdzBuf = scratch.bEdz;
  const bDxcX = scratch.bDxcX;
  const bDxcY = scratch.bDxcY;
  const bDxcZ = scratch.bDxcZ;
  const bFnxBuf = scratch.bFnx;
  const bFnyBuf = scratch.bFny;
  const bFnzBuf = scratch.bFnz;
  const bEdgeF0 = b.edgeF0;
  const bEdgeF1 = b.edgeF1;

  for (let eb = 0; eb < bE; eb++) {
    const lx = b.edx[eb]!;
    const ly = b.edy[eb]!;
    const lz = b.edz[eb]!;
    bEdxBuf[eb] = r00 * lx + r01 * ly + r02 * lz;
    bEdyBuf[eb] = r10 * lx + r11 * ly + r12 * lz;
    bEdzBuf[eb] = r20 * lx + r21 * ly + r22 * lz;

    if (useGaussMap) {
      // Precompute d x c = (-n_{fb1}) x (-n_{fb0}) = n_{fb1} x n_{fb0} once per B edge (O(E_B) instead of O(E_A * E_B)).
      const fb0 = bEdgeF0[eb]!;
      const fb1 = bEdgeF1[eb]!;
      const cx = -bFnxBuf[fb0]!;
      const cy = -bFnyBuf[fb0]!;
      const cz = -bFnzBuf[fb0]!;
      const dx = -bFnxBuf[fb1]!;
      const dy = -bFnyBuf[fb1]!;
      const dz = -bFnzBuf[fb1]!;
      bDxcX[eb] = dy * cz - dz * cy;
      bDxcY[eb] = dz * cx - dx * cz;
      bDxcZ[eb] = dx * cy - dy * cx;
    }
  }
};

/**
 * Evaluate one Gauss-map-passing edge pair `(ea, eb)`.
 * Reads edge A geometry directly from `a` to avoid multi-float argument spilling in V8.
 */
const evaluateGaussEdgeCandidate = (
  a: CookedConvexMeta,
  b: CookedConvexMeta,
  ea: number,
  eb: number,
  useSphereCull: boolean,
  useHcA: boolean,
  useHcB: boolean,
  margin: number,
  scratch: ConvexSatScratch,
  counters?: SatCounters,
): boolean => {
  const ux = a.edx[ea]!;
  const uy = a.edy[ea]!;
  const uz = a.edz[ea]!;
  const vxB = scratch.bEdx[eb]!;
  const vyB = scratch.bEdy[eb]!;
  const vzB = scratch.bEdz[eb]!;
  let nx = uy * vzB - uz * vyB;
  let ny = uz * vxB - ux * vzB;
  let nz = ux * vyB - uy * vxB;
  const lenSq = nx * nx + ny * ny + nz * nz;

  if (lenSq <= EDGE_CROSS_LEN_SQ_EPS) {
    return false;
  }

  const invLen = 1 / Math.sqrt(lenSq);
  nx *= invLen;
  ny *= invLen;
  nz *= invLen;

  const fa0 = a.edgeF0[ea]!;
  const fa1 = a.edgeF1[ea]!;

  if (nx * (a.fnx[fa0]! + a.fnx[fa1]!) + ny * (a.fny[fa0]! + a.fny[fa1]!) + nz * (a.fnz[fa0]! + a.fnz[fa1]!) < 0) {
    nx = -nx;
    ny = -ny;
    nz = -nz;
  }

  const f = scratch.f;
  const cullBound = f[43]!;
  const fpTol = f[42]!;

  if (useSphereCull && cullBound > -Infinity && f[38]! * nx + f[39]! * ny + f[40]! * nz - f[41]! + fpTol < cullBound) {
    if (counters) {
      counters.edgePairsEliminatedSphere++;
    }

    return false;
  }

  const vaIdx = a.edgeV0[ea]!;
  const vbIdx = b.edgeV0[eb]!;
  const bx = b.vx[vbIdx]!;
  const by = b.vy[vbIdx]!;
  const bz = b.vz[vbIdx]!;
  const pBx = f[27]! + f[18]! * bx + f[19]! * by + f[20]! * bz;
  const pBy = f[28]! + f[21]! * bx + f[22]! * by + f[23]! * bz;
  const pBz = f[29]! + f[24]! * bx + f[25]! * by + f[26]! * bz;

  if ((pBx - a.vx[vaIdx]!) * nx + (pBy - a.vy[vaIdx]!) * ny + (pBz - a.vz[vaIdx]!) * nz + fpTol < cullBound) {
    if (counters) {
      counters.edgePairsEliminatedSphere++;
    }

    return false;
  }

  if (counters) {
    counters.edgePairsEvaluated++;
  }

  const sep = evalSupportMinB(b, nx, ny, nz, useHcB, scratch, counters) - evalSupportMaxA(a, nx, ny, nz, useHcA, scratch, counters);
  const bestSep = f[30]!;

  if (sep > bestSep + EDGE_TIE_EPS || (sep > margin && bestSep <= margin)) {
    f[30] = sep;
    f[31] = nx;
    f[32] = ny;
    f[33] = nz;
    f[43] = Math.max(cullBound, sep);
    const si = scratch.i;
    si[1] = SatAxisKind.edge;
    si[2] = ea;
    si[3] = eb;

    if (sep > margin) {
      if (counters) {
        counters.earlyExits++;
      }

      return true;
    }
  }

  return false;
};

const testEdgePairsGauss = (
  a: CookedConvexMeta,
  b: CookedConvexMeta,
  useSphereCull: boolean,
  useHcA: boolean,
  useHcB: boolean,
  margin: number,
  scratch: ConvexSatScratch,
  counters?: SatCounters,
): boolean => {
  const aE = a.edgeCount;
  const bF = b.faceCount;
  const bE = b.edgeCount;
  const bFnxBuf = scratch.bFnx;
  const bFnyBuf = scratch.bFny;
  const bFnzBuf = scratch.bFnz;
  const bFaceDot = scratch.bFaceDot;
  const bDxcX = scratch.bDxcX;
  const bDxcY = scratch.bDxcY;
  const bDxcZ = scratch.bDxcZ;
  const bEdgeF0 = b.edgeF0;
  const bEdgeF1 = b.edgeF1;

  for (let ea = 0; ea < aE; ea++) {
    const fa0 = a.edgeF0[ea]!;
    const fa1 = a.edgeF1[ea]!;
    const a1x = a.fnx[fa0]!;
    const a1y = a.fny[fa0]!;
    const a1z = a.fnz[fa0]!;
    const a2x = a.fnx[fa1]!;
    const a2y = a.fny[fa1]!;
    const a2z = a.fnz[fa1]!;
    const bxaX = a2y * a1z - a2z * a1y;
    const bxaY = a2z * a1x - a2x * a1z;
    const bxaZ = a2x * a1y - a2y * a1x;

    // Project negated B face normals onto bxa once per face (F_B sequential dots instead of 2*E_B indexed dots).
    for (let fb = 0; fb < bF; fb++) {
      bFaceDot[fb] = -(bFnxBuf[fb]! * bxaX + bFnyBuf[fb]! * bxaY + bFnzBuf[fb]! * bxaZ);
    }

    for (let eb = 0; eb < bE; eb++) {
      if (counters) {
        counters.edgePairsTotal++;
      }

      const cba = bFaceDot[bEdgeF0[eb]!]!;
      const dba = bFaceDot[bEdgeF1[eb]!]!;

      if (cba * dba > GAUSS_MAP_EPS) {
        if (counters) {
          counters.edgePairsEliminatedGauss++;
        }

        continue;
      }

      const dxcX = bDxcX[eb]!;
      const dxcY = bDxcY[eb]!;
      const dxcZ = bDxcZ[eb]!;
      const adc = a1x * dxcX + a1y * dxcY + a1z * dxcZ;
      const bdc = a2x * dxcX + a2y * dxcY + a2z * dxcZ;

      if (adc * bdc > GAUSS_MAP_EPS || cba * bdc < -GAUSS_MAP_EPS) {
        if (counters) {
          counters.edgePairsEliminatedGauss++;
        }

        continue;
      }

      if (evaluateGaussEdgeCandidate(a, b, ea, eb, useSphereCull, useHcA, useHcB, margin, scratch, counters)) {
        return true;
      }
    }
  }

  return false;
};

const testEdgePairsFull = (
  a: CookedConvexMeta,
  b: CookedConvexMeta,
  useSphereCull: boolean,
  useHcA: boolean,
  useHcB: boolean,
  margin: number,
  scratch: ConvexSatScratch,
  counters?: SatCounters,
): boolean => {
  const f = scratch.f;
  const si = scratch.i;
  const dcx = f[38]!;
  const dcy = f[39]!;
  const dcz = f[40]!;
  const sumInR = f[41]!;
  const fpTol = f[42]!;
  const aE = a.edgeCount;
  const bE = b.edgeCount;
  const bEdxBuf = scratch.bEdx;
  const bEdyBuf = scratch.bEdy;
  const bEdzBuf = scratch.bEdz;

  let bestSep = f[30]!;
  let cullBound = f[43]!;

  for (let ea = 0; ea < aE; ea++) {
    const ux = a.edx[ea]!;
    const uy = a.edy[ea]!;
    const uz = a.edz[ea]!;

    for (let eb = 0; eb < bE; eb++) {
      if (counters) {
        counters.edgePairsTotal++;
      }

      const vxB = bEdxBuf[eb]!;
      const vyB = bEdyBuf[eb]!;
      const vzB = bEdzBuf[eb]!;
      let nx = uy * vzB - uz * vyB;
      let ny = uz * vxB - ux * vzB;
      let nz = ux * vyB - uy * vxB;
      const lenSq = nx * nx + ny * ny + nz * nz;

      if (lenSq <= EDGE_CROSS_LEN_SQ_EPS) {
        continue;
      }

      const invLen = 1 / Math.sqrt(lenSq);
      nx *= invLen;
      ny *= invLen;
      nz *= invLen;

      if (useSphereCull && cullBound > -Infinity && Math.abs(dcx * nx + dcy * ny + dcz * nz) - sumInR + fpTol < cullBound) {
        if (counters) {
          counters.edgePairsEliminatedSphere++;
        }

        continue;
      }

      if (counters) {
        counters.edgePairsEvaluated++;
      }

      const ab = evalSupportMinB(b, nx, ny, nz, useHcB, scratch, counters) - evalSupportMaxA(a, nx, ny, nz, useHcA, scratch, counters);
      const ba = evalSupportMinA(a, nx, ny, nz, useHcA, scratch, counters) - evalSupportMaxB(b, nx, ny, nz, useHcB, scratch, counters);
      const sep = Math.max(ab, ba);

      if (ba > ab) {
        nx = -nx;
        ny = -ny;
        nz = -nz;
      }

      if (sep > bestSep + EDGE_TIE_EPS || (sep > margin && bestSep <= margin)) {
        bestSep = sep;
        cullBound = Math.max(cullBound, sep);
        f[30] = sep;
        f[31] = nx;
        f[32] = ny;
        f[33] = nz;
        si[1] = SatAxisKind.edge;
        si[2] = ea;
        si[3] = eb;

        if (sep > margin) {
          f[43] = cullBound;

          if (counters) {
            counters.earlyExits++;
          }

          return true;
        }
      }
    }
  }

  f[43] = cullBound;

  return false;
};

const restoreCachedFallback = (scratch: ConvexSatScratch): void => {
  const f = scratch.f;

  if (f[30] === -Infinity && f[44]! > -Infinity) {
    const si = scratch.i;
    f[30] = f[44]!;
    f[31] = f[45]!;
    f[32] = f[46]!;
    f[33] = f[47]!;
    si[1] = si[9]!;
    si[2] = si[10]!;
    si[3] = si[11]!;
  }
};

const evaluateSatCore = (
  a: CookedConvexMeta,
  b: CookedConvexMeta,
  useSphereCull: boolean,
  useGaussMap: boolean,
  useHcA: boolean,
  useHcB: boolean,
  useCachedAxis: boolean,
  margin: number,
  scratch: ConvexSatScratch,
  cache?: ConvexPairCache,
  counters?: SatCounters,
): boolean => {
  if (useCachedAxis && cache && cache.kind !== SatAxisKind.none && testCachedAxis(a, b, useHcA, useHcB, margin, scratch, cache, counters)) {
    return commitSat(scratch, margin, cache);
  }

  if (
    testFacesA(a, b, useSphereCull, useHcB, margin, scratch, counters) ||
    testFacesB(a, b, useSphereCull, useHcA, margin, scratch, counters)
  ) {
    return commitSat(scratch, margin, cache);
  }

  transformEdgesB(b, useGaussMap, scratch);

  const earlyEdge = useGaussMap
    ? testEdgePairsGauss(a, b, useSphereCull, useHcA, useHcB, margin, scratch, counters)
    : testEdgePairsFull(a, b, useSphereCull, useHcA, useHcB, margin, scratch, counters);

  if (!earlyEdge) {
    restoreCachedFallback(scratch);
  }

  return commitSat(scratch, margin, cache);
};

/**
 * Evaluate local-space Separating Axis Test between two closed convex polyhedra (or boxes).
 *
 * Works entirely in A's local frame using relative transform T_{B->A} = (R_A^T R_B, R_A^T(pB - pA)).
 * Populates `scratch` with exact separation, A-to-B normal (local and world), winning feature,
 * and relative transform for downstream manifold generation. Returns `true` if `separation <= margin`.
 */
export const evaluateConvexSat = (
  a: CookedConvexMeta,
  posA: V,
  rotA: QuaternionLike,
  b: CookedConvexMeta,
  posB: V,
  rotB: QuaternionLike,
  scratch: ConvexSatScratch,
  options?: SatOptions,
  cache?: ConvexPairCache,
  tokenA?: object,
  tokenB?: object,
): boolean => {
  const useSphereCull = options?.useInscribedSphereCulling ?? true;
  const useGaussMap = options?.useGaussMapPruning ?? true;
  const useHillClimb = options?.useHillClimbing ?? true;
  const hcThreshold = options?.hillClimbThreshold ?? DEFAULT_HILL_CLIMB_THRESHOLD;
  const useCachedAxis = options?.useCachedAxis ?? cache !== undefined;
  const margin = options?.earlyExitMargin ?? 0;

  prepareRelativeFrame(a, posA, rotA, b, posB, rotB, scratch);
  initSatState(a, b, scratch, cache, tokenA, tokenB);

  return evaluateSatCore(
    a,
    b,
    useSphereCull,
    useGaussMap,
    useHillClimb && a.vertexCount >= hcThreshold,
    useHillClimb && b.vertexCount >= hcThreshold,
    useCachedAxis,
    margin,
    scratch,
    cache,
    options?.counters,
  );
};
