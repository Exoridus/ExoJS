import type { QuaternionLike } from '#math/Quaternion';
import type { Vector3Like as V } from '#math/Vector3';

import type { CookedConvexMeta } from './ConvexMetadata';
import {
  type ConvexPairCache,
  type ConvexSatScratch,
  evaluateConvexSat,
  SatAxisKind,
  type SatCounters,
  type SatOptions,
  supportMaxLinearIndexed,
  supportMinLinearIndexed,
} from './ConvexSat';
import type { Hull } from './geometry';
import type { Manifold } from './Manifold';

export const FACE_ALIGNMENT_COS = 1 - 1e-10;

export const unitClamp = (x: number): number => {
  if (x < 0) {
    return 0;
  }

  if (x > 1) {
    return 1;
  }

  return x;
};

export const findBestFace = (m: CookedConvexMeta, nx: number, ny: number, nz: number, sign: number): number => {
  const fnx = m.fnx;
  const fny = m.fny;
  const fnz = m.fnz;
  const count = m.faceCount;
  let bestIdx = -1;
  let bestDot = -Infinity;

  for (let i = 0; i < count; i++) {
    const d = sign * (nx * fnx[i]! + ny * fny[i]! + nz * fnz[i]!);

    if (d > bestDot) {
      bestDot = d;
      bestIdx = i;
    }
  }

  return bestIdx;
};

/** Clip polygon in `scratch.clipIn*` against one outward side plane `(ax, ay, az) . (p - x) <= 0`. */
export const clipAgainstSidePlane = (
  size: number,
  xx: number,
  xy: number,
  xz: number,
  ax: number,
  ay: number,
  az: number,
  scratch: ConvexSatScratch,
): number => {
  if (size * 2 + 2 > scratch.clipOutX.length) {
    scratch.ensureClipCapacity(size * 2 + 4);
  }

  const inX = scratch.clipInX;
  const inY = scratch.clipInY;
  const inZ = scratch.clipInZ;
  const outX = scratch.clipOutX;
  const outY = scratch.clipOutY;
  const outZ = scratch.clipOutZ;

  let px = inX[size - 1]!;
  let py = inY[size - 1]!;
  let pz = inZ[size - 1]!;
  let d = ax * (px - xx) + ay * (py - xy) + az * (pz - xz);
  let count = 0;

  for (let t = 0; t < size; t++) {
    const qx = inX[t]!;
    const qy = inY[t]!;
    const qz = inZ[t]!;
    const e = ax * (qx - xx) + ay * (qy - xy) + az * (qz - xz);

    if ((d < 0 && e > 0) || (d > 0 && e < 0)) {
      const s = d / (d - e);
      outX[count] = px + s * (qx - px);
      outY[count] = py + s * (qy - py);
      outZ[count] = pz + s * (qz - pz);
      count++;
    }

    if (e <= 0) {
      outX[count] = qx;
      outY[count] = qy;
      outZ[count] = qz;
      count++;
    }

    px = qx;
    py = qy;
    pz = qz;
    d = e;
  }

  scratch.clipInX = outX;
  scratch.clipInY = outY;
  scratch.clipInZ = outZ;
  scratch.clipOutX = inX;
  scratch.clipOutY = inY;
  scratch.clipOutZ = inZ;

  return count;
};

/** Select at most 4 spread witnesses from `scratch.clipIn*` and emit world-space points into `manifold`. */
export const reduceLocalPatch = (
  size: number,
  nx: number,
  ny: number,
  nz: number,
  plane: number,
  refPos: V,
  rOff: number,
  margin: number,
  scratch: ConvexSatScratch,
  manifold: Manifold,
): void => {
  if (size === 0) {
    return;
  }

  const f = scratch.f;
  const r00 = f[rOff]!;
  const r01 = f[rOff + 1]!;
  const r02 = f[rOff + 2]!;
  const r10 = f[rOff + 3]!;
  const r11 = f[rOff + 4]!;
  const r12 = f[rOff + 5]!;
  const r20 = f[rOff + 6]!;
  const r21 = f[rOff + 7]!;
  const r22 = f[rOff + 8]!;

  // World-space tie-break direction w = (1, 0.5, 0.25) pulled into ref local space: R_ref^T * w.
  const twx = r00 + 0.5 * r10 + 0.25 * r20;
  const twy = r01 + 0.5 * r11 + 0.25 * r21;
  const twz = r02 + 0.5 * r12 + 0.25 * r22;

  const inX = scratch.clipInX;
  const inY = scratch.clipInY;
  const inZ = scratch.clipInZ;
  const selected = scratch.selected;
  const minDepth = -margin - 1e-10;
  const tieFloor = margin > 0 ? minDepth : 0;

  for (let k = 0; k < 4; k++) {
    let priority = -Infinity;
    let best = -Infinity;
    let index = -1;

    for (let t = 0; t < size; t++) {
      const px = inX[t]!;
      const py = inY[t]!;
      const pz = inZ[t]!;
      const depth = plane - (nx * px + ny * py + nz * pz);

      if (depth < minDepth) {
        continue;
      }

      let score = k ? Infinity : depth;

      for (let l = 0; l < k; l++) {
        const sIdx = selected[l]!;
        const dx = px - inX[sIdx]!;
        const dy = py - inY[sIdx]!;
        const dz = pz - inZ[sIdx]!;
        score = Math.min(score, dx * dx + dy * dy + dz * dz);
      }

      const tie = px * twx + py * twy + pz * twz;
      const tolerance = k ? Math.max(best, 0) * 0.001 : 0.0005;
      const validTie = k ? score > 0 : score > tieFloor;

      if (score > best + tolerance || (validTie && Math.abs(score - best) <= tolerance && tie > priority)) {
        priority = tie;
        index = t;
        best = score;
      }
    }

    if (index < 0 || (k && best < 1e-18)) {
      break;
    }

    selected[k] = index;
    const px = inX[index]!;
    const py = inY[index]!;
    const pz = inZ[index]!;
    const rawDepth = plane - (nx * px + ny * py + nz * pz);
    const depth = margin > 0 ? rawDepth : Math.max(0, rawDepth);
    const wx = px + 0.5 * depth * nx;
    const wy = py + 0.5 * depth * ny;
    const wz = pz + 0.5 * depth * nz;
    manifold
      .point(depth)
      .set(refPos.x + r00 * wx + r01 * wy + r02 * wz, refPos.y + r10 * wx + r11 * wy + r12 * wz, refPos.z + r20 * wx + r21 * wy + r22 * wz);
  }
};

/** Clip incident polygon in `scratch.clipIn*` against reference face `refIdx` and reduce to manifold. */
export const clipFaceAndReduce = (
  ref: CookedConvexMeta,
  refIdx: number,
  sizeIn: number,
  nx: number,
  ny: number,
  nz: number,
  plane: number,
  refPos: V,
  rOff: number,
  margin: number,
  scratch: ConvexSatScratch,
  manifold: Manifold,
): void => {
  const faceStart = ref.faceOffsets[refIdx]!;
  const faceEnd = ref.faceOffsets[refIdx + 1]!;
  const faceLen = faceEnd - faceStart;
  const faceVerts = ref.faceVerts;
  const rvx = ref.vx;
  const rvy = ref.vy;
  const rvz = ref.vz;
  let size = sizeIn;

  for (let k = 0; k < faceLen && size > 0; k++) {
    const i0 = faceVerts[faceStart + k]!;
    const i1 = faceVerts[faceStart + (k + 1 === faceLen ? 0 : k + 1)]!;
    const xx = rvx[i0]!;
    const xy = rvy[i0]!;
    const xz = rvz[i0]!;
    const ux = rvx[i1]! - xx;
    const uy = rvy[i1]! - xy;
    const uz = rvz[i1]! - xz;
    const ax = uy * nz - uz * ny;
    const ay = uz * nx - ux * nz;
    const az = ux * ny - uy * nx;
    size = clipAgainstSidePlane(size, xx, xy, xz, ax, ay, az, scratch);
  }

  reduceLocalPatch(size, nx, ny, nz, plane, refPos, rOff, margin, scratch, manifold);
};

export const emitWorldWitnessFromA = (
  posA: V,
  wx: number,
  wy: number,
  wz: number,
  depth: number,
  scratch: ConvexSatScratch,
  manifold: Manifold,
): void => {
  const f = scratch.f;
  manifold
    .point(depth)
    .set(
      posA.x + f[0]! * wx + f[1]! * wy + f[2]! * wz,
      posA.y + f[3]! * wx + f[4]! * wy + f[5]! * wz,
      posA.z + f[6]! * wx + f[7]! * wy + f[8]! * wz,
    );
};

const tryFastEdgeWitness = (
  a: CookedConvexMeta,
  posA: V,
  b: CookedConvexMeta,
  maxA: number,
  minB: number,
  depth: number,
  scratch: ConvexSatScratch,
  manifold: Manifold,
  counters?: SatCounters,
): boolean => {
  if (scratch.i[1] !== SatAxisKind.edge) {
    return false;
  }

  const f = scratch.f;
  const nx = f[31]!;
  const ny = f[32]!;
  const nz = f[33]!;
  const ea = scratch.i[2]!;
  const eb = scratch.i[3]!;
  const a0 = a.edgeV0[ea]!;
  const a1 = a.edgeV1[ea]!;
  const px = a.vx[a0]!;
  const py = a.vy[a0]!;
  const pz = a.vz[a0]!;
  const p1x = a.vx[a1]!;
  const p1y = a.vy[a1]!;
  const p1z = a.vz[a1]!;

  const b0 = b.edgeV0[eb]!;
  const b1 = b.edgeV1[eb]!;
  const qx = f[27]! + f[18]! * b.vx[b0]! + f[19]! * b.vy[b0]! + f[20]! * b.vz[b0]!;
  const qy = f[28]! + f[21]! * b.vx[b0]! + f[22]! * b.vy[b0]! + f[23]! * b.vz[b0]!;
  const qz = f[29]! + f[24]! * b.vx[b0]! + f[25]! * b.vy[b0]! + f[26]! * b.vz[b0]!;
  const q1x = f[27]! + f[18]! * b.vx[b1]! + f[19]! * b.vy[b1]! + f[20]! * b.vz[b1]!;
  const q1y = f[28]! + f[21]! * b.vx[b1]! + f[22]! * b.vy[b1]! + f[23]! * b.vz[b1]!;
  const q1z = f[29]! + f[24]! * b.vx[b1]! + f[25]! * b.vy[b1]! + f[26]! * b.vz[b1]!;

  if (Math.min(px * nx + py * ny + pz * nz, p1x * nx + p1y * ny + p1z * nz) < maxA - 1e-8) {
    return false;
  }

  if (Math.max(qx * nx + qy * ny + qz * nz, q1x * nx + q1y * ny + q1z * nz) > minB + 1e-8) {
    return false;
  }

  const ux = p1x - px;
  const uy = p1y - py;
  const uz = p1z - pz;
  const vx = q1x - qx;
  const vy = q1y - qy;
  const vz = q1z - qz;
  const aa = ux * ux + uy * uy + uz * uz;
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

  if (!(det > 0)) {
    return false;
  }

  const dvx = dy * vz - dz * vy;
  const dvy = dz * vx - dx * vz;
  const dvz = dx * vy - dy * vx;
  let s = unitClamp((dvx * cx + dvy * cy + dvz * cz) / det);
  const t = bb > 0 ? unitClamp((s * ab - dv) / bb) : 0;
  s = aa > 0 ? unitClamp((du + t * ab) / aa) : 0;

  if (!(s > 1e-9 && s < 1 - 1e-9 && t > 1e-9 && t < 1 - 1e-9)) {
    return false;
  }

  if (counters) {
    counters.edgeWitnessFastPath++;
  }

  const wx = px + s * ux + 0.5 * (dx + t * vx - s * ux);
  const wy = py + s * uy + 0.5 * (dy + t * vy - s * uy);
  const wz = pz + s * uz + 0.5 * (dz + t * vz - s * uz);
  emitWorldWitnessFromA(posA, wx, wy, wz, depth, scratch, manifold);

  return true;
};

/** Compute edge-edge or vertex witness point in A's local space and emit to world space. */
const buildEdgeWitnessLocal = (
  a: CookedConvexMeta,
  posA: V,
  b: CookedConvexMeta,
  margin: number,
  scratch: ConvexSatScratch,
  manifold: Manifold,
  counters?: SatCounters,
): void => {
  if (counters) {
    counters.edgeWitnessCalls++;
  }

  const f = scratch.f;
  const nx = f[31]!;
  const ny = f[32]!;
  const nz = f[33]!;
  const rawDepth = -f[30]!;
  const depth = margin > 0 ? rawDepth : Math.max(0, rawDepth);

  const maxA = supportMaxLinearIndexed(a, nx, ny, nz, scratch);
  const maxIdxA = scratch.i[6]!;
  const nBx = f[18]! * nx + f[21]! * ny + f[24]! * nz;
  const nBy = f[19]! * nx + f[22]! * ny + f[25]! * nz;
  const nBz = f[20]! * nx + f[23]! * ny + f[26]! * nz;
  const minB = f[27]! * nx + f[28]! * ny + f[29]! * nz + supportMinLinearIndexed(b, nBx, nBy, nBz, scratch);
  const minIdxB = scratch.i[6]!;

  if (tryFastEdgeWitness(a, posA, b, maxA, minB, depth, scratch, manifold, counters)) {
    return;
  }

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

    for (let j = -1; j < b.edgeCount; j++) {
      const ib0 = j < 0 ? minIdxB : b.edgeV0[j]!;
      const ib1 = j < 0 ? minIdxB : b.edgeV1[j]!;
      const qx = tx + r00 * b.vx[ib0]! + r01 * b.vy[ib0]! + r02 * b.vz[ib0]!;
      const qy = ty + r10 * b.vx[ib0]! + r11 * b.vy[ib0]! + r12 * b.vz[ib0]!;
      const qz = tz + r20 * b.vx[ib0]! + r21 * b.vy[ib0]! + r22 * b.vz[ib0]!;
      const q1x = tx + r00 * b.vx[ib1]! + r01 * b.vy[ib1]! + r02 * b.vz[ib1]!;
      const q1y = ty + r10 * b.vx[ib1]! + r11 * b.vy[ib1]! + r12 * b.vz[ib1]!;
      const q1z = tz + r20 * b.vx[ib1]! + r21 * b.vy[ib1]! + r22 * b.vz[ib1]!;

      if (Math.max(qx * nx + qy * ny + qz * nz, q1x * nx + q1y * ny + q1z * nz) > minB + 1e-8) {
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

  emitWorldWitnessFromA(posA, bestWx, bestWy, bestWz, depth, scratch, manifold);
};

const clipReferenceFaceA = (
  a: CookedConvexMeta,
  posA: V,
  b: CookedConvexMeta,
  refIdx: number,
  nBx: number,
  nBy: number,
  nBz: number,
  margin: number,
  scratch: ConvexSatScratch,
  manifold: Manifold,
): void => {
  const incIdx = findBestFace(b, nBx, nBy, nBz, -1);

  if (incIdx < 0) {
    return;
  }

  const f = scratch.f;
  const start = b.faceOffsets[incIdx]!;
  const end = b.faceOffsets[incIdx + 1]!;
  const count = end - start;
  scratch.ensureClipCapacity(count + 4);
  const inX = scratch.clipInX;
  const inY = scratch.clipInY;
  const inZ = scratch.clipInZ;

  for (let k = 0; k < count; k++) {
    const vi = b.faceVerts[start + k]!;
    const x = b.vx[vi]!;
    const y = b.vy[vi]!;
    const z = b.vz[vi]!;
    inX[k] = f[27]! + f[18]! * x + f[19]! * y + f[20]! * z;
    inY[k] = f[28]! + f[21]! * x + f[22]! * y + f[23]! * z;
    inZ[k] = f[29]! + f[24]! * x + f[25]! * y + f[26]! * z;
  }

  clipFaceAndReduce(a, refIdx, count, a.fnx[refIdx]!, a.fny[refIdx]!, a.fnz[refIdx]!, a.fd[refIdx]!, posA, 0, margin, scratch, manifold);
};

const clipReferenceFaceB = (
  a: CookedConvexMeta,
  b: CookedConvexMeta,
  posB: V,
  refIdx: number,
  nxA: number,
  nyA: number,
  nzA: number,
  margin: number,
  scratch: ConvexSatScratch,
  manifold: Manifold,
): void => {
  const incIdx = findBestFace(a, nxA, nyA, nzA, 1);

  if (incIdx < 0) {
    return;
  }

  const f = scratch.f;
  const start = a.faceOffsets[incIdx]!;
  const end = a.faceOffsets[incIdx + 1]!;
  const count = end - start;
  scratch.ensureClipCapacity(count + 4);
  const inX = scratch.clipInX;
  const inY = scratch.clipInY;
  const inZ = scratch.clipInZ;

  for (let k = 0; k < count; k++) {
    const vi = a.faceVerts[start + k]!;
    const dx = a.vx[vi]! - f[27]!;
    const dy = a.vy[vi]! - f[28]!;
    const dz = a.vz[vi]! - f[29]!;
    inX[k] = f[18]! * dx + f[21]! * dy + f[24]! * dz;
    inY[k] = f[19]! * dx + f[22]! * dy + f[25]! * dz;
    inZ[k] = f[20]! * dx + f[23]! * dy + f[26]! * dz;
  }

  clipFaceAndReduce(b, refIdx, count, b.fnx[refIdx]!, b.fny[refIdx]!, b.fnz[refIdx]!, b.fd[refIdx]!, posB, 9, margin, scratch, manifold);
};

/**
 * Populate `manifold` from the SAT state currently stored in `scratch`.
 * Clips incident/reference faces in local space and transforms only final witnesses to world space.
 */
export const buildConvexManifold = (
  a: CookedConvexMeta,
  posA: V,
  b: CookedConvexMeta,
  posB: V,
  scratch: ConvexSatScratch,
  manifold: Manifold,
  margin = 0,
  counters?: SatCounters,
): void => {
  const f = scratch.f;
  const nxA = f[31]!;
  const nyA = f[32]!;
  const nzA = f[33]!;
  manifold.normal.set(f[34]!, f[35]!, f[36]!);

  const kind = scratch.i[1] as SatAxisKind;
  const nBx = f[18]! * nxA + f[21]! * nyA + f[24]! * nzA;
  const nBy = f[19]! * nxA + f[22]! * nyA + f[25]! * nzA;
  const nBz = f[20]! * nxA + f[23]! * nyA + f[26]! * nzA;

  let refSide = 0;
  let refIdx = -1;

  if (kind === SatAxisKind.faceA) {
    refSide = 1;
    refIdx = scratch.i[2]!;
  } else if (kind === SatAxisKind.faceB) {
    refSide = 2;
    refIdx = scratch.i[3]!;
  } else {
    const fa = findBestFace(a, nxA, nyA, nzA, 1);

    if (fa >= 0 && a.fnx[fa]! * nxA + a.fny[fa]! * nyA + a.fnz[fa]! * nzA > FACE_ALIGNMENT_COS) {
      refSide = 1;
      refIdx = fa;
    } else {
      const fb = findBestFace(b, nBx, nBy, nBz, -1);

      if (fb >= 0 && b.fnx[fb]! * nBx + b.fny[fb]! * nBy + b.fnz[fb]! * nBz < -FACE_ALIGNMENT_COS) {
        refSide = 2;
        refIdx = fb;
      }
    }
  }

  if (refSide === 1) {
    if (counters) {
      counters.clipCalls++;
    }

    clipReferenceFaceA(a, posA, b, refIdx, nBx, nBy, nBz, margin, scratch, manifold);
  } else if (refSide === 2) {
    if (counters) {
      counters.clipCalls++;
    }

    clipReferenceFaceB(a, b, posB, refIdx, nxA, nyA, nzA, margin, scratch, manifold);
  }

  if (manifold.count === 0) {
    buildEdgeWitnessLocal(a, posA, b, margin, scratch, manifold, counters);
  }
};

/** Full production convex-vs-convex (or convex-vs-box) collision entry point writing into `manifold`. */
export const collideConvexMetaPair = (
  a: CookedConvexMeta,
  posA: V,
  rotA: QuaternionLike,
  b: CookedConvexMeta,
  posB: V,
  rotB: QuaternionLike,
  scratch: ConvexSatScratch,
  manifold: Manifold,
  options?: SatOptions,
  cache?: ConvexPairCache,
  tokenA?: object,
  tokenB?: object,
): boolean => {
  if (!evaluateConvexSat(a, posA, rotA, b, posB, rotB, scratch, options, cache, tokenA, tokenB)) {
    return false;
  }

  buildConvexManifold(a, posA, b, posB, scratch, manifold, options?.earlyExitMargin ?? 0, options?.counters);

  return manifold.count > 0;
};

/** Convenience adapter resolving `Hull` poses for convex-vs-convex and convex-vs-box pairs. */
export const collideConvexHulls = (
  metaA: CookedConvexMeta,
  hullA: Hull,
  metaB: CookedConvexMeta,
  hullB: Hull,
  scratch: ConvexSatScratch,
  manifold: Manifold,
  options?: SatOptions,
  cache?: ConvexPairCache,
): boolean =>
  collideConvexMetaPair(
    metaA,
    hullA.colliderPosition,
    hullA.colliderRotation,
    metaB,
    hullB.colliderPosition,
    hullB.colliderRotation,
    scratch,
    manifold,
    options,
    cache,
    hullA.convex ?? hullA,
    hullB.convex ?? hullB,
  );
