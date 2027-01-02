import type { Vector3Like } from '#math/Vector3';
import type { NavigationRequirements } from '#navigation/NavigationPolicy';

import { bounds, BoundsIndex, cross, epsilon, expand, face, lift, mix, type NavigationPolygon3D, point, portal } from './geometry';

/** One Y-up agent profile per bake. Distances are in world meters. */
export interface NavigationProfile3D {
  readonly radius: number;
  readonly height: number;
  /** Radians from horizontal. */
  readonly maxSlope: number;
  readonly stepHeight: number;
}

/** Defines a walkable polygon by its vertices and available clearance. */
export interface NavigationSurface3D {
  /** Convex, planar world-space boundary in either winding. */
  readonly vertices: readonly Vector3Like[];
  /** Lowest clear height anywhere over this face. */
  readonly clearance?: number;
}

/** A directed transition. Both anchors must lie on the eroded mesh. */
export interface NavigationLink3D extends NavigationRequirements {
  /** Optional full graph edge cost including the approach and exit. */
  readonly cost?: number;
  readonly id: string;
  readonly kind: string;
  readonly from: Vector3Like;
  readonly to: Vector3Like;
  readonly data?: Readonly<Record<string, string | number | boolean>>;
}

/** JSON asset containing eroded polygons and undirected walking connections. */
export interface NavigationData3D {
  readonly version: number;
  readonly profile: NavigationProfile3D;
  readonly polygons: ReadonlyArray<readonly Vector3Like[]>;
  readonly connections: ReadonlyArray<readonly [number, number]>;
  readonly links: readonly NavigationLink3D[];
}

export const validateProfile = (p: NavigationProfile3D): void => {
  if (
    ![p.height, p.radius, p.stepHeight, p.maxSlope].every(Number.isFinite) ||
    p.height <= 0 ||
    p.radius < 0 ||
    p.stepHeight < 0 ||
    p.stepHeight >= p.height ||
    p.maxSlope < 0 ||
    p.maxSlope >= Math.PI / 2
  ) {
    throw new RangeError('Invalid navigation profile');
  }
};

type Plane = (p: Vector3Like) => number;

const clip = (input: readonly Vector3Like[], side: Plane): Vector3Like[] => {
  const output: Vector3Like[] = [];

  for (const [i, p] of input.entries()) {
    const q = input[(i + 1) % input.length]!;
    const a = side(p),
      b = side(q);

    if (a >= -epsilon) {
      output.push(p);
    }

    if ((a > epsilon && b < -epsilon) || (a < -epsilon && b > epsilon)) {
      output.push(mix(p, q, a / (a - b)));
    }
  }

  return output.length >= 3 && Math.abs(cross(output[0]!, output[1]!, output[2]!)) > epsilon ? output : [];
};

// Subtract a square-ended strip from each intersecting face, including faces
// across triangulation seams. Clipping just the owning face leaks at corners.
const erode = (parts: ReadonlyArray<readonly Vector3Like[]>, a: Vector3Like, b: Vector3Like, r: number): Array<readonly Vector3Like[]> => {
  const length = Math.hypot(b.x - a.x, b.z - a.z);
  const along = (p: Vector3Like): number => ((b.x - a.x) * (p.x - a.x) + (b.z - a.z) * (p.z - a.z)) / length;
  const side = (p: Vector3Like): number => cross(a, b, p) / length;
  const planes: Plane[] = [p => r - side(p), p => r + side(p), p => r + along(p), p => length + r - along(p)];

  return parts.flatMap(part => {
    let inside = part;
    const outside: Vector3Like[][] = [];

    for (const plane of planes) {
      const fragment = clip(inside, p => -plane(p));

      if (fragment.length > 0) {
        outside.push(fragment);
      }

      inside = clip(inside, plane);

      if (inside.length === 0) {
        return [part];
      }
    }

    return outside;
  });
};

interface Edge {
  a: Vector3Like;
  b: Vector3Like;
  owner: number;
  matches: Edge[];
}

const edgesOf = (f: NavigationPolygon3D, owner: number): Edge[] =>
  f.vertices.map((a, i) => ({ a, b: f.vertices[(i + 1) % f.vertices.length]!, owner, matches: [] }));

const lowCeiling = (faces: NavigationPolygon3D[], id: number, index: BoundsIndex, height: number): boolean => {
  const f = faces[id]!;
  let low = false;
  index.visit(expand(bounds(f.vertices), 0, 0, height), other => {
    if (id === other) {
      return;
    }

    const roof = faces[other]!;
    let region = f.vertices;

    for (const { a, b } of edgesOf(roof, other)) {
      region = clip(region, p => cross(a, b, p));

      if (region.length === 0) {
        return;
      }
    }

    const gaps = region.map(p => lift(roof, p).y - p.y);

    if (Math.min(...gaps) <= epsilon && Math.max(...gaps) >= -epsilon) {
      throw new RangeError('Overlapping or intersecting navigation surfaces');
    }

    if (Math.min(...gaps) > epsilon && Math.min(...gaps) < height - epsilon) {
      low = true;
    }
  });

  return low;
};

const matchEdge = (groups: Map<string, Edge[]>, edge: Edge, stepHeight: number): void => {
  const key = [edge.a, edge.b]
    .map(p => [p.x, p.z].join(','))
    .sort()
    .join('/');
  const group = groups.get(key) ?? [];

  for (const other of group) {
    if (edge.a.x !== other.b.x || edge.a.z !== other.b.z) {
      continue;
    }

    if (Math.max(Math.abs(edge.a.y - other.b.y), Math.abs(edge.b.y - other.a.y)) > stepHeight + epsilon) {
      continue;
    }

    edge.matches.push(other);
    other.matches.push(edge);

    if (edge.matches.length > 1 || other.matches.length > 1) {
      throw new RangeError('Nonmanifold navigation edge');
    }
  }

  group.push(edge);
  groups.set(key, group);
};

/** Bake a conforming surface soup. Invalid or ambiguous input fails closed. */
export const bakeNavigation3D = (
  surfaces: readonly NavigationSurface3D[],
  profile: NavigationProfile3D,
  links: readonly NavigationLink3D[] = [],
): NavigationData3D => {
  validateProfile(profile);
  const { height, radius, maxSlope, stepHeight } = profile;
  const faces = surfaces.map(s => face(s.vertices));
  const boxes = faces.map(f => bounds(f.vertices));
  const index = new BoundsIndex(boxes);
  const groups = new Map<string, Edge[]>();
  const edges: Edge[] = [];

  for (const [id, f] of faces.entries()) {
    const clearance = surfaces[id]!.clearance ?? Infinity;

    if (!(clearance >= height) || Math.atan(Math.hypot(f.dx, f.dz)) > maxSlope + epsilon) {
      continue;
    }

    if (lowCeiling(faces, id, index, height)) {
      continue;
    }

    for (const edge of edgesOf(f, id)) {
      matchEdge(groups, edge, stepHeight);
      edges.push(edge);
    }
  }

  const adjacent = faces.map(() => new Set<number>());
  const pieces = faces.map((): Array<readonly Vector3Like[]> => []);

  for (const edge of edges) {
    const id = edge.owner;

    if (pieces[id]!.length === 0) {
      pieces[id]!.push(faces[id]!.vertices);
    }

    if (edge.matches.length > 0) {
      adjacent[id]!.add(edge.matches[0]!.owner);
    }
  }

  if (radius > 0) {
    for (const { a, b, matches } of edges) {
      if (matches.length > 0) {
        continue;
      }

      index.visit(expand(bounds([a, b]), radius * 2, stepHeight + radius * 2 * Math.tan(maxSlope) + epsilon), id => {
        const f = faces[id]!;
        const h1 = a.y - lift(f, a).y,
          h2 = b.y - lift(f, b).y;

        if (Math.min(h1, h2) > stepHeight + epsilon || Math.max(h1, h2) < -stepHeight - epsilon) {
          return;
        }

        pieces[id] = erode(pieces[id]!, a, b, radius);
      });
    }
  }

  const polygons: NavigationPolygon3D[] = [];
  const connections: Array<[number, number]> = [];
  const ids = pieces.map(parts => parts.map(part => polygons.push(face(part)) - 1));

  for (const [owner, list] of ids.entries()) {
    for (const other of [owner, ...adjacent[owner]!]) {
      for (const i of list) {
        for (const j of ids[other]!) {
          if (i < j && portal(polygons[i]!, polygons[j]!, stepHeight)) {
            connections.push([i, j]);
          }
        }
      }
    }
  }

  return {
    version: 1,
    profile: { ...profile },
    polygons: polygons.map(f => f.vertices),
    connections,
    links: links.map(link => ({
      ...link,
      ...(link.requires && { requires: [...link.requires] }),
      from: point(link.from),
      to: point(link.to),
    })),
  };
};
