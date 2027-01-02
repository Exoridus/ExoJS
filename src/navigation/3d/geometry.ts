import type { Vector3Like } from '#math/Vector3';

export const epsilon = 1e-7;
export const distance = (a: Vector3Like, b: Vector3Like): number => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
export const cross = (a: Vector3Like, b: Vector3Like, c: Vector3Like): number => (b.x - a.x) * (c.z - a.z) - (b.z - a.z) * (c.x - a.x);
export const mix = (a: Vector3Like, b: Vector3Like, t: number): Vector3Like => ({
  x: a.x + (b.x - a.x) * t,
  y: a.y + (b.y - a.y) * t,
  z: a.z + (b.z - a.z) * t,
});

export const point = (p: Vector3Like): Vector3Like => {
  const { x, y, z } = p;

  if (![x, y, z].every(Number.isFinite)) {
    throw new RangeError('Expected finite navigation coordinates');
  }

  return { x, y, z };
};

/** Delimits a spatial query with minimum and maximum corners. */
export interface NavigationBounds3D {
  readonly min: Vector3Like;
  readonly max: Vector3Like;
}

export const bounds = (vertices: readonly Vector3Like[]): NavigationBounds3D => {
  const min = { x: Infinity, y: Infinity, z: Infinity },
    max = { x: -Infinity, y: -Infinity, z: -Infinity };

  for (const p of vertices) {
    min.x = Math.min(min.x, p.x);
    min.y = Math.min(min.y, p.y);
    min.z = Math.min(min.z, p.z);
    max.x = Math.max(max.x, p.x);
    max.y = Math.max(max.y, p.y);
    max.z = Math.max(max.z, p.z);
  }

  return { min, max };
};

export const expand = (box: NavigationBounds3D, radius: number, below: number, above = below): NavigationBounds3D => {
  const { min, max } = box;

  return {
    min: { x: min.x - radius, y: min.y - below, z: min.z - radius },
    max: { x: max.x + radius, y: max.y + above, z: max.z + radius },
  };
};

// Static median BVH shared by baking, bounded projection and blocker edits.
export class BoundsIndex {
  private readonly box: NavigationBounds3D;
  private readonly children: BoundsIndex[] = [];
  private readonly ids: number[] = [];

  public constructor(
    private readonly boxes: readonly NavigationBounds3D[],
    ids = boxes.map((_, i) => i),
  ) {
    this.box = bounds(ids.flatMap(i => [boxes[i]!.min, boxes[i]!.max]));

    if (ids.length <= 8) {
      this.ids = ids;

      return;
    }

    const { min, max } = this.box;
    const axis = max.x - min.x >= max.z - min.z ? 'x' : 'z';
    const center = (i: number): number => boxes[i]!.min[axis] + boxes[i]!.max[axis];
    ids.sort((a, b) => center(a) - center(b));
    const middle = ids.length >> 1;
    this.children.push(new BoundsIndex(boxes, ids.slice(0, middle)), new BoundsIndex(boxes, ids.slice(middle)));
  }

  public visit(box: NavigationBounds3D, fn: (id: number) => void): void {
    if (!overlap(box, this.box)) {
      return;
    }

    for (const id of this.ids) {
      if (overlap(box, this.boxes[id]!)) {
        fn(id);
      }
    }

    for (const child of this.children) {
      child.visit(box, fn);
    }
  }
}

const overlap = (a: NavigationBounds3D, b: NavigationBounds3D): boolean =>
  a.min.x <= b.max.x && a.max.x >= b.min.x && a.min.z <= b.max.z && a.max.z >= b.min.z && a.min.y <= b.max.y && a.max.y >= b.min.y;

/** A convex polygon in the baked mesh. dx and dz are slopes of its height plane. */
export interface NavigationPolygon3D {
  readonly vertices: readonly Vector3Like[];
  readonly center: Vector3Like;
  readonly dx: number;
  readonly dz: number;
}

export const face = (input: readonly Vector3Like[]): NavigationPolygon3D => {
  const vertices = input.map(point);
  const a = vertices[0],
    b = vertices[1],
    c = vertices[2];

  if (!a || !b || !c || Math.abs(cross(a, b, c)) <= epsilon) {
    throw new RangeError('Degenerate navigation face');
  }

  const dx = ((b.y - a.y) * (c.z - a.z) - (c.y - a.y) * (b.z - a.z)) / cross(a, b, c);
  const dz = ((b.x - a.x) * (c.y - a.y) - (c.x - a.x) * (b.y - a.y)) / cross(a, b, c);

  if (cross(a, b, c) < 0) {
    vertices.reverse();
  }

  let center: Vector3Like = a;

  for (const [i, p] of vertices.entries()) {
    const q = vertices[(i + 1) % vertices.length]!;

    if (
      Math.abs(p.y - a.y - dx * (p.x - a.x) - dz * (p.z - a.z)) > epsilon ||
      vertices.some(v => v !== p && v !== q && cross(p, q, v) <= epsilon)
    ) {
      throw new RangeError('Expected a strictly convex planar navigation face');
    }

    center = mix(center, p, 1 / (i + 1));
  }

  return { vertices, center, dx, dz };
};

export const lift = (f: NavigationPolygon3D, p: Vector3Like): Vector3Like => ({
  x: p.x,
  z: p.z,
  y: f.center.y + f.dx * (p.x - f.center.x) + f.dz * (p.z - f.center.z),
});

export const closest = (f: NavigationPolygon3D, p: Vector3Like): Vector3Like => {
  const d = (p.y - lift(f, p).y) / (1 + f.dx * f.dx + f.dz * f.dz);
  const projected = { x: p.x + f.dx * d, y: p.y - d, z: p.z + f.dz * d };
  let best = f.center,
    inside = true;
  const v = f.vertices;

  for (const [i, a] of v.entries()) {
    const b = v[(i + 1) % v.length]!;

    if (cross(a, b, projected) < 0) {
      inside = false;
    }

    const x = b.x - a.x,
      y = b.y - a.y,
      z = b.z - a.z;
    const t = ((p.x - a.x) * x + (p.y - a.y) * y + (p.z - a.z) * z) / (x * x + y * y + z * z);
    const candidate = mix(a, b, Math.max(0, Math.min(1, t)));

    if (distance(p, candidate) < distance(p, best)) {
      best = candidate;
    }
  }

  return inside ? projected : best;
};

// Both faces wind counterclockwise in XZ. A portal requires positive overlap
// of antiparallel edges, with an acceptable vertical delta at BOTH ends.
export const portal = (from: NavigationPolygon3D, to: NavigationPolygon3D, step: number): [Vector3Like, Vector3Like] | null => {
  const { vertices: v } = from;

  for (const [i, a] of v.entries()) {
    const b = v[(i + 1) % v.length]!;
    const x = b.x - a.x,
      z = b.z - a.z,
      len = Math.hypot(x, z);
    const along = (p: Vector3Like): number => ((p.x - a.x) * x + (p.z - a.z) * z) / (len * len);

    for (const [j, c] of to.vertices.entries()) {
      const d = to.vertices[(j + 1) % to.vertices.length]!;

      if (Math.abs(cross(a, b, c)) > epsilon * len || Math.abs(cross(a, b, d)) > epsilon * len) {
        continue;
      }

      const lo = Math.max(0, along(d)),
        hi = Math.min(1, along(c));

      if ((hi - lo) * len <= epsilon) {
        continue;
      }

      const left = mix(a, b, hi),
        right = mix(a, b, lo);

      if ([left, right].every(p => Math.abs(p.y - lift(to, p).y) <= step + epsilon)) {
        return [left, right];
      }
    }
  }

  return null;
};
