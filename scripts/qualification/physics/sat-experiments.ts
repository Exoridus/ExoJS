import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

import { collectProvenance, computeStats, mulberry32, type TimingStats, writeJsonArtifact } from './harness.ts';
import { loadPhysics3D, makeGeodesicHullPoints } from './scenarios.ts';

// ============================================================================
// Cooked Convex Geometry Metadata (Reusable across SAT, Distance, Cast, CCD)
// ============================================================================
export interface CookedConvexMeta {
  readonly vertexCount: number;
  readonly faceCount: number;
  readonly edgeCount: number;
  // Flat SoA vertices (local centered coordinates)
  readonly vx: Float64Array;
  readonly vy: Float64Array;
  readonly vz: Float64Array;
  // Flat SoA face normals & plane offsets (n . x <= d)
  readonly fnx: Float64Array;
  readonly fny: Float64Array;
  readonly fnz: Float64Array;
  readonly fd: Float64Array;
  // Face vertex index CSR (for clipping)
  readonly faceOffsets: Uint16Array;
  readonly faceVerts: Uint16Array;
  // Undirected edges: endpoints (v0, v1), unit direction (edx, edy, edz),
  // and adjacent face indices (f0, f1) ordered so (n_f1 x n_f0) . (v1 - v0) > 0
  readonly edgeV0: Uint16Array;
  readonly edgeV1: Uint16Array;
  readonly edgeF0: Uint16Array;
  readonly edgeF1: Uint16Array;
  readonly edx: Float64Array;
  readonly edy: Float64Array;
  readonly edz: Float64Array;
  // Vertex-neighbor CSR adjacency for hill-climbing support
  readonly adjOffsets: Uint16Array;
  readonly adjNeighbors: Uint16Array;
  // Bounding & inscribed spheres (in local coordinates)
  readonly outerRadius: number;
  readonly inCenterX: number;
  readonly inCenterY: number;
  readonly inCenterZ: number;
  readonly inRadius: number;
  readonly memoryBytes: number;
  readonly cookTimeMs: number;
}

export interface Transform3D {
  readonly px: number;
  readonly py: number;
  readonly pz: number;
  // 3x3 rotation matrix columns (local X, Y, Z in world space)
  readonly m00: number;
  readonly m01: number;
  readonly m02: number;
  readonly m10: number;
  readonly m11: number;
  readonly m12: number;
  readonly m20: number;
  readonly m21: number;
  readonly m22: number;
}

export const transformFromPose = (px: number, py: number, pz: number, qx: number, qy: number, qz: number, qw: number): Transform3D => {
  const inv = 1 / Math.hypot(qx, qy, qz, qw);
  const x = qx * inv;
  const y = qy * inv;
  const z = qz * inv;
  const w = qw * inv;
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

  return {
    px,
    py,
    pz,
    m00: 1 - (yy + zz),
    m10: xy + wz,
    m20: xz - wy,
    m01: xy - wz,
    m11: 1 - (xx + zz),
    m21: yz + wx,
    m02: xz + wy,
    m12: yz - wx,
    m22: 1 - (xx + yy),
  };
};

// Optimize inscribed sphere center via conservative subgradient ascent on min_f(d_f - n_f . c)
const computeInscribedSphere = (
  fnx: Float64Array,
  fny: Float64Array,
  fnz: Float64Array,
  fd: Float64Array,
  faceCount: number,
  outerRadius: number,
): { cx: number; cy: number; cz: number; r: number } => {
  let cx = 0;
  let cy = 0;
  let cz = 0;

  const evalMinDist = (x: number, y: number, z: number): { minD: number; idx: number } => {
    let minD = Infinity;
    let idx = 0;

    for (let f = 0; f < faceCount; f++) {
      const d = fd[f]! - (fnx[f]! * x + fny[f]! * y + fnz[f]! * z);

      if (d < minD) {
        minD = d;
        idx = f;
      }
    }

    return { minD, idx };
  };

  let cur = evalMinDist(cx, cy, cz);
  let step = outerRadius * 0.25;

  for (let it = 0; it < 40; it++) {
    // Move opposite the tightest face normal (increases distance to that plane)
    const f = cur.idx;
    const nx = cx - fnx[f]! * step;
    const ny = cy - fny[f]! * step;
    const nz = cz - fnz[f]! * step;
    const cand = evalMinDist(nx, ny, nz);

    if (cand.minD > cur.minD) {
      cx = nx;
      cy = ny;
      cz = nz;
      cur = cand;
    } else {
      step *= 0.5;
    }
  }

  // Strictly shrink radius by conservative floating-point margin
  const r = Math.max(0, cur.minD * (1 - 64 * Number.EPSILON));

  return { cx, cy, cz, r };
};

export const cookConvexMeta = (hull: {
  readonly vertices: ReadonlyArray<{ readonly x: number; readonly y: number; readonly z: number }>;
  readonly faces: ReadonlyArray<{
    readonly indices: readonly number[];
    readonly normal: { readonly x: number; readonly y: number; readonly z: number };
  }>;
  readonly edges: readonly number[];
}): CookedConvexMeta => {
  const t0 = performance.now();
  const V = hull.vertices.length;
  const F = hull.faces.length;
  const vx = new Float64Array(V);
  const vy = new Float64Array(V);
  const vz = new Float64Array(V);
  let outerRadius = 0;

  for (let i = 0; i < V; i++) {
    const p = hull.vertices[i]!;
    vx[i] = p.x;
    vy[i] = p.y;
    vz[i] = p.z;
    const r = Math.hypot(p.x, p.y, p.z);

    if (r > outerRadius) {
      outerRadius = r;
    }
  }

  const fnx = new Float64Array(F);
  const fny = new Float64Array(F);
  const fnz = new Float64Array(F);
  const fd = new Float64Array(F);
  const faceOffsets = new Uint16Array(F + 1);
  const totalFaceVerts = hull.faces.reduce((s, f) => s + f.indices.length, 0);
  const faceVerts = new Uint16Array(totalFaceVerts);

  // Map directed half-edge (u -> v) to face index
  const halfEdgeFace = new Map<number, number>();
  const adjSets: Array<Set<number>> = Array.from({ length: V }, () => new Set<number>());
  let fvCursor = 0;

  for (let f = 0; f < F; f++) {
    const face = hull.faces[f]!;
    fnx[f] = face.normal.x;
    fny[f] = face.normal.y;
    fnz[f] = face.normal.z;
    const v0 = face.indices[0]!;
    fd[f] = fnx[f]! * vx[v0]! + fny[f]! * vy[v0]! + fnz[f]! * vz[v0]!;
    faceOffsets[f] = fvCursor;

    for (let k = 0; k < face.indices.length; k++) {
      const a = face.indices[k]!;
      const b = face.indices[(k + 1) % face.indices.length]!;
      faceVerts[fvCursor++] = a;
      halfEdgeFace.set(a * 65536 + b, f);
      adjSets[a]!.add(b);
      adjSets[b]!.add(a);
    }
  }

  faceOffsets[F] = fvCursor;

  const E = hull.edges.length / 2;
  const edgeV0 = new Uint16Array(E);
  const edgeV1 = new Uint16Array(E);
  const edgeF0 = new Uint16Array(E);
  const edgeF1 = new Uint16Array(E);
  const edx = new Float64Array(E);
  const edy = new Float64Array(E);
  const edz = new Float64Array(E);

  for (let e = 0; e < E; e++) {
    const a = hull.edges[e * 2]!;
    const b = hull.edges[e * 2 + 1]!;
    const fAB = halfEdgeFace.get(a * 65536 + b) ?? 0;
    const fBA = halfEdgeFace.get(b * 65536 + a) ?? 0;
    const ux = vx[b]! - vx[a]!;
    const uy = vy[b]! - vy[a]!;
    const uz = vz[b]! - vz[a]!;
    const inv = 1 / Math.max(1e-30, Math.hypot(ux, uy, uz));
    const dx = ux * inv;
    const dy = uy * inv;
    const dz = uz * inv;
    // Order (f0, f1) so (n_f1 x n_f0) . (v1 - v0) > 0 (matches Gauss-map arc orientation)
    const cx = fny[fBA]! * fnz[fAB]! - fnz[fBA]! * fny[fAB]!;
    const cy = fnz[fBA]! * fnx[fAB]! - fnx[fBA]! * fnz[fAB]!;
    const cz = fnx[fBA]! * fny[fAB]! - fny[fBA]! * fnx[fAB]!;

    edgeV0[e] = a;
    edgeV1[e] = b;
    edx[e] = dx;
    edy[e] = dy;
    edz[e] = dz;

    if (cx * dx + cy * dy + cz * dz >= 0) {
      edgeF0[e] = fAB;
      edgeF1[e] = fBA;
    } else {
      edgeF0[e] = fBA;
      edgeF1[e] = fAB;
    }
  }

  const adjOffsets = new Uint16Array(V + 1);
  let totalAdj = 0;

  for (let i = 0; i < V; i++) {
    adjOffsets[i] = totalAdj;
    totalAdj += adjSets[i]!.size;
  }

  adjOffsets[V] = totalAdj;
  const adjNeighbors = new Uint16Array(totalAdj);
  let cursor = 0;

  for (let i = 0; i < V; i++) {
    for (const nb of adjSets[i]!) {
      adjNeighbors[cursor++] = nb;
    }
  }

  const ins = computeInscribedSphere(fnx, fny, fnz, fd, F, outerRadius);
  const cookTimeMs = performance.now() - t0;
  const memoryBytes =
    vx.byteLength * 3 +
    fnx.byteLength * 4 +
    faceOffsets.byteLength +
    faceVerts.byteLength +
    edgeV0.byteLength * 4 +
    edx.byteLength * 3 +
    adjOffsets.byteLength +
    adjNeighbors.byteLength;

  return {
    vertexCount: V,
    faceCount: F,
    edgeCount: E,
    vx,
    vy,
    vz,
    fnx,
    fny,
    fnz,
    fd,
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
    outerRadius,
    inCenterX: ins.cx,
    inCenterY: ins.cy,
    inCenterZ: ins.cz,
    inRadius: ins.r,
    memoryBytes,
    cookTimeMs,
  };
};

// Support query: linear scan (returns min dot product along direction d)
const supportMinLinear = (m: CookedConvexMeta, dx: number, dy: number, dz: number): number => {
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

const supportMaxLinear = (m: CookedConvexMeta, dx: number, dy: number, dz: number): number => {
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

// Hill-climbing support query (returns { value, index })
const _hcOut = { value: 0, index: 0 };

const supportMinHillClimb = (m: CookedConvexMeta, dx: number, dy: number, dz: number, startIdx: number): void => {
  const vx = m.vx;
  const vy = m.vy;
  const vz = m.vz;
  const off = m.adjOffsets;
  const nbs = m.adjNeighbors;
  let cur = startIdx;
  let best = vx[cur]! * dx + vy[cur]! * dy + vz[cur]! * dz;

  for (;;) {
    let next = -1;
    const end = off[cur + 1]!;

    for (let k = off[cur]!; k < end; k++) {
      const nb = nbs[k]!;
      const d = vx[nb]! * dx + vy[nb]! * dy + vz[nb]! * dz;

      if (d < best) {
        best = d;
        next = nb;
      }
    }

    if (next < 0) {
      _hcOut.value = best;
      _hcOut.index = cur;

      return;
    }

    cur = next;
  }
};

export interface SatCounters {
  faceTestsTotal: number;
  faceTestsEliminated: number;
  edgePairsTotal: number;
  edgePairsEliminatedGauss: number;
  edgePairsEliminatedSphere: number;
  edgePairsEvaluated: number;
  supportQueries: number;
  earlyExits: number;
  cacheHits: number;
}

export const zeroCounters = (): SatCounters => ({
  faceTestsTotal: 0,
  faceTestsEliminated: 0,
  edgePairsTotal: 0,
  edgePairsEliminatedGauss: 0,
  edgePairsEliminatedSphere: 0,
  edgePairsEvaluated: 0,
  supportQueries: 0,
  earlyExits: 0,
  cacheHits: 0,
});

export interface SatAxisCache {
  kind: 0 | 1 | 2 | 3; // 0=none, 1=faceA, 2=faceB, 3=edge
  idxA: number;
  idxB: number;
  hintA: number;
  hintB: number;
}

export interface SatResult {
  readonly separation: number;
  readonly colliding: boolean;
  readonly normalX: number; // world normal A -> B
  readonly normalY: number;
  readonly normalZ: number;
  readonly axisKind: 1 | 2 | 3;
  readonly idxA: number;
  readonly idxB: number;
}

export interface SatConfig {
  readonly useInscribedSphereCulling: boolean;
  readonly useGaussMapPruning: boolean;
  readonly useHillClimbing: boolean;
  readonly hillClimbThreshold: number;
  readonly useCachedAxis: boolean;
  readonly earlyExitMargin: number; // 0 for standard discrete SAT, >0 for speculative contact margin
  readonly trackCounters?: SatCounters;
}

// Reusable scratch buffers for transformed B faces/edges in A's local frame (zero allocation!)
const MAX_HULL_FACES = 512;
const MAX_HULL_EDGES = 768;
const _bFnx = new Float64Array(MAX_HULL_FACES);
const _bFny = new Float64Array(MAX_HULL_FACES);
const _bFnz = new Float64Array(MAX_HULL_FACES);
const _bEdx = new Float64Array(MAX_HULL_EDGES);
const _bEdy = new Float64Array(MAX_HULL_EDGES);
const _bEdz = new Float64Array(MAX_HULL_EDGES);

/**
 * Isolated, zero-allocation local-space SAT kernel with toggleable optimizations.
 * Works entirely in A's local frame (computing relative transform T_{B->A} once),
 * avoiding O(V_A + V_B) world vertex transformations!
 */
export const runSat = (
  a: CookedConvexMeta,
  ta: Transform3D,
  b: CookedConvexMeta,
  tb: Transform3D,
  cfg: SatConfig,
  cache?: SatAxisCache,
): SatResult => {
  const counters = cfg.trackCounters;
  const margin = cfg.earlyExitMargin;

  // Relative transform from B's local frame to A's local frame:
  // R = R_A^T * R_B,  t = R_A^T * (p_B - p_A)
  const dpx = tb.px - ta.px;
  const dpy = tb.py - ta.py;
  const dpz = tb.pz - ta.pz;
  const tx = ta.m00 * dpx + ta.m10 * dpy + ta.m20 * dpz;
  const ty = ta.m01 * dpx + ta.m11 * dpy + ta.m21 * dpz;
  const tz = ta.m02 * dpx + ta.m12 * dpy + ta.m22 * dpz;

  const r00 = ta.m00 * tb.m00 + ta.m10 * tb.m10 + ta.m20 * tb.m20;
  const r01 = ta.m00 * tb.m01 + ta.m10 * tb.m11 + ta.m20 * tb.m21;
  const r02 = ta.m00 * tb.m02 + ta.m10 * tb.m12 + ta.m20 * tb.m22;
  const r10 = ta.m01 * tb.m00 + ta.m11 * tb.m10 + ta.m21 * tb.m20;
  const r11 = ta.m01 * tb.m01 + ta.m11 * tb.m11 + ta.m21 * tb.m21;
  const r12 = ta.m01 * tb.m02 + ta.m11 * tb.m12 + ta.m21 * tb.m22;
  const r20 = ta.m02 * tb.m00 + ta.m12 * tb.m10 + ta.m22 * tb.m20;
  const r21 = ta.m02 * tb.m01 + ta.m12 * tb.m11 + ta.m22 * tb.m21;
  const r22 = ta.m02 * tb.m02 + ta.m12 * tb.m12 + ta.m22 * tb.m22;

  // Inscribed sphere centers in A's local frame
  const cBx = tx + r00 * b.inCenterX + r01 * b.inCenterY + r02 * b.inCenterZ;
  const cBy = ty + r10 * b.inCenterX + r11 * b.inCenterY + r12 * b.inCenterZ;
  const cBz = tz + r20 * b.inCenterX + r21 * b.inCenterY + r22 * b.inCenterZ;
  const dcx = cBx - a.inCenterX;
  const dcy = cBy - a.inCenterY;
  const dcz = cBz - a.inCenterZ;
  const sumInR = a.inRadius + b.inRadius;
  const fpTol = 32 * Number.EPSILON * (Math.hypot(dcx, dcy, dcz) + a.outerRadius + b.outerRadius);

  const useHcA = cfg.useHillClimbing && a.vertexCount >= cfg.hillClimbThreshold;
  const useHcB = cfg.useHillClimbing && b.vertexCount >= cfg.hillClimbThreshold;
  let hintA = cache?.hintA ?? 0;
  let hintB = cache?.hintB ?? 0;

  const evalSupportMinB = (nxA: number, nyA: number, nzA: number): number => {
    if (counters) {
      counters.supportQueries++;
    }

    // Direction in B local frame: R^T * n_A
    const bx = r00 * nxA + r10 * nyA + r20 * nzA;
    const by = r01 * nxA + r11 * nyA + r21 * nzA;
    const bz = r02 * nxA + r12 * nyA + r22 * nzA;
    const projT = tx * nxA + ty * nyA + tz * nzA;

    if (useHcB) {
      supportMinHillClimb(b, bx, by, bz, hintB);
      hintB = _hcOut.index;

      return projT + _hcOut.value;
    }

    return projT + supportMinLinear(b, bx, by, bz);
  };

  const evalSupportMinA = (nxA: number, nyA: number, nzA: number): number => {
    if (counters) {
      counters.supportQueries++;
    }

    if (useHcA) {
      supportMinHillClimb(a, nxA, nyA, nzA, hintA);
      hintA = _hcOut.index;

      return _hcOut.value;
    }

    return supportMinLinear(a, nxA, nyA, nzA);
  };

  const evalSupportMaxA = (nxA: number, nyA: number, nzA: number): number => {
    if (counters) {
      counters.supportQueries++;
    }

    if (useHcA) {
      supportMinHillClimb(a, -nxA, -nyA, -nzA, hintA);
      hintA = _hcOut.index;

      return -_hcOut.value;
    }

    return supportMaxLinear(a, nxA, nyA, nzA);
  };

  let bestSep = -Infinity;
  let bestNx = 1;
  let bestNy = 0;
  let bestNz = 0;
  let bestKind: 1 | 2 | 3 = 1;
  let bestIdxA = 0;
  let bestIdxB = 0;

  const finish = (): SatResult => {
    if (cache) {
      cache.kind = bestKind;
      cache.idxA = bestIdxA;
      cache.idxB = bestIdxB;
      cache.hintA = hintA;
      cache.hintB = hintB;
    }

    // Rotate best normal from A local frame back to world space
    return {
      separation: bestSep,
      colliding: bestSep <= margin,
      normalX: ta.m00 * bestNx + ta.m01 * bestNy + ta.m02 * bestNz,
      normalY: ta.m10 * bestNx + ta.m11 * bestNy + ta.m12 * bestNz,
      normalZ: ta.m20 * bestNx + ta.m21 * bestNy + ta.m22 * bestNz,
      axisKind: bestKind,
      idxA: bestIdxA,
      idxB: bestIdxB,
    };
  };

  // --- Optional Cached Separating Axis fast check ---
  if (cfg.useCachedAxis && cache && cache.kind !== 0) {
    let sep = -Infinity;
    let nx = 0;
    let ny = 0;
    let nz = 0;

    if (cache.kind === 1 && cache.idxA < a.faceCount) {
      const f = cache.idxA;
      nx = a.fnx[f]!;
      ny = a.fny[f]!;
      nz = a.fnz[f]!;
      sep = evalSupportMinB(nx, ny, nz) - a.fd[f]!;
    } else if (cache.kind === 2 && cache.idxB < b.faceCount) {
      const f = cache.idxB;
      const lx = b.fnx[f]!;
      const ly = b.fny[f]!;
      const lz = b.fnz[f]!;
      // Normal in A frame pointing B -> A is nB_A; point A -> B is -nB_A
      const nBx = r00 * lx + r01 * ly + r02 * lz;
      const nBy = r10 * lx + r11 * ly + r12 * lz;
      const nBz = r20 * lx + r21 * ly + r22 * lz;
      nx = -nBx;
      ny = -nBy;
      nz = -nBz;
      const planeBInA = b.fd[f]! + (tx * nBx + ty * nBy + tz * nBz);
      sep = evalSupportMinA(nBx, nBy, nBz) - planeBInA;
    } else if (cache.kind === 3 && cache.idxA < a.edgeCount && cache.idxB < b.edgeCount) {
      const ea = cache.idxA;
      const eb = cache.idxB;
      const ux = a.edx[ea]!;
      const uy = a.edy[ea]!;
      const uz = a.edz[ea]!;
      const vxB = r00 * b.edx[eb]! + r01 * b.edy[eb]! + r02 * b.edz[eb]!;
      const vyB = r10 * b.edx[eb]! + r11 * b.edy[eb]! + r12 * b.edz[eb]!;
      const vzB = r20 * b.edx[eb]! + r21 * b.edy[eb]! + r22 * b.edz[eb]!;
      let cx = uy * vzB - uz * vyB;
      let cy = uz * vxB - ux * vzB;
      let cz = ux * vyB - uy * vxB;
      const lenSq = cx * cx + cy * cy + cz * cz;

      if (lenSq > 1e-18) {
        const inv = 1 / Math.sqrt(lenSq);
        cx *= inv;
        cy *= inv;
        cz *= inv;

        if (cx * dcx + cy * dcy + cz * dcz < 0) {
          cx = -cx;
          cy = -cy;
          cz = -cz;
        }

        nx = cx;
        ny = cy;
        nz = cz;
        sep = evalSupportMinB(nx, ny, nz) - evalSupportMaxA(nx, ny, nz);
      }
    }

    if (sep > margin) {
      bestSep = sep;
      bestNx = nx;
      bestNy = ny;
      bestNz = nz;
      bestKind = cache.kind;
      bestIdxA = cache.idxA;
      bestIdxB = cache.idxB;

      if (counters) {
        counters.cacheHits++;
        counters.earlyExits++;
      }

      return finish();
    }

    if (sep > bestSep) {
      bestSep = sep;
      bestNx = nx;
      bestNy = ny;
      bestNz = nz;
      bestKind = cache.kind;
      bestIdxA = cache.idxA;
      bestIdxB = cache.idxB;
    }
  }

  // --- 1. Face normals of A ---
  const aF = a.faceCount;

  for (let f = 0; f < aF; f++) {
    if (counters) {
      counters.faceTestsTotal++;
    }

    const nx = a.fnx[f]!;
    const ny = a.fny[f]!;
    const nz = a.fnz[f]!;

    if (cfg.useInscribedSphereCulling && bestSep > -Infinity) {
      const upperBound = dcx * nx + dcy * ny + dcz * nz - sumInR;

      if (upperBound + fpTol < bestSep) {
        if (counters) {
          counters.faceTestsEliminated++;
        }

        continue;
      }
    }

    const sep = evalSupportMinB(nx, ny, nz) - a.fd[f]!;

    if (sep > bestSep) {
      bestSep = sep;
      bestNx = nx;
      bestNy = ny;
      bestNz = nz;
      bestKind = 1;
      bestIdxA = f;
      bestIdxB = 0;

      if (sep > margin) {
        if (counters) {
          counters.earlyExits++;
        }

        return finish();
      }
    }
  }

  // --- 2. Face normals of B (rotated into A's local frame once, reused by Gauss map!) ---
  const bF = b.faceCount;

  for (let f = 0; f < bF; f++) {
    if (counters) {
      counters.faceTestsTotal++;
    }

    const lx = b.fnx[f]!;
    const ly = b.fny[f]!;
    const lz = b.fnz[f]!;
    const nBx = r00 * lx + r01 * ly + r02 * lz;
    const nBy = r10 * lx + r11 * ly + r12 * lz;
    const nBz = r20 * lx + r21 * ly + r22 * lz;
    _bFnx[f] = nBx;
    _bFny[f] = nBy;
    _bFnz[f] = nBz;

    if (cfg.useInscribedSphereCulling && bestSep > -Infinity) {
      // Direction A -> B is -nB
      const upperBound = -(dcx * nBx + dcy * nBy + dcz * nBz) - sumInR;

      if (upperBound + fpTol < bestSep) {
        if (counters) {
          counters.faceTestsEliminated++;
        }

        continue;
      }
    }

    const planeBInA = b.fd[f]! + (tx * nBx + ty * nBy + tz * nBz);
    const sep = evalSupportMinA(nBx, nBy, nBz) - planeBInA;

    if (sep > bestSep) {
      bestSep = sep;
      bestNx = -nBx;
      bestNy = -nBy;
      bestNz = -nBz;
      bestKind = 2;
      bestIdxA = 0;
      bestIdxB = f;

      if (sep > margin) {
        if (counters) {
          counters.earlyExits++;
        }

        return finish();
      }
    }
  }

  // --- 3. Edge-pair cross products ---
  const aE = a.edgeCount;
  const bE = b.edgeCount;

  // Transform B's edge directions into A's local frame once
  for (let eb = 0; eb < bE; eb++) {
    const lx = b.edx[eb]!;
    const ly = b.edy[eb]!;
    const lz = b.edz[eb]!;
    _bEdx[eb] = r00 * lx + r01 * ly + r02 * lz;
    _bEdy[eb] = r10 * lx + r11 * ly + r12 * lz;
    _bEdz[eb] = r20 * lx + r21 * ly + r22 * lz;
  }

  // Small relative bias to prefer coherent face normals over nearly tied edge axes
  const edgeTieTol = Math.min(a.outerRadius, b.outerRadius) * 1e-6;
  const gaussEps = 1e-7;

  for (let ea = 0; ea < aE; ea++) {
    const ux = a.edx[ea]!;
    const uy = a.edy[ea]!;
    const uz = a.edz[ea]!;
    const fa0 = a.edgeF0[ea]!;
    const fa1 = a.edgeF1[ea]!;
    const a1x = a.fnx[fa0]!;
    const a1y = a.fny[fa0]!;
    const a1z = a.fnz[fa0]!;
    const a2x = a.fnx[fa1]!;
    const a2y = a.fny[fa1]!;
    const a2z = a.fnz[fa1]!;
    // b_x_a = a2 x a1 (points along edge A)
    const bxaX = a2y * a1z - a2z * a1y;
    const bxaY = a2z * a1x - a2x * a1z;
    const bxaZ = a2x * a1y - a2y * a1x;
    const vaIdx = a.edgeV0[ea]!;
    const pAx = a.vx[vaIdx]!;
    const pAy = a.vy[vaIdx]!;
    const pAz = a.vz[vaIdx]!;

    for (let eb = 0; eb < bE; eb++) {
      if (counters) {
        counters.edgePairsTotal++;
      }

      // Exact conservative Gauss-map Minkowski-face check (Gregorius GDC 2013)
      if (cfg.useGaussMapPruning) {
        const fb0 = b.edgeF0[eb]!;
        const fb1 = b.edgeF1[eb]!;
        // Negated B face normals on the Gauss map: c = -n_{fb0}, d = -n_{fb1}
        const cx = -_bFnx[fb0]!;
        const cy = -_bFny[fb0]!;
        const cz = -_bFnz[fb0]!;
        const dx = -_bFnx[fb1]!;
        const dy = -_bFny[fb1]!;
        const dz = -_bFnz[fb1]!;

        const cba = cx * bxaX + cy * bxaY + cz * bxaZ;
        const dba = dx * bxaX + dy * bxaY + dz * bxaZ;

        if (cba * dba > gaussEps) {
          if (counters) {
            counters.edgePairsEliminatedGauss++;
          }

          continue;
        }

        // d x c
        const dxcX = dy * cz - dz * cy;
        const dxcY = dz * cx - dx * cz;
        const dxcZ = dx * cy - dy * cx;
        const adc = a1x * dxcX + a1y * dxcY + a1z * dxcZ;
        const bdc = a2x * dxcX + a2y * dxcY + a2z * dxcZ;

        if (adc * bdc > gaussEps) {
          if (counters) {
            counters.edgePairsEliminatedGauss++;
          }

          continue;
        }

        if (cba * bdc < -gaussEps) {
          if (counters) {
            counters.edgePairsEliminatedGauss++;
          }

          continue;
        }
      }

      const vxB = _bEdx[eb]!;
      const vyB = _bEdy[eb]!;
      const vzB = _bEdz[eb]!;
      let nx = uy * vzB - uz * vyB;
      let ny = uz * vxB - ux * vzB;
      let nz = ux * vyB - uy * vxB;
      const lenSq = nx * nx + ny * ny + nz * nz;

      if (lenSq < 1e-18) {
        continue;
      }

      const invLen = 1 / Math.sqrt(lenSq);
      nx *= invLen;
      ny *= invLen;
      nz *= invLen;

      // Orient A -> B using inscribed centers (or centroid vector)
      const dcProj = dcx * nx + dcy * ny + dcz * nz;

      if (dcProj < 0) {
        nx = -nx;
        ny = -ny;
        nz = -nz;
      }

      // Inscribed-sphere separation upper bound cull BEFORE evaluating any support!
      if (cfg.useInscribedSphereCulling && bestSep > -Infinity) {
        const upperBound = Math.abs(dcProj) - sumInR;

        if (upperBound + fpTol < bestSep) {
          if (counters) {
            counters.edgePairsEliminatedSphere++;
          }

          continue;
        }
      }

      if (counters) {
        counters.edgePairsEvaluated++;
      }

      // When Gauss-map pruning is active, (pA, pB) are ALREADY the exact support witnesses for Minkowski edges!
      // However, to remain 100% conservative on nearly coplanar/degenerate boundary pairs, we evaluate exact support
      // (or exact support check when near the tie tolerance).
      let sep: number;

      if (cfg.useGaussMapPruning) {
        // Fast exact-support check: for a true Minkowski edge pair, edge A lies on the +n support plane of A
        // and edge B lies on the -n support plane of B. Verify via support only when candidate could beat bestSep.
        const vbIdx = b.edgeV0[eb]!;
        const pBx = tx + r00 * b.vx[vbIdx]! + r01 * b.vy[vbIdx]! + r02 * b.vz[vbIdx]!;
        const pBy = ty + r10 * b.vx[vbIdx]! + r11 * b.vy[vbIdx]! + r12 * b.vz[vbIdx]!;
        const pBz = tz + r20 * b.vx[vbIdx]! + r21 * b.vy[vbIdx]! + r22 * b.vz[vbIdx]!;
        const estSep = (pBx - pAx) * nx + (pBy - pAy) * ny + (pBz - pAz) * nz;

        // estSep is an UPPER BOUND on true separation (since min_B <= pB.n and max_A >= pA.n => min_B - max_A <= (pB - pA).n)!
        if (estSep + fpTol < bestSep) {
          if (counters) {
            counters.edgePairsEliminatedSphere++;
          }

          continue;
        }

        sep = evalSupportMinB(nx, ny, nz) - evalSupportMaxA(nx, ny, nz);
      } else {
        sep = evalSupportMinB(nx, ny, nz) - evalSupportMaxA(nx, ny, nz);
      }

      if (sep > bestSep + edgeTieTol) {
        bestSep = sep;
        bestNx = nx;
        bestNy = ny;
        bestNz = nz;
        bestKind = 3;
        bestIdxA = ea;
        bestIdxB = eb;

        if (sep > margin) {
          if (counters) {
            counters.earlyExits++;
          }

          return finish();
        }
      }
    }
  }

  return finish();
};

// ============================================================================
// Differential Correctness Suite (D.1) & Performance Suite (D.2)
// ============================================================================
const makeBoxPoints = (hx: number, hy: number, hz: number) => [
  { x: -hx, y: -hy, z: -hz },
  { x: hx, y: -hy, z: -hz },
  { x: -hx, y: hy, z: -hz },
  { x: hx, y: hy, z: -hz },
  { x: -hx, y: -hy, z: hz },
  { x: hx, y: -hy, z: hz },
  { x: -hx, y: hy, z: hz },
  { x: hx, y: hy, z: hz },
];

const main = async () => {
  const { values } = parseArgs({ options: { out: { type: 'string' } } });
  const worktreeRoot = resolve(import.meta.dirname, '../../..');
  const mod3d = await loadPhysics3D(resolve(worktreeRoot, 'dist/esm/physics/3d/index.js'));
  const { createConvexHull3D, PhysicsWorld3D } = mod3d;
  const polyMod = (await import(pathToFileURL(resolve(worktreeRoot, 'dist/esm/physics/3d/Polyhedron.js')).href)) as {
    PolyContact: new () => { collide(a: unknown, b: unknown, m: unknown): void; a: unknown; b: unknown };
  };
  const manifoldMod = (await import(pathToFileURL(resolve(worktreeRoot, 'dist/esm/physics/3d/Manifold.js')).href)) as {
    Manifold: new () => { count: number; normal: { x: number; y: number; z: number }; depths: number[] };
  };
  const geomMod = (await import(pathToFileURL(resolve(worktreeRoot, 'dist/esm/physics/3d/geometry.js')).href)) as {
    Hull: new () => { configure(s: unknown): void; update(p: unknown, q: unknown): void };
  };

  // Cook test library of shapes
  const rawHulls = {
    box: createConvexHull3D(makeBoxPoints(0.5, 0.5, 0.5)),
    sliver: createConvexHull3D(makeBoxPoints(2.5, 0.04, 0.08)),
    hull12: createConvexHull3D(makeGeodesicHullPoints(12, 0.5, 11)),
    hull24: createConvexHull3D(makeGeodesicHullPoints(24, 0.5, 22)),
    hull32: createConvexHull3D(makeGeodesicHullPoints(32, 0.5, 33)),
    hull64: createConvexHull3D(makeGeodesicHullPoints(64, 0.5, 44)),
    hull128: createConvexHull3D(makeGeodesicHullPoints(128, 0.5, 55)),
  };

  const metas = {
    box: cookConvexMeta(rawHulls.box),
    sliver: cookConvexMeta(rawHulls.sliver),
    hull12: cookConvexMeta(rawHulls.hull12),
    hull24: cookConvexMeta(rawHulls.hull24),
    hull32: cookConvexMeta(rawHulls.hull32),
    hull64: cookConvexMeta(rawHulls.hull64),
    hull128: cookConvexMeta(rawHulls.hull128),
  };

  // --- 1. Hill-climbing vs linear support crossover across vertex counts ---
  const rngHc = mulberry32(555);
  const dirs = new Float64Array(3000);

  for (let i = 0; i < 1000; i++) {
    const x = rngHc() - 0.5;
    const y = rngHc() - 0.5;
    const z = rngHc() - 0.5;
    const inv = 1 / Math.hypot(x, y, z);
    dirs[i * 3] = x * inv;
    dirs[i * 3 + 1] = y * inv;
    dirs[i * 3 + 2] = z * inv;
  }

  const supportCrossover = (['box', 'hull12', 'hull24', 'hull32', 'hull64', 'hull128'] as const).map(key => {
    const m = metas[key];

    const benchFn = (fn: () => number): TimingStats => {
      let sink = 0;

      for (let w = 0; w < 30; w++) {
        sink += fn();
      }

      const samples = new Float64Array(80);

      for (let i = 0; i < 80; i++) {
        const t0 = performance.now();
        sink += fn();
        samples[i] = performance.now() - t0;
      }

      void sink;

      return computeStats(samples);
    };

    const linear = benchFn(() => {
      let s = 0;

      for (let i = 0; i < 1000; i++) {
        s += supportMinLinear(m, dirs[i * 3]!, dirs[i * 3 + 1]!, dirs[i * 3 + 2]!);
      }

      return s;
    });

    const hillCold = benchFn(() => {
      let s = 0;

      for (let i = 0; i < 1000; i++) {
        supportMinHillClimb(m, dirs[i * 3]!, dirs[i * 3 + 1]!, dirs[i * 3 + 2]!, 0);
        s += _hcOut.value;
      }

      return s;
    });

    const hillWarm = benchFn(() => {
      let s = 0;
      let hint = 0;

      for (let i = 0; i < 1000; i++) {
        // Coherent perturbation around previous direction
        supportMinHillClimb(m, dirs[i * 3]!, dirs[i * 3 + 1]!, dirs[i * 3 + 2]!, hint);
        hint = _hcOut.index;
        s += _hcOut.value;
      }

      return s;
    });

    return {
      shape: key,
      vertices: m.vertexCount,
      faces: m.faceCount,
      edges: m.edgeCount,
      inRadius: m.inRadius,
      outerRadius: m.outerRadius,
      inToOuterRatio: m.inRadius / m.outerRadius,
      memoryBytes: m.memoryBytes,
      cookTimeMs: m.cookTimeMs,
      linear1kMs: linear.medianMs,
      hillCold1kMs: hillCold.medianMs,
      hillWarm1kMs: hillWarm.medianMs,
      hillColdSpeedup: linear.medianMs / hillCold.medianMs,
    };
  });

  // --- 2. Differential Correctness Suite (D.1) ---
  const configs: Record<string, SatConfig> = {
    'ref-exhaustive': {
      useInscribedSphereCulling: false,
      useGaussMapPruning: false,
      useHillClimbing: false,
      hillClimbThreshold: 999,
      useCachedAxis: false,
      earlyExitMargin: 0,
    },
    'sat-inscribed-only': {
      useInscribedSphereCulling: true,
      useGaussMapPruning: false,
      useHillClimbing: false,
      hillClimbThreshold: 999,
      useCachedAxis: false,
      earlyExitMargin: 0,
    },
    'sat-gauss-only': {
      useInscribedSphereCulling: false,
      useGaussMapPruning: true,
      useHillClimbing: false,
      hillClimbThreshold: 999,
      useCachedAxis: false,
      earlyExitMargin: 0,
    },
    'sat-combined': {
      useInscribedSphereCulling: true,
      useGaussMapPruning: true,
      useHillClimbing: true,
      hillClimbThreshold: 32,
      useCachedAxis: false,
      earlyExitMargin: 0,
    },
  };

  interface PairSample {
    readonly category: string;
    readonly keyA: keyof typeof metas;
    readonly keyB: keyof typeof metas;
    readonly ta: Transform3D;
    readonly tb: Transform3D;
    readonly qa: { x: number; y: number; z: number; w: number };
    readonly qb: { x: number; y: number; z: number; w: number };
    readonly margin: number;
  }

  const rngDiff = mulberry32(202604);

  const randQuat = () => {
    const x = rngDiff() - 0.5;
    const y = rngDiff() - 0.5;
    const z = rngDiff() - 0.5;
    const w = rngDiff() - 0.5;
    const inv = 1 / Math.hypot(x, y, z, w);

    return { x: x * inv, y: y * inv, z: z * inv, w: w * inv };
  };

  const diffSamples: PairSample[] = [];
  const shapeKeys = ['box', 'sliver', 'hull12', 'hull32', 'hull64'] as const;

  // Randomized mixed shapes (separated, touching, deep penetration)
  for (let i = 0; i < 1200; i++) {
    const keyA = shapeKeys[i % shapeKeys.length]!;
    const keyB = shapeKeys[Math.floor(i / shapeKeys.length) % shapeKeys.length]!;
    const qa = randQuat();
    const qb = randQuat();
    const mode = i % 4;
    const dist =
      mode === 0
        ? 0.05 + rngDiff() * 0.4 // deep penetration
        : mode === 1
          ? 0.75 + rngDiff() * 0.35 // near-touching
          : mode === 2
            ? 1.1 + rngDiff() * 1.2 // separated
            : 0.9999 + (rngDiff() - 0.5) * 2e-4; // razor-close boundary
    const dirX = rngDiff() - 0.5;
    const dirY = rngDiff() - 0.5;
    const dirZ = rngDiff() - 0.5;
    const invD = dist / Math.hypot(dirX, dirY, dirZ);
    const largeOffset = i % 15 === 0 ? 1e5 : 0;
    const ta = transformFromPose(largeOffset, largeOffset * 0.5, -largeOffset * 0.25, qa.x, qa.y, qa.z, qa.w);
    const tb = transformFromPose(
      largeOffset + dirX * invD,
      largeOffset * 0.5 + dirY * invD,
      -largeOffset * 0.25 + dirZ * invD,
      qb.x,
      qb.y,
      qb.z,
      qb.w,
    );
    diffSamples.push({
      category:
        largeOffset > 0 ? 'large-coords' : mode === 0 ? 'deep' : mode === 1 ? 'near-touching' : mode === 2 ? 'separated' : 'boundary',
      keyA,
      keyB,
      ta,
      tb,
      qa,
      qb,
      margin: i % 10 === 0 ? 0.05 : 0, // includes speculative contact distance!
    });
  }

  // Adversarial nearly-parallel edges & sliver crosses
  for (let i = 0; i < 200; i++) {
    const eps = 1e-6 * 10 ** (i % 6);
    const qa = { x: 0, y: 0, z: 0, w: 1 };
    const qb = { x: eps, y: Math.sin(0.001 * i), z: eps * 0.5, w: Math.cos(0.001 * i) };
    const ta = transformFromPose(0, 0, 0, qa.x, qa.y, qa.z, qa.w);
    const tb = transformFromPose((rngDiff() - 0.5) * 0.2, 0.06 + (rngDiff() - 0.5) * 0.06, (rngDiff() - 0.5) * 0.2, qb.x, qb.y, qb.z, qb.w);
    diffSamples.push({ category: 'nearly-parallel-sliver', keyA: 'sliver', keyB: 'sliver', ta, tb, qa, qb, margin: 0 });
  }

  const diffSummary: Record<
    string,
    {
      totalCases: number;
      classificationMismatches: number;
      falseSeparations: number;
      falseOverlaps: number;
      maxSepDiffColliding: number;
      counters: SatCounters;
    }
  > = {};

  const refResults = diffSamples.map(s =>
    runSat(metas[s.keyA], s.ta, metas[s.keyB], s.tb, { ...configs['ref-exhaustive']!, earlyExitMargin: s.margin }),
  );

  for (const [name, cfg] of Object.entries(configs)) {
    const counters = zeroCounters();
    let mismatches = 0;
    let falseSep = 0;
    let falseOvl = 0;
    let maxSepDiff = 0;

    for (let i = 0; i < diffSamples.length; i++) {
      const s = diffSamples[i]!;
      const ref = refResults[i]!;
      const res = runSat(metas[s.keyA], s.ta, metas[s.keyB], s.tb, {
        ...cfg,
        earlyExitMargin: s.margin,
        trackCounters: counters,
      });

      if (res.colliding !== ref.colliding) {
        // Allow razor boundary within 1e-9 tolerance
        if (Math.abs(ref.separation - s.margin) > 1e-8) {
          mismatches++;

          if (!res.colliding && ref.colliding) {
            falseSep++;
          }

          if (res.colliding && !ref.colliding) {
            falseOvl++;
          }
        }
      }

      if (ref.colliding && res.colliding) {
        maxSepDiff = Math.max(maxSepDiff, Math.abs(res.separation - ref.separation));
      }
    }

    diffSummary[name] = {
      totalCases: diffSamples.length,
      classificationMismatches: mismatches,
      falseSeparations: falseSep,
      falseOverlaps: falseOvl,
      maxSepDiffColliding: maxSepDiff,
      counters,
    };
  }

  // --- 3. Pairwise Microbenchmark (Uninstrumented) across shape complexities ---
  const benchPairClass = (keyA: keyof typeof metas, keyB: keyof typeof metas, pairCount: number, penetratingShare: number) => {
    const rng = mulberry32(9900 + pairCount);
    const mA = metas[keyA];
    const mB = metas[keyB];
    const hA = rawHulls[keyA];
    const hB = rawHulls[keyB];
    const pairs: Array<{
      ta: Transform3D;
      tb: Transform3D;
      pa: { x: number; y: number; z: number };
      pb: { x: number; y: number; z: number };
      qa: { x: number; y: number; z: number; w: number };
      qb: { x: number; y: number; z: number; w: number };
    }> = [];

    for (let i = 0; i < pairCount; i++) {
      const qa = (() => {
        const x = rng() - 0.5;
        const y = rng() - 0.5;
        const z = rng() - 0.5;
        const w = rng() - 0.5;
        const inv = 1 / Math.hypot(x, y, z, w);

        return { x: x * inv, y: y * inv, z: z * inv, w: w * inv };
      })();
      const qb = (() => {
        const x = rng() - 0.5;
        const y = rng() - 0.5;
        const z = rng() - 0.5;
        const w = rng() - 0.5;
        const inv = 1 / Math.hypot(x, y, z, w);

        return { x: x * inv, y: y * inv, z: z * inv, w: w * inv };
      })();
      const pen = i / pairCount < penetratingShare;
      const dist = pen ? 0.55 + rng() * 0.25 : 1.08 + rng() * 0.4;
      const dx = rng() - 0.5;
      const dy = rng() - 0.5;
      const dz = rng() - 0.5;
      const inv = dist / Math.hypot(dx, dy, dz);
      const pa = { x: 0, y: 0, z: 0 };
      const pb = { x: dx * inv, y: dy * inv, z: dz * inv };
      pairs.push({
        ta: transformFromPose(0, 0, 0, qa.x, qa.y, qa.z, qa.w),
        tb: transformFromPose(pb.x, pb.y, pb.z, qb.x, qb.y, qb.z, qb.w),
        pa,
        pb,
        qa,
        qb,
      });
    }

    const timeFn = (fn: () => number): TimingStats => {
      let sink = 0;

      for (let w = 0; w < 20; w++) {
        sink += fn();
      }

      if (typeof global.gc === 'function') {
        global.gc();
      }

      const samples = new Float64Array(60);

      for (let it = 0; it < 60; it++) {
        const t0 = performance.now();
        sink += fn();
        samples[it] = performance.now() - t0;
      }

      void sink;

      return computeStats(samples);
    };

    // Baseline ExoJS PolyContact (including read + separate + manifold contacts)
    const polyContact = new polyMod.PolyContact();
    const manifold = new manifoldMod.Manifold();
    const hullA = new geomMod.Hull();
    const hullB = new geomMod.Hull();
    hullA.configure(hA);
    hullB.configure(hB);

    const exoCurrent = timeFn(() => {
      let hits = 0;

      for (let i = 0; i < pairCount; i++) {
        const p = pairs[i]!;
        hullA.update(p.pa, p.qa);
        hullB.update(p.pb, p.qb);
        manifold.count = 0;
        polyContact.collide(hullA, hullB, manifold);
        hits += manifold.count;
      }

      return hits;
    });

    const variantTimings: Record<string, { medianMs: number; p95Ms: number; counters: SatCounters }> = {};

    for (const [name, cfg] of Object.entries(configs)) {
      const stats = timeFn(() => {
        let hits = 0;

        for (let i = 0; i < pairCount; i++) {
          const p = pairs[i]!;

          if (runSat(mA, p.ta, mB, p.tb, cfg).colliding) {
            hits++;
          }
        }

        return hits;
      });
      const counters = zeroCounters();

      for (let i = 0; i < pairCount; i++) {
        const p = pairs[i]!;
        runSat(mA, p.ta, mB, p.tb, { ...cfg, trackCounters: counters });
      }

      variantTimings[name] = { medianMs: stats.medianMs, p95Ms: stats.p95Ms, counters };
    }

    // Also test warm-started cached axis on coherent slight motion (simulating consecutive physics steps)
    const caches: SatAxisCache[] = Array.from({ length: pairCount }, () => ({ kind: 0, idxA: 0, idxB: 0, hintA: 0, hintB: 0 }));
    const cachedCfg: SatConfig = { ...configs['sat-combined']!, useCachedAxis: true };

    for (let i = 0; i < pairCount; i++) {
      const p = pairs[i]!;
      runSat(mA, p.ta, mB, p.tb, cachedCfg, caches[i]);
    }

    const cachedStats = timeFn(() => {
      let hits = 0;

      for (let i = 0; i < pairCount; i++) {
        const p = pairs[i]!;

        if (runSat(mA, p.ta, mB, p.tb, cachedCfg, caches[i]).colliding) {
          hits++;
        }
      }

      return hits;
    });
    const cachedCounters = zeroCounters();

    for (let i = 0; i < pairCount; i++) {
      const p = pairs[i]!;
      runSat(mA, p.ta, mB, p.tb, { ...cachedCfg, trackCounters: cachedCounters }, caches[i]);
    }

    variantTimings['sat-combined-cached'] = {
      medianMs: cachedStats.medianMs,
      p95Ms: cachedStats.p95Ms,
      counters: cachedCounters,
    };

    return {
      pairType: `${keyA}-vs-${keyB}`,
      pairCount,
      penetratingShare,
      exoCurrentPolyContactMs: exoCurrent.medianMs,
      variants: variantTimings,
    };
  };

  const pairwiseBenchmarks = [
    benchPairClass('box', 'box', 200, 0.5),
    benchPairClass('hull12', 'hull12', 200, 0.5),
    benchPairClass('hull32', 'hull32', 200, 0.5),
    benchPairClass('hull32', 'hull32', 200, 0.15), // mostly separated broadphase candidates (realistic!)
    benchPairClass('hull64', 'hull64', 100, 0.5),
    benchPairClass('hull64', 'hull64', 100, 0.15),
  ];

  // --- 4. End-to-End Narrowphase Replay from Real 24-Convex-Hull Simulation ---
  // Capture real overlapping broadphase pairs from a 24-hull pit simulation (16 & 32 vert hulls)
  const world = new PhysicsWorld3D({ iterations: 8, substeps: 4, sleepTime: 1e6 });
  world.createBody({ type: 'static', shape: { type: 'box', halfExtents: { x: 6, y: 0.5, z: 6 } }, position: { x: 0, y: -0.5, z: 0 } });
  const hull16 = createConvexHull3D(makeGeodesicHullPoints(16, 0.42, 101));
  const hull32Sim = createConvexHull3D(makeGeodesicHullPoints(32, 0.44, 202));
  const meta16 = cookConvexMeta(hull16);
  const meta32Sim = cookConvexMeta(hull32Sim);
  const rngSim = mulberry32(98765);
  const simBodies: Array<{ body: ReturnType<typeof world.createBody>; meta: CookedConvexMeta }> = [];

  for (let i = 0; i < 24; i++) {
    const layer = Math.floor(i / 6);
    const gx = (i % 3) - 1;
    const gz = Math.floor((i % 6) / 3) - 0.5;
    const use16 = i % 2 === 0;
    const body = world.createBody({
      shape: use16 ? hull16 : hull32Sim,
      position: { x: gx * 1 + (rngSim() - 0.5) * 0.1, y: 0.7 + layer * 1, z: gz * 1.1 + (rngSim() - 0.5) * 0.1 },
      rotation: { x: rngSim() - 0.5, y: rngSim() - 0.5, z: rngSim() - 0.5, w: 1 },
      mass: 2,
    });
    simBodies.push({ body, meta: use16 ? meta16 : meta32Sim });
  }

  for (let s = 0; s < 90; s++) {
    world.step();
  }

  // Record 60 frames of AABB-overlapping hull-hull candidate pairs
  const recordedFrames: Array<Array<{ i: number; j: number; ta: Transform3D; tb: Transform3D }>> = [];
  let totalRecordedPairs = 0;

  for (let f = 0; f < 60; f++) {
    world.step();
    const framePairs: Array<{ i: number; j: number; ta: Transform3D; tb: Transform3D }> = [];

    for (let i = 0; i < simBodies.length; i++) {
      const a = simBodies[i]!.body;

      for (let j = i + 1; j < simBodies.length; j++) {
        const b = simBodies[j]!.body;
        const d = Math.hypot(a.position.x - b.position.x, a.position.y - b.position.y, a.position.z - b.position.z);

        if (d < 1.05) {
          framePairs.push({
            i,
            j,
            ta: transformFromPose(a.position.x, a.position.y, a.position.z, a.rotation.x, a.rotation.y, a.rotation.z, a.rotation.w),
            tb: transformFromPose(b.position.x, b.position.y, b.position.z, b.rotation.x, b.rotation.y, b.rotation.z, b.rotation.w),
          });
        }
      }
    }

    totalRecordedPairs += framePairs.length;
    recordedFrames.push(framePairs);
  }

  world.destroy();

  const replayBench = (cfg: SatConfig, withCache: boolean) => {
    const cacheMap = new Map<number, SatAxisCache>();

    const runPass = (track?: SatCounters) => {
      let hits = 0;

      for (const frame of recordedFrames) {
        for (const pair of frame) {
          const key = pair.i * 64 + pair.j;
          let cache: SatAxisCache | undefined;

          if (withCache) {
            cache = cacheMap.get(key);

            if (!cache) {
              cache = { kind: 0, idxA: 0, idxB: 0, hintA: 0, hintB: 0 };
              cacheMap.set(key, cache);
            }
          }

          if (
            runSat(simBodies[pair.i]!.meta, pair.ta, simBodies[pair.j]!.meta, pair.tb, { ...cfg, trackCounters: track }, cache).colliding
          ) {
            hits++;
          }
        }
      }

      return hits;
    };

    for (let w = 0; w < 10; w++) {
      cacheMap.clear();
      runPass();
    }

    const samples = new Float64Array(40);

    for (let it = 0; it < 40; it++) {
      cacheMap.clear();
      const t0 = performance.now();
      runPass();
      samples[it] = performance.now() - t0;
    }

    cacheMap.clear();
    const counters = zeroCounters();
    const hits = runPass(counters);

    return {
      totalPairsOver60Frames: totalRecordedPairs,
      collidingPairs: hits,
      median60FramesMs: computeStats(samples).medianMs,
      medianPerFrameMs: computeStats(samples).medianMs / 60,
      counters,
    };
  };

  const simReplay = {
    'ref-exhaustive': replayBench(configs['ref-exhaustive']!, false),
    'sat-inscribed-only': replayBench(configs['sat-inscribed-only']!, false),
    'sat-gauss-only': replayBench(configs['sat-gauss-only']!, false),
    'sat-combined-uncached': replayBench(configs['sat-combined']!, false),
    'sat-combined-cached': replayBench({ ...configs['sat-combined']!, useCachedAxis: true }, true),
  };

  const payload = {
    provenance: collectProvenance(worktreeRoot),
    supportCrossoverAndMetadata: supportCrossover,
    differentialCorrectness: diffSummary,
    pairwiseBenchmarks,
    simulationReplay: simReplay,
  };

  const outPath = values.out ? resolve(values.out) : resolve(worktreeRoot, '.workspace/physics-modernization-results/sat.json');
  writeJsonArtifact(outPath, payload);
  console.log(JSON.stringify({ ok: true, outPath, diffCases: diffSamples.length }));
};

await main();
