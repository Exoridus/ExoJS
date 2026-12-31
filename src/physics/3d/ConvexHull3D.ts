import type { QuaternionLike } from '#math/Quaternion';
import type { Vector3Like as V } from '#math/Vector3';

import { cookConvexMeta, type CookedConvexMeta } from './ConvexMetadata';
import { Inertia } from './Inertia';
import { dot, squared, validate, Vec } from './math';

/** Outward counter-clockwise loop. Indices address the centered vertex array. */
export interface HullFace3D {
  readonly indices: readonly number[];
  readonly normal: V;
}

/** Immutable solid with unit-mass principal moments. Use center as the collider offset to restore the original coordinates. */
export interface ConvexHull3D {
  readonly type: 'convex';
  readonly center: V;
  readonly volume: number;
  readonly vertices: readonly V[];
  readonly faces: readonly HullFace3D[];
  /** Consecutive pairs of endpoint indices, once per undirected edge. */
  readonly edges: readonly number[];
  readonly inertia: V;
  readonly principalRotation: QuaternionLike;
}

const distance = (n: V, p: V, o: V): number => n.x * (p.x - o.x) + n.y * (p.y - o.y) + n.z * (p.z - o.z);

const invalid = (): never => {
  throw new RangeError('A well-conditioned, closed three-dimensional convex hull is required.');
};

interface Triangle {
  a: number;
  b: number;
  c: number;
  n: Vec;
}

const boundary = (faces: Triangle[], stride: number): Map<number, number> => {
  const edges = new Set<number>();

  for (const { a, b, c } of faces) {
    for (const [i, j] of [
      [a, b],
      [b, c],
      [c, a],
    ] as const) {
      if (!edges.delete(j * stride + i)) {
        edges.add(i * stride + j);
      }
    }
  }

  const loop = new Map<number, number>();

  for (const k of edges) {
    loop.set(Math.floor(k / stride), k % stride);
  }

  if (loop.size !== edges.size || loop.size < 3) {
    invalid();
  }

  return loop;
};

const triangles = (points: Vec[], eps: number): Triangle[] => {
  const p = points[0]!;

  const farthest = (measure: (v: Vec) => number): number => {
    let best = eps,
      index = -1;

    for (let i = 0; i < points.length; i++) {
      const d = measure(points[i]!);

      if (d > best) {
        best = d;
        index = i;
      }
    }

    return index < 0 ? invalid() : index;
  };

  const b = farthest(v => Math.sqrt(squared(v, p)));
  const axis = new Vec().sub(points[b]!, p).normalize();
  const scratch = new Vec();
  const c = farthest(v => {
    scratch.cross(scratch.sub(v, p), axis);

    return Math.sqrt(dot(scratch, scratch));
  });
  const normal = new Vec().cross(axis, scratch.sub(points[c]!, p)).normalize();
  const d = farthest(v => Math.abs(distance(normal, v, p)));
  const inside = new Vec().copy(p).add(points[b]!).add(points[c]!).add(points[d]!).scale(0.25);

  const face = (i: number, j: number, k: number): Triangle => {
    const a = points[i]!,
      u = new Vec().sub(points[j]!, a);
    const n = u.cross(u, scratch.sub(points[k]!, a)).normalize();

    if (!Number.isFinite(n.x)) {
      invalid();
    }

    return distance(n, inside, a) > 0 ? { a: j, b: i, c: k, n: n.scale(-1) } : { a: i, b: j, c: k, n };
  };

  const mesh = [face(0, b, c), face(0, b, d), face(0, c, d), face(b, c, d)];
  // Incremental visible patch replacement. An interior seed fixes all windings.
  const visible: Triangle[] = [];

  for (let i = 0; i < points.length; i++) {
    visible.length = 0;
    let keep = 0;

    for (const f of mesh) {
      if (distance(f.n, points[i]!, points[f.a]!) > eps) {
        visible.push(f);
      } else {
        mesh[keep++] = f;
      }
    }

    if (visible.length === 0) {
      continue;
    }

    mesh.length = keep;

    for (const [a, z] of boundary(visible, points.length)) {
      mesh.push(face(a, z, i));
    }

    if (mesh.length > 4096) {
      throw new RangeError('Reduce hull input before cooking.');
    }
  }

  return mesh;
};

const loops = (mesh: Triangle[], p: Vec[], eps: number): HullFace3D[] => {
  const result: HullFace3D[] = [];
  const groups: Triangle[][] = [];

  for (const f of mesh) {
    let group = groups.find(g => {
      const { n, a } = g[0]!;

      return dot(n, f.n) > 0.9999999 && [f.a, f.b, f.c].every(i => Math.abs(distance(n, p[i]!, p[a]!)) <= eps);
    });

    if (!group) {
      group = [];
      groups.push(group);
    }

    group.push(f);
  }

  for (const g of groups) {
    const ring = boundary(g, p.length);
    const start = g[0]!;
    const indices: number[] = [];
    let i = ring.keys().next().value!;
    const first = i;

    do {
      indices.push(i);
      i = ring.get(i) ?? invalid();

      if (indices.length > ring.size) {
        invalid();
      }
    } while (i !== first);

    if (indices.length !== ring.size) {
      invalid();
    }

    // Omit collinear subdivision points common to coplanar triangles.
    const u = new Vec(),
      v = new Vec();
    const corners = indices.filter((idx, j) => {
      const a = p[indices[(j + indices.length - 1) % indices.length]!]!,
        b = p[idx]!,
        c = p[indices[(j + 1) % indices.length]!]!;
      u.sub(b, a);
      v.sub(c, b);

      return dot(u.cross(u, v), start.n) > eps * Math.sqrt(squared(a, c));
    });

    if (corners.length < 3 || p.some(x => distance(start.n, x, p[start.a]!) > eps * 4)) {
      invalid();
    }

    result.push({ indices: corners, normal: Object.freeze(start.n) });
  }

  return result;
};

const properties = (
  p: Vec[],
  faces: HullFace3D[],
  eps: number,
): { center: Vec; volume: number; inertia: Vec; principalRotation: QuaternionLike } => {
  const center = new Vec(),
    cross = new Vec(),
    sum = new Vec();
  let volume = 0;
  const tensor = new Inertia();

  // Integrate tetrahedra relative to an interior origin. For vertices 0,a,b,c,
  // E[xx^T] = (aa^T + bb^T + cc^T + (a+b+c)(a+b+c)^T)/20.
  for (const { indices } of faces) {
    const a = p[indices[0]!]!;

    for (let i = 2; i < indices.length; i++) {
      const b = p[indices[i - 1]!]!,
        c = p[indices[i]!]!;
      const dv = dot(a, cross.cross(b, c)) / 6;

      if (!(dv > 0)) {
        invalid();
      }

      volume += dv;
      center.add(sum.copy(a).add(b).add(c), dv / 4);
    }
  }

  if (!(volume > eps ** 3)) {
    invalid();
  }

  center.scale(1 / volume);

  for (const v of p) {
    v.add(center, -1);
  }

  for (const { indices } of faces) {
    const a = p[indices[0]!]!;

    for (let i = 2; i < indices.length; i++) {
      const b = p[indices[i - 1]!]!,
        c = p[indices[i]!]!;
      const k = dot(a, cross.cross(b, c)) / (120 * volume);

      for (const r of [a, b, c, sum.copy(a).add(b).add(c)]) {
        tensor.translate(r, k);
      }
    }
  }

  return { center, volume, ...tensor.principal() };
};

const cooked = new WeakMap<ConvexHull3D, CookedConvexMeta>();

export const convexMetadata = (hull: ConvexHull3D): CookedConvexMeta => cooked.get(hull) ?? invalid();
export const checkedHull = (s: ConvexHull3D): ConvexHull3D => (cooked.has(s) ? s : invalid());

/** Cook a reusable solid before simulation. Duplicate, interior and coplanar face points are allowed. */
export const createConvexHull3D = (input: readonly V[]): ConvexHull3D => {
  if (input.length < 4 || input.length > 65536) {
    invalid();
  }

  const origin = input[0]!;
  const p = input.map(v => new Vec().sub(validate(v), origin));
  let size = 0;

  for (const x of p) {
    size = Math.max(size, Math.abs(x.x), Math.abs(x.y), Math.abs(x.z));
  }

  if (size < 1e-6 || size > 1e9) {
    invalid();
  }

  const eps = Math.max(size * 1e-10, 16 * Number.EPSILON * Math.max(Math.abs(origin.x), Math.abs(origin.y), Math.abs(origin.z)));
  const mesh = triangles(p, eps);
  const polygons = loops(mesh, p, eps);
  const used = new Map<number, number>();
  const vertices: Vec[] = [];
  const edges: number[] = [];
  const seen = new Set<number>();
  const faces = polygons.map(({ indices, normal }) => {
    const loop = indices.map(i => {
      if (!used.has(i)) {
        used.set(i, vertices.length);
        vertices.push(p[i]!);
      }

      return used.get(i)!;
    });

    for (let j = 0; j < loop.length; j++) {
      const a = loop[j]!,
        b = loop[(j + 1) % loop.length]!,
        k = a * 65536 + b;

      if (seen.has(k)) {
        invalid();
      }

      seen.add(k);

      if (a < b) {
        edges.push(a, b);
      }
    }

    return Object.freeze({ indices: Object.freeze(loop), normal });
  });

  if (vertices.length > 256) {
    throw new RangeError('Convex hulls support at most 256 extreme vertices.');
  }

  if (vertices.length - edges.length / 2 + faces.length !== 2 || seen.size !== edges.length) {
    invalid();
  }

  for (let i = 0; i < edges.length; i += 2) {
    if (!seen.has(edges[i + 1]! * 65536 + edges[i]!)) {
      invalid();
    }
  }

  const mean = new Vec();

  for (const v of vertices) {
    mean.add(v, 1 / vertices.length);
  }

  for (const v of vertices) {
    v.add(mean, -1);
  }

  const { center, volume, inertia, principalRotation } = properties(vertices, faces, eps);

  for (const v of vertices) {
    Object.freeze(v);
  }

  const result = Object.freeze({
    type: 'convex' as const,
    center: Object.freeze(center.add(mean).add(origin)),
    volume,
    vertices: Object.freeze(vertices),
    faces: Object.freeze(faces),
    edges: Object.freeze(edges),
    inertia: Object.freeze(inertia),
    principalRotation: Object.freeze(principalRotation),
  });
  cooked.set(result, cookConvexMeta(result));

  return result;
};
