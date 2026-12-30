import type { ConvexHull3D } from './ConvexHull3D';

/** Shared by every instance of one validated, immutable hull. Treat all array views as read-only. */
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
}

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

export const cookConvexMeta = (hull: ConvexHull3D): CookedConvexMeta => {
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
    const forwardFace = halfEdgeFace.get(a * 65536 + b)!;
    const reverseFace = halfEdgeFace.get(b * 65536 + a)!;
    const ux = vx[b]! - vx[a]!;
    const uy = vy[b]! - vy[a]!;
    const uz = vz[b]! - vz[a]!;
    const inv = 1 / Math.max(1e-30, Math.hypot(ux, uy, uz));
    const dx = ux * inv;
    const dy = uy * inv;
    const dz = uz * inv;
    // Order (f0, f1) so (n_f1 x n_f0) . (v1 - v0) > 0 (matches Gauss-map arc orientation)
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
  };
};
