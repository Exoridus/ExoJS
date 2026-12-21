import type { ConvexDistanceScratch } from './ConvexSupport';

const DEGEN_EPS = 1e-26;

/** Compact simplex vertices according to `keepIdx[0..count-1]` and write barycentric weights + closest point `v`. */
const compactSimplex = (scratch: ConvexDistanceScratch, count: number, keepIdx: Int32Array, lambdas: Float64Array): void => {
  const sAx = scratch.sAx;
  const sAy = scratch.sAy;
  const sAz = scratch.sAz;
  const sBx = scratch.sBx;
  const sBy = scratch.sBy;
  const sBz = scratch.sBz;
  const sWx = scratch.sWx;
  const sWy = scratch.sWy;
  const sWz = scratch.sWz;
  const sIdA = scratch.sIdA;
  const sIdB = scratch.sIdB;
  const sLambda = scratch.sLambda;

  // Read into scalar locals before writing back so in-place permutation never aliases.
  let ax0 = 0;
  let ay0 = 0;
  let az0 = 0;
  let bx0 = 0;
  let by0 = 0;
  let bz0 = 0;
  let wx0 = 0;
  let wy0 = 0;
  let wz0 = 0;
  let ia0 = 0;
  let ib0 = 0;
  let l0 = 0;

  let ax1 = 0;
  let ay1 = 0;
  let az1 = 0;
  let bx1 = 0;
  let by1 = 0;
  let bz1 = 0;
  let wx1 = 0;
  let wy1 = 0;
  let wz1 = 0;
  let ia1 = 0;
  let ib1 = 0;
  let l1 = 0;

  let ax2 = 0;
  let ay2 = 0;
  let az2 = 0;
  let bx2 = 0;
  let by2 = 0;
  let bz2 = 0;
  let wx2 = 0;
  let wy2 = 0;
  let wz2 = 0;
  let ia2 = 0;
  let ib2 = 0;
  let l2 = 0;

  let ax3 = 0;
  let ay3 = 0;
  let az3 = 0;
  let bx3 = 0;
  let by3 = 0;
  let bz3 = 0;
  let wx3 = 0;
  let wy3 = 0;
  let wz3 = 0;
  let ia3 = 0;
  let ib3 = 0;
  let l3 = 0;

  if (count >= 1) {
    const k = keepIdx[0]!;
    ax0 = sAx[k]!;
    ay0 = sAy[k]!;
    az0 = sAz[k]!;
    bx0 = sBx[k]!;
    by0 = sBy[k]!;
    bz0 = sBz[k]!;
    wx0 = sWx[k]!;
    wy0 = sWy[k]!;
    wz0 = sWz[k]!;
    ia0 = sIdA[k]!;
    ib0 = sIdB[k]!;
    l0 = lambdas[0]!;
  }

  if (count >= 2) {
    const k = keepIdx[1]!;
    ax1 = sAx[k]!;
    ay1 = sAy[k]!;
    az1 = sAz[k]!;
    bx1 = sBx[k]!;
    by1 = sBy[k]!;
    bz1 = sBz[k]!;
    wx1 = sWx[k]!;
    wy1 = sWy[k]!;
    wz1 = sWz[k]!;
    ia1 = sIdA[k]!;
    ib1 = sIdB[k]!;
    l1 = lambdas[1]!;
  }

  if (count >= 3) {
    const k = keepIdx[2]!;
    ax2 = sAx[k]!;
    ay2 = sAy[k]!;
    az2 = sAz[k]!;
    bx2 = sBx[k]!;
    by2 = sBy[k]!;
    bz2 = sBz[k]!;
    wx2 = sWx[k]!;
    wy2 = sWy[k]!;
    wz2 = sWz[k]!;
    ia2 = sIdA[k]!;
    ib2 = sIdB[k]!;
    l2 = lambdas[2]!;
  }

  if (count >= 4) {
    const k = keepIdx[3]!;
    ax3 = sAx[k]!;
    ay3 = sAy[k]!;
    az3 = sAz[k]!;
    bx3 = sBx[k]!;
    by3 = sBy[k]!;
    bz3 = sBz[k]!;
    wx3 = sWx[k]!;
    wy3 = sWy[k]!;
    wz3 = sWz[k]!;
    ia3 = sIdA[k]!;
    ib3 = sIdB[k]!;
    l3 = lambdas[3]!;
  }

  let vx = 0;
  let vy = 0;
  let vz = 0;

  if (count >= 1) {
    sAx[0] = ax0;
    sAy[0] = ay0;
    sAz[0] = az0;
    sBx[0] = bx0;
    sBy[0] = by0;
    sBz[0] = bz0;
    sWx[0] = wx0;
    sWy[0] = wy0;
    sWz[0] = wz0;
    sIdA[0] = ia0;
    sIdB[0] = ib0;
    sLambda[0] = l0;
    vx += l0 * wx0;
    vy += l0 * wy0;
    vz += l0 * wz0;
  }

  if (count >= 2) {
    sAx[1] = ax1;
    sAy[1] = ay1;
    sAz[1] = az1;
    sBx[1] = bx1;
    sBy[1] = by1;
    sBz[1] = bz1;
    sWx[1] = wx1;
    sWy[1] = wy1;
    sWz[1] = wz1;
    sIdA[1] = ia1;
    sIdB[1] = ib1;
    sLambda[1] = l1;
    vx += l1 * wx1;
    vy += l1 * wy1;
    vz += l1 * wz1;
  }

  if (count >= 3) {
    sAx[2] = ax2;
    sAy[2] = ay2;
    sAz[2] = az2;
    sBx[2] = bx2;
    sBy[2] = by2;
    sBz[2] = bz2;
    sWx[2] = wx2;
    sWy[2] = wy2;
    sWz[2] = wz2;
    sIdA[2] = ia2;
    sIdB[2] = ib2;
    sLambda[2] = l2;
    vx += l2 * wx2;
    vy += l2 * wy2;
    vz += l2 * wz2;
  }

  if (count >= 4) {
    sAx[3] = ax3;
    sAy[3] = ay3;
    sAz[3] = az3;
    sBx[3] = bx3;
    sBy[3] = by3;
    sBz[3] = bz3;
    sWx[3] = wx3;
    sWy[3] = wy3;
    sWz[3] = wz3;
    sIdA[3] = ia3;
    sIdB[3] = ib3;
    sLambda[3] = l3;
    vx += l3 * wx3;
    vy += l3 * wy3;
    vz += l3 * wz3;
  }

  scratch.i[5] = count;
  scratch.f[55] = vx;
  scratch.f[56] = vy;
  scratch.f[57] = vz;
};

/** Exact closest point to origin on segment [ia, ib]; writes count to scratch.i[13] and returns distSq. */
const evalSegmentClosest = (
  scratch: ConvexDistanceScratch,
  ia: number,
  ib: number,
  outIdx: Int32Array,
  outLambda: Float64Array,
): number => {
  const sWx = scratch.sWx;
  const sWy = scratch.sWy;
  const sWz = scratch.sWz;
  const ax = sWx[ia]!;
  const ay = sWy[ia]!;
  const az = sWz[ia]!;
  const bx = sWx[ib]!;
  const by = sWy[ib]!;
  const bz = sWz[ib]!;
  const ux = bx - ax;
  const uy = by - ay;
  const uz = bz - az;
  const uu = ux * ux + uy * uy + uz * uz;

  if (!(uu > DEGEN_EPS)) {
    const da = ax * ax + ay * ay + az * az;
    const db = bx * bx + by * by + bz * bz;
    outIdx[0] = da <= db ? ia : ib;
    outLambda[0] = 1;
    scratch.i[13] = 1;

    return da <= db ? da : db;
  }

  const t = -(ax * ux + ay * uy + az * uz) / uu;

  if (t <= 0) {
    outIdx[0] = ia;
    outLambda[0] = 1;
    scratch.i[13] = 1;

    return ax * ax + ay * ay + az * az;
  }

  if (t >= 1) {
    outIdx[0] = ib;
    outLambda[0] = 1;
    scratch.i[13] = 1;

    return bx * bx + by * by + bz * bz;
  }

  const vx = ax + t * ux;
  const vy = ay + t * uy;
  const vz = az + t * uz;
  outIdx[0] = ia;
  outIdx[1] = ib;
  outLambda[0] = 1 - t;
  outLambda[1] = t;
  scratch.i[13] = 2;

  return vx * vx + vy * vy + vz * vz;
};

const copyCandidate = (count: number, srcIdx: Int32Array, srcLambda: Float64Array, dstIdx: Int32Array, dstLambda: Float64Array): void => {
  for (let k = 0; k < count; k++) {
    dstIdx[k] = srcIdx[k]!;
    dstLambda[k] = srcLambda[k]!;
  }
};

/**
 * Conventional exact Voronoi-region triangle closest point to origin (Ericson 2005).
 * Writes surviving vertex indices and barycentric weights into `outIdx`/`outLambda`,
 * stores count in `scratch.i[13]`, and returns `distSq`.
 */
const evalTriangleVoronoi = (
  scratch: ConvexDistanceScratch,
  ia: number,
  ib: number,
  ic: number,
  outIdx: Int32Array,
  outLambda: Float64Array,
): number => {
  const sWx = scratch.sWx;
  const sWy = scratch.sWy;
  const sWz = scratch.sWz;
  const ax = sWx[ia]!;
  const ay = sWy[ia]!;
  const az = sWz[ia]!;
  const bx = sWx[ib]!;
  const by = sWy[ib]!;
  const bz = sWz[ib]!;
  const cx = sWx[ic]!;
  const cy = sWy[ic]!;
  const cz = sWz[ic]!;

  const abx = bx - ax;
  const aby = by - ay;
  const abz = bz - az;
  const acx = cx - ax;
  const acy = cy - ay;
  const acz = cz - az;

  // Vertex region A: P = origin => AP = -A
  const d1 = -(abx * ax + aby * ay + abz * az);
  const d2 = -(acx * ax + acy * ay + acz * az);

  if (d1 <= 0 && d2 <= 0) {
    outIdx[0] = ia;
    outLambda[0] = 1;
    scratch.i[13] = 1;

    return ax * ax + ay * ay + az * az;
  }

  // Vertex region B
  const d3 = -(abx * bx + aby * by + abz * bz);
  const d4 = -(acx * bx + acy * by + acz * bz);

  if (d3 >= 0 && d4 <= d3) {
    outIdx[0] = ib;
    outLambda[0] = 1;
    scratch.i[13] = 1;

    return bx * bx + by * by + bz * bz;
  }

  // Edge region AB
  const vc = d1 * d4 - d3 * d2;

  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const denom = d1 - d3;

    if (denom > DEGEN_EPS) {
      const v = d1 / denom;
      const px = ax + v * abx;
      const py = ay + v * aby;
      const pz = az + v * abz;
      outIdx[0] = ia;
      outIdx[1] = ib;
      outLambda[0] = 1 - v;
      outLambda[1] = v;
      scratch.i[13] = 2;

      return px * px + py * py + pz * pz;
    }
  }

  // Vertex region C
  const d5 = -(abx * cx + aby * cy + abz * cz);
  const d6 = -(acx * cx + acy * cy + acz * cz);

  if (d6 >= 0 && d5 <= d6) {
    outIdx[0] = ic;
    outLambda[0] = 1;
    scratch.i[13] = 1;

    return cx * cx + cy * cy + cz * cz;
  }

  // Edge region AC
  const vb = d5 * d2 - d1 * d6;

  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const denom = d2 - d6;

    if (denom > DEGEN_EPS) {
      const w = d2 / denom;
      const px = ax + w * acx;
      const py = ay + w * acy;
      const pz = az + w * acz;
      outIdx[0] = ia;
      outIdx[1] = ic;
      outLambda[0] = 1 - w;
      outLambda[1] = w;
      scratch.i[13] = 2;

      return px * px + py * py + pz * pz;
    }
  }

  // Edge region BC
  const va = d3 * d6 - d5 * d4;

  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const denom = d4 - d3 + (d5 - d6);

    if (denom > DEGEN_EPS) {
      const w = (d4 - d3) / denom;
      const px = bx + w * (cx - bx);
      const py = by + w * (cy - by);
      const pz = bz + w * (cz - bz);
      outIdx[0] = ib;
      outIdx[1] = ic;
      outLambda[0] = 1 - w;
      outLambda[1] = w;
      scratch.i[13] = 2;

      return px * px + py * py + pz * pz;
    }
  }

  // Face interior (guard against collinear degeneracy)
  const sum = va + vb + vc;

  if (!(sum > DEGEN_EPS)) {
    return evalBestTriangleEdge(scratch, ia, ib, ic, outIdx, outLambda);
  }

  const inv = 1 / sum;
  const v = vb * inv;
  const w = vc * inv;
  const u = 1 - v - w;
  const px = u * ax + v * bx + w * cx;
  const py = u * ay + v * by + w * cy;
  const pz = u * az + v * bz + w * cz;
  outIdx[0] = ia;
  outIdx[1] = ib;
  outIdx[2] = ic;
  outLambda[0] = u;
  outLambda[1] = v;
  outLambda[2] = w;
  scratch.i[13] = 3;

  return px * px + py * py + pz * pz;
};

const evalBestTriangleEdge = (
  scratch: ConvexDistanceScratch,
  ia: number,
  ib: number,
  ic: number,
  outIdx: Int32Array,
  outLambda: Float64Array,
): number => {
  let bestDistSq = evalSegmentClosest(scratch, ia, ib, outIdx, outLambda);
  let bestCount = scratch.i[13]!;

  const tmpIdx = scratch.tmpIdx;
  const tmpLambda = scratch.tmpLambda;

  const d1 = evalSegmentClosest(scratch, ib, ic, tmpIdx, tmpLambda);

  if (d1 < bestDistSq) {
    bestDistSq = d1;
    bestCount = scratch.i[13]!;
    copyCandidate(bestCount, tmpIdx, tmpLambda, outIdx, outLambda);
  }

  const d2 = evalSegmentClosest(scratch, ic, ia, tmpIdx, tmpLambda);

  if (d2 < bestDistSq) {
    bestDistSq = d2;
    bestCount = scratch.i[13]!;
    copyCandidate(bestCount, tmpIdx, tmpLambda, outIdx, outLambda);
  }

  scratch.i[13] = bestCount;

  return bestDistSq;
};

/**
 * Signed-volume S2D triangle sub-algorithm (Montanari et al. 2017).
 * Projects the origin onto the triangle plane, computes 2D signed areas along the dominant normal axis,
 * and falls back cleanly to exact Voronoi evaluation on collinear/near-degenerate triangles.
 */
const evalTriangleSignedVolume = (
  scratch: ConvexDistanceScratch,
  ia: number,
  ib: number,
  ic: number,
  outIdx: Int32Array,
  outLambda: Float64Array,
): number => {
  const sWx = scratch.sWx;
  const sWy = scratch.sWy;
  const sWz = scratch.sWz;
  const ax = sWx[ia]!;
  const ay = sWy[ia]!;
  const az = sWz[ia]!;
  const bx = sWx[ib]!;
  const by = sWy[ib]!;
  const bz = sWz[ib]!;
  const cx = sWx[ic]!;
  const cy = sWy[ic]!;
  const cz = sWz[ic]!;

  const abx = bx - ax;
  const aby = by - ay;
  const abz = bz - az;
  const acx = cx - ax;
  const acy = cy - ay;
  const acz = cz - az;
  const nx = aby * acz - abz * acy;
  const ny = abz * acx - abx * acz;
  const nz = abx * acy - aby * acx;
  const nLenSq = nx * nx + ny * ny + nz * nz;
  const edgeScaleSq = (abx * abx + aby * aby + abz * abz) * (acx * acx + acy * acy + acz * acz);

  if (!(nLenSq > 1e-24 * edgeScaleSq + DEGEN_EPS)) {
    scratch.i[6] = 1;

    return evalTriangleVoronoi(scratch, ia, ib, ic, outIdx, outLambda);
  }

  const planeScale = (ax * nx + ay * ny + az * nz) / nLenSq;
  const px = planeScale * nx;
  const py = planeScale * ny;
  const pz = planeScale * nz;

  const absNx = Math.abs(nx);
  const absNy = Math.abs(ny);
  const absNz = Math.abs(nz);

  let c0: number;
  let c1: number;
  let c2: number;
  let area: number;

  if (absNx >= absNy && absNx >= absNz) {
    c0 = (by - py) * (cz - pz) - (bz - pz) * (cy - py);
    c1 = (cy - py) * (az - pz) - (cz - pz) * (ay - py);
    c2 = (ay - py) * (bz - pz) - (az - pz) * (by - py);
    area = nx;
  } else if (absNy >= absNz) {
    c0 = (bz - pz) * (cx - px) - (bx - px) * (cz - pz);
    c1 = (cz - pz) * (ax - px) - (cx - px) * (az - pz);
    c2 = (az - pz) * (bx - px) - (ax - px) * (bz - pz);
    area = ny;
  } else {
    c0 = (bx - px) * (cy - py) - (by - py) * (cx - px);
    c1 = (cx - px) * (ay - py) - (cy - py) * (ax - px);
    c2 = (ax - px) * (by - py) - (ay - py) * (bx - px);
    area = nz;
  }

  const sign = area > 0 ? 1 : -1;
  const s0 = c0 * sign;
  const s1 = c1 * sign;
  const s2 = c2 * sign;

  if (s0 >= 0 && s1 >= 0 && s2 >= 0) {
    const sum = s0 + s1 + s2;

    if (sum > DEGEN_EPS) {
      const inv = 1 / sum;
      const l0 = s0 * inv;
      const l1 = s1 * inv;
      const l2 = s2 * inv;
      const vx = l0 * ax + l1 * bx + l2 * cx;
      const vy = l0 * ay + l1 * by + l2 * cy;
      const vz = l0 * az + l1 * bz + l2 * cz;
      outIdx[0] = ia;
      outIdx[1] = ib;
      outIdx[2] = ic;
      outLambda[0] = l0;
      outLambda[1] = l1;
      outLambda[2] = l2;
      scratch.i[13] = 3;

      return vx * vx + vy * vy + vz * vz;
    }
  }

  let bestDistSq = Infinity;
  let bestCount = 0;
  const tmpIdx = scratch.tmpIdx;
  const tmpLambda = scratch.tmpLambda;

  if (s0 < 0) {
    bestDistSq = evalSegmentClosest(scratch, ib, ic, tmpIdx, tmpLambda);
    bestCount = scratch.i[13]!;
    copyCandidate(bestCount, tmpIdx, tmpLambda, outIdx, outLambda);
  }

  if (s1 < 0) {
    const d1 = evalSegmentClosest(scratch, ic, ia, tmpIdx, tmpLambda);

    if (d1 < bestDistSq) {
      bestDistSq = d1;
      bestCount = scratch.i[13]!;
      copyCandidate(bestCount, tmpIdx, tmpLambda, outIdx, outLambda);
    }
  }

  if (s2 < 0) {
    const d2 = evalSegmentClosest(scratch, ia, ib, tmpIdx, tmpLambda);

    if (d2 < bestDistSq) {
      bestDistSq = d2;
      bestCount = scratch.i[13]!;
      copyCandidate(bestCount, tmpIdx, tmpLambda, outIdx, outLambda);
    }
  }

  if (bestCount === 0) {
    scratch.i[6] = 1;

    return evalTriangleVoronoi(scratch, ia, ib, ic, outIdx, outLambda);
  }

  scratch.i[13] = bestCount;

  return bestDistSq;
};

const TET_FACES = [
  [1, 2, 3, 0],
  [0, 2, 3, 1],
  [0, 1, 3, 2],
  [0, 1, 2, 3],
] as const;

const testTetrahedronFaces = (scratch: ConvexDistanceScratch, mask: number, useSignedVolume: boolean): void => {
  const bestIdx = scratch.bestIdx;
  const bestLambda = scratch.bestLambda;
  let bestDistSq = Infinity;
  let bestCount = 1;
  let bi0 = 0;
  let bi1 = 0;
  let bi2 = 0;
  let bl0 = 1;
  let bl1 = 0;
  let bl2 = 0;

  for (let f = 0; f < 4; f++) {
    if (!(mask & (1 << f))) {
      continue;
    }

    const face = TET_FACES[f]!;
    const distSq = useSignedVolume
      ? evalTriangleSignedVolume(scratch, face[0], face[1], face[2], bestIdx, bestLambda)
      : evalTriangleVoronoi(scratch, face[0], face[1], face[2], bestIdx, bestLambda);

    if (distSq < bestDistSq) {
      bestDistSq = distSq;
      bestCount = scratch.i[13]!;
      bi0 = bestIdx[0]!;
      bi1 = bestIdx[1]!;
      bi2 = bestIdx[2]!;
      bl0 = bestLambda[0]!;
      bl1 = bestLambda[1]!;
      bl2 = bestLambda[2]!;
    }
  }

  bestIdx[0] = bi0;
  bestIdx[1] = bi1;
  bestIdx[2] = bi2;
  bestLambda[0] = bl0;
  bestLambda[1] = bl1;
  bestLambda[2] = bl2;
  compactSimplex(scratch, bestCount, bestIdx, bestLambda);
};

/**
 * Conventional Voronoi-region simplex reduction for 1..4 vertices.
 * Returns `true` iff the origin is strictly inside (or on the boundary of) a 4-simplex.
 */
export const reduceSimplexVoronoi = (scratch: ConvexDistanceScratch): boolean => {
  const size = scratch.i[5]!;
  const bestIdx = scratch.bestIdx;
  const bestLambda = scratch.bestLambda;

  if (size === 1) {
    scratch.sLambda[0] = 1;
    scratch.f[55] = scratch.sWx[0]!;
    scratch.f[56] = scratch.sWy[0]!;
    scratch.f[57] = scratch.sWz[0]!;

    return false;
  }

  if (size === 2) {
    evalSegmentClosest(scratch, 0, 1, bestIdx, bestLambda);
    compactSimplex(scratch, scratch.i[13]!, bestIdx, bestLambda);

    return false;
  }

  if (size === 3) {
    evalTriangleVoronoi(scratch, 0, 1, 2, bestIdx, bestLambda);
    compactSimplex(scratch, scratch.i[13]!, bestIdx, bestLambda);

    return false;
  }

  // 4-simplex: test outward normal of each face relative to opposite vertex.
  const sWx = scratch.sWx;
  const sWy = scratch.sWy;
  const sWz = scratch.sWz;
  let outsideMask = 0;
  let coplanar = false;

  for (let f = 0; f < 4; f++) {
    const face = TET_FACES[f]!;
    const a = face[0];
    const b = face[1];
    const c = face[2];
    const d = face[3];
    const ax = sWx[a]!;
    const ay = sWy[a]!;
    const az = sWz[a]!;
    const abx = sWx[b]! - ax;
    const aby = sWy[b]! - ay;
    const abz = sWz[b]! - az;
    const acx = sWx[c]! - ax;
    const acy = sWy[c]! - ay;
    const acz = sWz[c]! - az;
    let nx = aby * acz - abz * acy;
    let ny = abz * acx - abx * acz;
    let nz = abx * acy - aby * acx;
    const opp = nx * (sWx[d]! - ax) + ny * (sWy[d]! - ay) + nz * (sWz[d]! - az);

    if (Math.abs(opp) <= DEGEN_EPS) {
      coplanar = true;
      break;
    }

    if (opp > 0) {
      nx = -nx;
      ny = -ny;
      nz = -nz;
    }

    // Origin is outside face iff n . (0 - a) > 0 <=> -(n . a) > 0
    if (-(nx * ax + ny * ay + nz * az) > 0) {
      outsideMask |= 1 << f;
    }
  }

  if (!coplanar && outsideMask === 0) {
    return assignInteriorTetrahedron(scratch);
  }

  testTetrahedronFaces(scratch, coplanar ? 0b1111 : outsideMask, false);

  return false;
};

/** Compute exact barycentric weights for origin inside a 4-simplex via Cramer's rule. */
const assignInteriorTetrahedron = (scratch: ConvexDistanceScratch): boolean => {
  const sWx = scratch.sWx;
  const sWy = scratch.sWy;
  const sWz = scratch.sWz;
  const x0 = sWx[0]!;
  const y0 = sWy[0]!;
  const z0 = sWz[0]!;
  const x1 = sWx[1]!;
  const y1 = sWy[1]!;
  const z1 = sWz[1]!;
  const x2 = sWx[2]!;
  const y2 = sWy[2]!;
  const z2 = sWz[2]!;
  const x3 = sWx[3]!;
  const y3 = sWy[3]!;
  const z3 = sWz[3]!;

  const c0 = x1 * (y2 * z3 - z2 * y3) - y1 * (x2 * z3 - z2 * x3) + z1 * (x2 * y3 - y2 * x3);
  const c1 = -(x0 * (y2 * z3 - z2 * y3) - y0 * (x2 * z3 - z2 * x3) + z0 * (x2 * y3 - y2 * x3));
  const c2 = x0 * (y1 * z3 - z1 * y3) - y0 * (x1 * z3 - z1 * x3) + z0 * (x1 * y3 - y1 * x3);
  const c3 = -(x0 * (y1 * z2 - z1 * y2) - y0 * (x1 * z2 - z1 * x2) + z0 * (x1 * y2 - y1 * x2));
  const det = c0 + c1 + c2 + c3;

  if (Math.abs(det) > DEGEN_EPS) {
    const inv = 1 / det;
    scratch.sLambda[0] = Math.max(0, c0 * inv);
    scratch.sLambda[1] = Math.max(0, c1 * inv);
    scratch.sLambda[2] = Math.max(0, c2 * inv);
    scratch.sLambda[3] = Math.max(0, c3 * inv);
  } else {
    scratch.sLambda[0] = 0.25;
    scratch.sLambda[1] = 0.25;
    scratch.sLambda[2] = 0.25;
    scratch.sLambda[3] = 0.25;
  }

  scratch.f[55] = 0;
  scratch.f[56] = 0;
  scratch.f[57] = 0;

  return true;
};

/**
 * Signed-volume simplex reduction (Montanari et al. 2017) for 1..4 vertices.
 * Automatically falls back to exact Voronoi evaluation when a triangle or tetrahedron
 * is near-degenerate (setting `scratch.i[6] = 1`).
 * Returns `true` iff the origin is strictly inside (or on the boundary of) a 4-simplex.
 */
export const reduceSimplexSignedVolume = (scratch: ConvexDistanceScratch): boolean => {
  const size = scratch.i[5]!;
  const bestIdx = scratch.bestIdx;
  const bestLambda = scratch.bestLambda;

  if (size === 1) {
    scratch.sLambda[0] = 1;
    scratch.f[55] = scratch.sWx[0]!;
    scratch.f[56] = scratch.sWy[0]!;
    scratch.f[57] = scratch.sWz[0]!;

    return false;
  }

  if (size === 2) {
    evalSegmentClosest(scratch, 0, 1, bestIdx, bestLambda);
    compactSimplex(scratch, scratch.i[13]!, bestIdx, bestLambda);

    return false;
  }

  if (size === 3) {
    evalTriangleSignedVolume(scratch, 0, 1, 2, bestIdx, bestLambda);
    compactSimplex(scratch, scratch.i[13]!, bestIdx, bestLambda);

    return false;
  }

  // S3D: compute 4 signed sub-tetrahedron volumes (cofactors of the 4x4 barycentric system).
  const sWx = scratch.sWx;
  const sWy = scratch.sWy;
  const sWz = scratch.sWz;
  const x0 = sWx[0]!;
  const y0 = sWy[0]!;
  const z0 = sWz[0]!;
  const x1 = sWx[1]!;
  const y1 = sWy[1]!;
  const z1 = sWz[1]!;
  const x2 = sWx[2]!;
  const y2 = sWy[2]!;
  const z2 = sWz[2]!;
  const x3 = sWx[3]!;
  const y3 = sWy[3]!;
  const z3 = sWz[3]!;

  const c0 = x1 * (y2 * z3 - z2 * y3) - y1 * (x2 * z3 - z2 * x3) + z1 * (x2 * y3 - y2 * x3);
  const c1 = -(x0 * (y2 * z3 - z2 * y3) - y0 * (x2 * z3 - z2 * x3) + z0 * (x2 * y3 - y2 * x3));
  const c2 = x0 * (y1 * z3 - z1 * y3) - y0 * (x1 * z3 - z1 * x3) + z0 * (x1 * y3 - y1 * x3);
  const c3 = -(x0 * (y1 * z2 - z1 * y2) - y0 * (x1 * z2 - z1 * x2) + z0 * (x1 * y2 - y1 * x2));
  const det = c0 + c1 + c2 + c3;

  const maxNormSq = Math.max(
    x0 * x0 + y0 * y0 + z0 * z0,
    x1 * x1 + y1 * y1 + z1 * z1,
    x2 * x2 + y2 * y2 + z2 * z2,
    x3 * x3 + y3 * y3 + z3 * z3,
  );
  const scaleCube = maxNormSq * Math.sqrt(maxNormSq);

  if (!(Math.abs(det) > 1e-13 * scaleCube + DEGEN_EPS)) {
    // Near-coplanar or degenerate tetrahedron: fall back to exact face-by-face Voronoi evaluation.
    scratch.i[6] = 1;
    testTetrahedronFaces(scratch, 0b1111, false);

    return false;
  }

  const sign = det > 0 ? 1 : -1;
  const s0 = c0 * sign;
  const s1 = c1 * sign;
  const s2 = c2 * sign;
  const s3 = c3 * sign;

  if (s0 >= 0 && s1 >= 0 && s2 >= 0 && s3 >= 0) {
    const inv = 1 / (s0 + s1 + s2 + s3);
    scratch.sLambda[0] = s0 * inv;
    scratch.sLambda[1] = s1 * inv;
    scratch.sLambda[2] = s2 * inv;
    scratch.sLambda[3] = s3 * inv;
    scratch.f[55] = 0;
    scratch.f[56] = 0;
    scratch.f[57] = 0;

    return true;
  }

  // Test only the faces opposite negative cofactors.
  let mask = 0;

  if (s0 < 0) {
    mask |= 1;
  }

  if (s1 < 0) {
    mask |= 2;
  }

  if (s2 < 0) {
    mask |= 4;
  }

  if (s3 < 0) {
    mask |= 8;
  }

  testTetrahedronFaces(scratch, mask, true);

  return false;
};
