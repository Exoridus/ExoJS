import type { QuaternionLike } from '#math/Quaternion';
import type { Vector3Like as V } from '#math/Vector3';

import {
  type ConvexSatScratch,
  DEFAULT_HILL_CLIMB_THRESHOLD,
  EDGE_TIE_EPS,
  evalSupportMaxA,
  evalSupportMinA,
  SatAxisKind,
  supportMaxLinearIndexed,
  writeRotationMatrix,
} from './convexCache';
import {
  clipAgainstSidePlane,
  clipFaceAndReduce,
  emitWorldWitnessFromA,
  FACE_ALIGNMENT_COS,
  findBestFace,
  reduceLocalPatch,
  unitClamp,
} from './convexManifold';
import type { CookedConvexMeta } from './convexMetadata';
import type { Manifold } from './Manifold';

/**
 * Triangle local coordinates stored in scratch.f[9..29] during collideConvexTriangleLocal:
 *  [9..11]  v0,  [12..14] v1,  [15..17] v2
 *  [18..20] tn (unit triangle face normal)
 *  [21..23] e0 (v1-v0), [24..26] e1 (v2-v1), [27..29] e2 (v0-v2)
 */
const prepareLocalTriangle = (t0Rel: V, t1Rel: V, t2Rel: V, scratch: ConvexSatScratch): boolean => {
  const f = scratch.f;
  const ra00 = f[0]!;
  const ra01 = f[1]!;
  const ra02 = f[2]!;
  const ra10 = f[3]!;
  const ra11 = f[4]!;
  const ra12 = f[5]!;
  const ra20 = f[6]!;
  const ra21 = f[7]!;
  const ra22 = f[8]!;

  const v0x = ra00 * t0Rel.x + ra10 * t0Rel.y + ra20 * t0Rel.z;
  const v0y = ra01 * t0Rel.x + ra11 * t0Rel.y + ra21 * t0Rel.z;
  const v0z = ra02 * t0Rel.x + ra12 * t0Rel.y + ra22 * t0Rel.z;

  const v1x = ra00 * t1Rel.x + ra10 * t1Rel.y + ra20 * t1Rel.z;
  const v1y = ra01 * t1Rel.x + ra11 * t1Rel.y + ra21 * t1Rel.z;
  const v1z = ra02 * t1Rel.x + ra12 * t1Rel.y + ra22 * t1Rel.z;

  const v2x = ra00 * t2Rel.x + ra10 * t2Rel.y + ra20 * t2Rel.z;
  const v2y = ra01 * t2Rel.x + ra11 * t2Rel.y + ra21 * t2Rel.z;
  const v2z = ra02 * t2Rel.x + ra12 * t2Rel.y + ra22 * t2Rel.z;

  const e0x = v1x - v0x;
  const e0y = v1y - v0y;
  const e0z = v1z - v0z;
  const e1x = v2x - v1x;
  const e1y = v2y - v1y;
  const e1z = v2z - v1z;
  const e2x = v0x - v2x;
  const e2y = v0y - v2y;
  const e2z = v0z - v2z;

  const tnxRaw = e0y * (v2z - v0z) - e0z * (v2y - v0y);
  const tnyRaw = e0z * (v2x - v0x) - e0x * (v2z - v0z);
  const tnzRaw = e0x * (v2y - v0y) - e0y * (v2x - v0x);
  const tnLenSq = tnxRaw * tnxRaw + tnyRaw * tnyRaw + tnzRaw * tnzRaw;

  if (!(tnLenSq > 1e-30)) {
    return false;
  }

  const tnInv = 1 / Math.sqrt(tnLenSq);
  f[9] = v0x;
  f[10] = v0y;
  f[11] = v0z;
  f[12] = v1x;
  f[13] = v1y;
  f[14] = v1z;
  f[15] = v2x;
  f[16] = v2y;
  f[17] = v2z;
  f[18] = tnxRaw * tnInv;
  f[19] = tnyRaw * tnInv;
  f[20] = tnzRaw * tnInv;
  f[21] = e0x;
  f[22] = e0y;
  f[23] = e0z;
  f[24] = e1x;
  f[25] = e1y;
  f[26] = e1z;
  f[27] = e2x;
  f[28] = e2y;
  f[29] = e2z;

  return true;
};

const satConvexTriangleFaces = (a: CookedConvexMeta, useHcA: boolean, scratch: ConvexSatScratch): boolean => {
  const f = scratch.f;
  const si = scratch.i;
  const v0x = f[9]!;
  const v0y = f[10]!;
  const v0z = f[11]!;
  const v1x = f[12]!;
  const v1y = f[13]!;
  const v1z = f[14]!;
  const v2x = f[15]!;
  const v2y = f[16]!;
  const v2z = f[17]!;

  let bestSep = -Infinity;
  let bestNx = 1;
  let bestNy = 0;
  let bestNz = 0;
  let bestKind: SatAxisKind = SatAxisKind.faceA;
  let bestFaceIdx = 0;

  for (let fi = 0; fi < a.faceCount; fi++) {
    const nx = a.fnx[fi]!;
    const ny = a.fny[fi]!;
    const nz = a.fnz[fi]!;
    const minT = Math.min(v0x * nx + v0y * ny + v0z * nz, v1x * nx + v1y * ny + v1z * nz, v2x * nx + v2y * ny + v2z * nz);
    const sep = minT - a.fd[fi]!;

    if (sep > bestSep + EDGE_TIE_EPS || (sep > 0 && bestSep <= 0)) {
      bestSep = sep;
      bestNx = nx;
      bestNy = ny;
      bestNz = nz;
      bestKind = SatAxisKind.faceA;
      bestFaceIdx = fi;

      if (sep > 0) {
        return false;
      }
    }
  }

  const tnx = f[18]!;
  const tny = f[19]!;
  const tnz = f[20]!;
  const tPlane = v0x * tnx + v0y * tny + v0z * tnz;
  const minTri = evalSupportMinA(a, tnx, tny, tnz, useHcA, scratch);
  const maxTri = evalSupportMaxA(a, tnx, tny, tnz, useHcA, scratch);
  const abTn = tPlane - maxTri;
  const baTn = minTri - tPlane;
  const sepTn = Math.max(abTn, baTn);

  if (sepTn > bestSep + EDGE_TIE_EPS || (sepTn > 0 && bestSep <= 0)) {
    bestSep = sepTn;
    const sign = abTn >= baTn ? 1 : -1;
    bestNx = tnx * sign;
    bestNy = tny * sign;
    bestNz = tnz * sign;
    bestKind = SatAxisKind.faceB;
    bestFaceIdx = abTn >= baTn ? 1 : 0;

    if (sepTn > 0) {
      return false;
    }
  }

  f[30] = bestSep;
  f[31] = bestNx;
  f[32] = bestNy;
  f[33] = bestNz;
  si[1] = bestKind;
  si[2] = bestFaceIdx;

  return true;
};

const satConvexTriangleEdges = (a: CookedConvexMeta, useHcA: boolean, scratch: ConvexSatScratch): boolean => {
  const f = scratch.f;
  const si = scratch.i;
  const v0x = f[9]!;
  const v0y = f[10]!;
  const v0z = f[11]!;
  const v1x = f[12]!;
  const v1y = f[13]!;
  const v1z = f[14]!;
  const v2x = f[15]!;
  const v2y = f[16]!;
  const v2z = f[17]!;

  const triCenterDist = Math.hypot((v0x + v1x + v2x) / 3, (v0y + v1y + v2y) / 3, (v0z + v1z + v2z) / 3);
  const fpTol =
    32 * Number.EPSILON * (triCenterDist + a.outerRadius + Math.hypot(f[21]!, f[22]!, f[23]!) + Math.hypot(f[24]!, f[25]!, f[26]!));

  let bestSep = f[30]!;

  for (let ea = 0; ea < a.edgeCount; ea++) {
    const ux = a.edx[ea]!;
    const uy = a.edy[ea]!;
    const uz = a.edz[ea]!;
    const vaIdx = a.edgeV0[ea]!;
    const pAx = a.vx[vaIdx]!;
    const pAy = a.vy[vaIdx]!;
    const pAz = a.vz[vaIdx]!;

    for (let et = 0; et < 3; et++) {
      const eOff = 21 + et * 3;
      const vxT = f[eOff]!;
      const vyT = f[eOff + 1]!;
      const vzT = f[eOff + 2]!;
      let nx = uy * vzT - uz * vyT;
      let ny = uz * vxT - ux * vzT;
      let nz = ux * vyT - uy * vxT;
      const lenSq = nx * nx + ny * ny + nz * nz;

      if (!(lenSq > 1e-30)) {
        continue;
      }

      const inv = 1 / Math.sqrt(lenSq);
      nx *= inv;
      ny *= inv;
      nz *= inv;

      const d0 = v0x * nx + v0y * ny + v0z * nz;
      const d1 = v1x * nx + v1y * ny + v1z * nz;
      const d2 = v2x * nx + v2y * ny + v2z * nz;
      const minT = Math.min(d0, d1, d2);
      const maxT = Math.max(d0, d1, d2);

      // Unconditional vertex upper bound on A (no closed-solid assumption on the open triangle).
      const paDot = pAx * nx + pAy * ny + pAz * nz;

      if (minT - paDot + fpTol <= bestSep && paDot - maxT + fpTol <= bestSep) {
        continue;
      }

      const ab = minT - evalSupportMaxA(a, nx, ny, nz, useHcA, scratch);
      const ba = evalSupportMinA(a, nx, ny, nz, useHcA, scratch) - maxT;
      const sep = Math.max(ab, ba);

      if (sep > bestSep + EDGE_TIE_EPS || (sep > 0 && bestSep <= 0)) {
        bestSep = sep;
        const sign = ab >= ba ? 1 : -1;
        f[30] = sep;
        f[31] = nx * sign;
        f[32] = ny * sign;
        f[33] = nz * sign;
        si[1] = SatAxisKind.edge;

        if (sep > 0) {
          return false;
        }
      }
    }
  }

  return true;
};

const isTriangleSeamLocal = (inactiveMask: number, scratch: ConvexSatScratch): boolean => {
  if (!inactiveMask) {
    return false;
  }

  const f = scratch.f;
  const nx = f[31]!;
  const ny = f[32]!;
  const nz = f[33]!;

  if (Math.abs(nx * f[18]! + ny * f[19]! + nz * f[20]!) > FACE_ALIGNMENT_COS) {
    return false;
  }

  const p0 = f[9]! * nx + f[10]! * ny + f[11]! * nz;
  const p1 = f[12]! * nx + f[13]! * ny + f[14]! * nz;
  const p2 = f[15]! * nx + f[16]! * ny + f[17]! * nz;

  for (let k = 0; k < 3; k++) {
    if (!(inactiveMask & (1 << k))) {
      continue;
    }

    let x = p0;
    let y = p1;
    let z = p2;

    if (k === 1) {
      x = p1;
      y = p2;
      z = p0;
    } else if (k === 2) {
      x = p2;
      y = p0;
      z = p1;
    }

    if (Math.abs(x - y) < 1e-9 && x < z - 1e-10) {
      return true;
    }

    if (inactiveMask & (1 << ((k + 1) % 3)) && y < x && y < z) {
      return true;
    }
  }

  return false;
};

const clipSolidFaceAgainstTriangle = (
  a: CookedConvexMeta,
  solidPos: V,
  tAlign: number,
  scratch: ConvexSatScratch,
  manifold: Manifold,
): void => {
  const f = scratch.f;
  const nx = f[31]!;
  const ny = f[32]!;
  const nz = f[33]!;
  const incIdx = findBestFace(a, nx, ny, nz, 1);

  if (incIdx < 0) {
    return;
  }

  const start = a.faceOffsets[incIdx]!;
  const end = a.faceOffsets[incIdx + 1]!;
  const count = end - start;
  scratch.ensureClipCapacity(count + 8);
  const inX = scratch.clipInX;
  const inY = scratch.clipInY;
  const inZ = scratch.clipInZ;

  for (let k = 0; k < count; k++) {
    const vi = a.faceVerts[start + k]!;
    inX[k] = a.vx[vi]!;
    inY[k] = a.vy[vi]!;
    inZ[k] = a.vz[vi]!;
  }

  // Front face [0,1,2] has outward normal +tn; back face [0,2,1] has outward normal -tn.
  const cnx = -nx;
  const cny = -ny;
  const cnz = -nz;
  const useFront = tAlign < 0;
  const off1 = useFront ? 12 : 15;
  const off2 = useFront ? 15 : 12;
  let size = count;

  for (let k = 0; k < 3 && size > 0; k++) {
    let aOff = 9;
    let bOff = off1;

    if (k === 1) {
      aOff = off1;
      bOff = off2;
    } else if (k === 2) {
      aOff = off2;
      bOff = 9;
    }

    const xx = f[aOff]!;
    const xy = f[aOff + 1]!;
    const xz = f[aOff + 2]!;
    const ux = f[bOff]! - xx;
    const uy = f[bOff + 1]! - xy;
    const uz = f[bOff + 2]! - xz;
    const ax = uy * cnz - uz * cny;
    const ay = uz * cnx - ux * cnz;
    const az = ux * cny - uy * cnx;
    size = clipAgainstSidePlane(size, xx, xy, xz, ax, ay, az, scratch);
  }

  const plane = cnx * f[9]! + cny * f[10]! + cnz * f[11]!;
  reduceLocalPatch(size, cnx, cny, cnz, plane, solidPos, 0, 0, scratch, manifold);
};

const buildTriangleEdgeWitness = (a: CookedConvexMeta, solidPos: V, scratch: ConvexSatScratch, manifold: Manifold): void => {
  const f = scratch.f;
  const nx = f[31]!;
  const ny = f[32]!;
  const nz = f[33]!;
  const maxA = supportMaxLinearIndexed(a, nx, ny, nz, scratch);
  const maxIdxA = scratch.i[6]!;

  const p0 = f[9]! * nx + f[10]! * ny + f[11]! * nz;
  const p1 = f[12]! * nx + f[13]! * ny + f[14]! * nz;
  const p2 = f[15]! * nx + f[16]! * ny + f[17]! * nz;
  let minT = p0;
  let minIdxT = 0;

  if (p1 < minT) {
    minT = p1;
    minIdxT = 1;
  }

  if (p2 < minT) {
    minT = p2;
    minIdxT = 2;
  }

  let bestDistSq = Infinity;
  let bestWx = a.vx[maxIdxA]!;
  let bestWy = a.vy[maxIdxA]!;
  let bestWz = a.vz[maxIdxA]!;

  for (let i = -1; i < a.edgeCount; i++) {
    const ia0 = i < 0 ? maxIdxA : a.edgeV0[i]!;
    const ia1 = i < 0 ? maxIdxA : a.edgeV1[i]!;
    const px = a.vx[ia0]!;
    const py = a.vy[ia0]!;
    const pz = a.vz[ia0]!;
    const p1x = a.vx[ia1]!;
    const p1y = a.vy[ia1]!;
    const p1z = a.vz[ia1]!;

    if (Math.min(px * nx + py * ny + pz * nz, p1x * nx + p1y * ny + p1z * nz) < maxA - 1e-8) {
      continue;
    }

    const ux = p1x - px;
    const uy = p1y - py;
    const uz = p1z - pz;
    const aa = ux * ux + uy * uy + uz * uz;

    for (let j = -1; j < 3; j++) {
      const it0 = j < 0 ? minIdxT : j;
      const it1 = j < 0 ? minIdxT : (j + 1) % 3;
      const o0 = 9 + it0 * 3;
      const o1 = 9 + it1 * 3;
      const qx = f[o0]!;
      const qy = f[o0 + 1]!;
      const qz = f[o0 + 2]!;
      const q1x = f[o1]!;
      const q1y = f[o1 + 1]!;
      const q1z = f[o1 + 2]!;

      if (Math.max(qx * nx + qy * ny + qz * nz, q1x * nx + q1y * ny + q1z * nz) > minT + 1e-8) {
        continue;
      }

      const vx = q1x - qx;
      const vy = q1y - qy;
      const vz = q1z - qz;
      const bb = vx * vx + vy * vy + vz * vz;
      const ab = ux * vx + uy * vy + uz * vz;
      const dx = qx - px;
      const dy = qy - py;
      const dz = qz - pz;
      const du = dx * ux + dy * uy + dz * uz;
      const dv = dx * vx + dy * vy + dz * vz;
      const cx = uy * vz - uz * vy;
      const cy = uz * vx - ux * vz;
      const cz = ux * vy - uy * vx;
      const det = cx * cx + cy * cy + cz * cz;
      let s = 0;

      if (det > 0) {
        const dvx = dy * vz - dz * vy;
        const dvy = dz * vx - dx * vz;
        const dvz = dx * vy - dy * vx;
        s = unitClamp((dvx * cx + dvy * cy + dvz * cz) / det);
      }

      const t = bb > 0 ? unitClamp((s * ab - dv) / bb) : 0;
      s = aa > 0 ? unitClamp((du + t * ab) / aa) : 0;
      const rx = dx + t * vx - s * ux;
      const ry = dy + t * vy - s * uy;
      const rz = dz + t * vz - s * uz;
      const score = rx * rx + ry * ry + rz * rz;

      if (score < bestDistSq) {
        bestDistSq = score;
        bestWx = px + s * ux + 0.5 * rx;
        bestWy = py + s * uy + 0.5 * ry;
        bestWz = pz + s * uz + 0.5 * rz;
      }
    }
  }

  emitWorldWitnessFromA(solidPos, bestWx, bestWy, bestWz, Math.max(0, -f[30]!), scratch, manifold);
};

/**
 * Local-space SAT + seam suppression + manifold clipping between a closed convex hull `a`
 * and an open two-sided triangle `(t0Rel, t1Rel, t2Rel)` relative to `solidPos` in world axes.
 *
 * Never applies closed-solid inscribed-sphere assumptions to the open triangle.
 */
export const collideConvexTriangleLocal = (
  a: CookedConvexMeta,
  solidPos: V,
  solidRot: QuaternionLike,
  t0Rel: V,
  t1Rel: V,
  t2Rel: V,
  inactiveMask: number,
  scratch: ConvexSatScratch,
  manifold: Manifold,
  rotPrepared = false,
): boolean => {
  const f = scratch.f;

  if (!rotPrepared) {
    writeRotationMatrix(solidRot, f, 0);
  }

  if (!prepareLocalTriangle(t0Rel, t1Rel, t2Rel, scratch)) {
    return false;
  }

  const useHcA = a.vertexCount >= DEFAULT_HILL_CLIMB_THRESHOLD;
  scratch.i[4] = 0;

  if (!satConvexTriangleFaces(a, useHcA, scratch) || !satConvexTriangleEdges(a, useHcA, scratch)) {
    return false;
  }

  if (isTriangleSeamLocal(inactiveMask, scratch)) {
    return false;
  }

  const nx = f[31]!;
  const ny = f[32]!;
  const nz = f[33]!;
  manifold.normal.set(f[0]! * nx + f[1]! * ny + f[2]! * nz, f[3]! * nx + f[4]! * ny + f[5]! * nz, f[6]! * nx + f[7]! * ny + f[8]! * nz);

  const fa = scratch.i[1] === SatAxisKind.faceA ? scratch.i[2]! : findBestFace(a, nx, ny, nz, 1);
  const aFaceAligned = fa >= 0 && a.fnx[fa]! * nx + a.fny[fa]! * ny + a.fnz[fa]! * nz > FACE_ALIGNMENT_COS;
  const tAlign = f[18]! * nx + f[19]! * ny + f[20]! * nz;

  if (aFaceAligned) {
    scratch.ensureClipCapacity(8);
    scratch.clipInX[0] = f[9]!;
    scratch.clipInY[0] = f[10]!;
    scratch.clipInZ[0] = f[11]!;
    scratch.clipInX[1] = f[12]!;
    scratch.clipInY[1] = f[13]!;
    scratch.clipInZ[1] = f[14]!;
    scratch.clipInX[2] = f[15]!;
    scratch.clipInY[2] = f[16]!;
    scratch.clipInZ[2] = f[17]!;
    clipFaceAndReduce(a, fa, 3, nx, ny, nz, a.fd[fa]!, solidPos, 0, 0, scratch, manifold);
  } else if (Math.abs(tAlign) > FACE_ALIGNMENT_COS) {
    clipSolidFaceAgainstTriangle(a, solidPos, tAlign, scratch, manifold);
  }

  if (manifold.count === 0) {
    buildTriangleEdgeWitness(a, solidPos, scratch, manifold);
  }

  return manifold.count > 0;
};
