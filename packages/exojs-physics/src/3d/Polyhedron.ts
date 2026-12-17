import type { Vector3Like as V } from '@codexo/exojs/spatial';

import { convexMetadata } from './ConvexHull3D';
import { collideConvexHulls } from './ConvexManifold';
import { type ConvexPairCache, ConvexSatScratch, fillBoxMeta, type SatOptions } from './ConvexSat';
import type { Hull } from './geometry';
import type { Manifold } from './Manifold';
import { dot, squared, Vec } from './math';

const boxFaces = [
  [0, 4, 6, 2],
  [1, 3, 7, 5],
  [0, 1, 5, 4],
  [2, 6, 7, 3],
  [0, 2, 3, 1],
  [4, 5, 7, 6],
];
const boxEdges = [0, 1, 2, 3, 4, 5, 6, 7, 0, 2, 1, 3, 4, 6, 5, 7, 0, 4, 1, 5, 2, 6, 3, 7];
const triangleEdges = [0, 1, 1, 2, 2, 0],
  front = [0, 1, 2],
  back = [0, 2, 1];
const shaft = [0, 1];
const take = (array: Vec[], i: number): Vec => (array[i] ??= new Vec());

/** Scratch coordinates relative to the first collider. A capsule is a segment plus a ball. */
export class Polyhedron {
  public readonly vertices: Vec[] = [];
  public readonly normals: Vec[] = [];
  public readonly faces: Array<readonly number[]> = [];
  public edges: readonly number[] = [];
  public count = 0;
  public radius = -0;
  public low = -0;
  public high = -0;
  public min = 0;
  public max = 0;
  public readonly center = new Vec();

  public read(h: Hull, origin: V): void {
    const c = this.center.sub(h.colliderPosition, origin);
    const s = h.convex;
    this.radius = h.radius;

    if (s) {
      this.count = s.vertices.length;
      this.edges = s.edges;
      this.faces.length = s.faces.length;

      for (let i = 0; i < this.count; i++) {
        take(this.vertices, i).rotate(s.vertices[i]!, h.colliderRotation).add(c);
      }

      for (let i = 0; i < this.faces.length; i++) {
        const face = s.faces[i]!;
        this.faces[i] = face.indices;
        take(this.normals, i).rotate(face.normal, h.colliderRotation);
      }
    } else if (h.box) {
      this.count = 8;
      this.edges = boxEdges;
      this.faces.length = 6;

      for (let i = 0; i < 8; i++) {
        const p = take(this.vertices, i).copy(c);

        for (let j = 0; j < 3; j++) {
          p.add(h.axes[j]!, i & (1 << j) ? h.extent[j]! : -h.extent[j]!);
        }
      }

      for (let i = 0; i < 6; i++) {
        this.faces[i] = boxFaces[i]!;
        take(this.normals, i)
          .copy(h.axes[i >> 1]!)
          .scale(i & 1 ? 1 : -1);
      }
    } else {
      this.count = h.half ? 2 : 1;
      this.edges = shaft;
      this.faces.length = 0;
      take(this.vertices, 0).copy(c).add(h.axes[1], -h.half);
      take(this.vertices, 1).copy(c).add(h.axes[1], h.half);
    }
  }

  public triangle({ a, b, c }: { a: V; b: V; c: V }): void {
    this.count = 3;
    this.radius = 0;
    this.edges = triangleEdges;
    this.faces.length = 2;
    this.faces[0] = front;
    this.faces[1] = back;
    take(this.vertices, 0).copy(a);
    take(this.vertices, 1).copy(b);
    take(this.vertices, 2).copy(c);
    const x = take(this.normals, 0).sub(b, a),
      y = take(this.normals, 1).sub(c, a);
    x.cross(x, y).normalize();
    y.copy(x).scale(-1);
    this.center
      .copy(a)
      .add(b)
      .add(c)
      .scale(1 / 3);
  }

  public project(axis: V): void {
    let low = Infinity,
      high = -Infinity;

    for (let i = 0; i < this.count; i++) {
      const t = dot(this.vertices[i]!, axis);

      if (t < low) {
        low = t;
        this.min = i;
      }

      if (t > high) {
        high = t;
        this.max = i;
      }
    }

    this.low = low - this.radius;
    this.high = high + this.radius;
  }

  public face(n: V, sign: number): number {
    let k = -1,
      alignment = -Infinity;

    for (let i = 0; i < this.faces.length; i++) {
      const d = sign * dot(n, this.normals[i]!);

      if (d > alignment) {
        alignment = d;
        k = i;
      }
    }

    return k;
  }
}

const unit = (x: number): number => Math.max(0, Math.min(1, x));

/** SAT face normals and edge cross products, plus rounded vertex and edge Voronoi axes. */
export class PolyContact {
  public readonly a = new Polyhedron();
  public readonly b = new Polyhedron();
  public readonly normal = new Vec();
  public gap = -Infinity;
  private readonly _axis = new Vec();
  private readonly _u = new Vec();
  private readonly _v = new Vec();
  private readonly _d = new Vec();
  private readonly _n = new Vec();
  private _in: Vec[] = [];
  private _out: Vec[] = [];
  private readonly _selected: number[] = [];
  private _sat?: ConvexSatScratch;

  private _test(n: Vec): void {
    const l = dot(n, n);

    if (!(l > 1e-30)) {
      return;
    }

    n.scale(1 / Math.sqrt(l));
    const { a, b } = this;
    a.project(n);
    b.project(n);
    const ab = b.low - a.high,
      ba = a.low - b.high;
    const gap = Math.max(ab, ba);

    if (gap > this.gap + 1e-12 || (gap > 0 && this.gap <= 0)) {
      this.gap = gap;
      this.normal.copy(n).scale(ab >= ba ? 1 : -1);
    }
  }

  private _rounded(a: Polyhedron, b: Polyhedron): void {
    for (let i = 0; i < a.count; i++) {
      const p = a.vertices[i]!;

      for (let j = 0; j < b.count; j++) {
        this._test(this._axis.sub(p, b.vertices[j]!));
      }

      for (let j = 0; j < b.edges.length; j += 2) {
        const q = b.vertices[b.edges[j]!]!;
        const u = this._v.sub(b.vertices[b.edges[j + 1]!]!, q),
          l = dot(u, u);

        if (l > 0) {
          const d = this._axis.sub(p, q);
          this._test(d.add(u, -unit(dot(d, u) / l)));
        }
      }
    }
  }

  // An edge pair can bound the Minkowski difference only on opposite
  // supports. The two edge projections bound the true gap from above.
  private _rejectEdge(axis: Vec, i: number, j: number): boolean {
    const { a, b } = this;
    const p = a.vertices[a.edges[i]!]!,
      q = b.vertices[b.edges[j]!]!;
    const x = dot(axis, this._d.sub(p, a.center)),
      y = dot(axis, this._d.sub(q, b.center));

    if (x * y > 0) {
      return true;
    }

    const d = dot(axis, this._d.sub(q, p)) * (x < 0 ? -1 : 1);

    return d <= 0 && d * d >= this.gap * this.gap * dot(axis, axis);
  }

  public separate(early = false): number {
    const { a, b } = this;
    this.gap = -Infinity;

    for (let i = 0; i < a.faces.length; i++) {
      this._test(this._axis.copy(a.normals[i]!));
    }

    for (let i = 0; i < b.faces.length; i++) {
      this._test(this._axis.copy(b.normals[i]!));
    }

    if (early && this.gap > 0) {
      return this.gap;
    }

    for (let i = 0; i < a.edges.length; i += 2) {
      const u = this._u.sub(a.vertices[a.edges[i + 1]!]!, a.vertices[a.edges[i]!]!);

      for (let j = 0; j < b.edges.length; j += 2) {
        const v = this._v.sub(b.vertices[b.edges[j + 1]!]!, b.vertices[b.edges[j]!]!);
        const axis = this._axis.cross(u, v);

        if (early && b.count !== 3 && !a.radius && !b.radius && this._rejectEdge(axis, i, j)) {
          continue;
        }

        this._test(axis);

        if (early && this.gap > 0) {
          return this.gap;
        }
      }
    }

    if (a.radius || b.radius) {
      this._rounded(a, b);
      this._rounded(b, a);
    }

    if (this.gap === -Infinity) {
      this._test(this._axis.set(1, 0, 0));
      this._test(this._axis.set(0, 1, 0));
      this._test(this._axis.set(0, 0, 1));
    }

    return this.gap;
  }

  public collide(a: Hull, b: Hull, m: Manifold, cache?: ConvexPairCache, options?: SatOptions): void {
    if ((a.convex || a.box) && (b.convex || b.box)) {
      const scratch = (this._sat ??= new ConvexSatScratch());
      const metaA = a.convex ? convexMetadata(a.convex) : fillBoxMeta(scratch.boxMetaA, a.extent[0]!, a.extent[1]!, a.extent[2]!);
      const metaB = b.convex ? convexMetadata(b.convex) : fillBoxMeta(scratch.boxMetaB, b.extent[0]!, b.extent[1]!, b.extent[2]!);
      collideConvexHulls(metaA, a, metaB, b, scratch, m, options, cache);
      this.gap = scratch.separation;
      this.normal.set(scratch.normalWorldX, scratch.normalWorldY, scratch.normalWorldZ);

      return;
    }

    const origin = a.colliderPosition;
    this.a.read(a, origin);
    this.b.read(b, origin);

    if (this.separate(true) > 0) {
      return;
    }

    this.contacts(origin, m);
  }

  public contacts(origin: V, m: Manifold): void {
    const { a, b, normal: n } = this;
    m.normal.copy(n);
    a.project(n);
    b.project(n);
    const i = a.face(n, 1),
      j = b.face(n, -1);

    if (i >= 0 && dot(a.normals[i]!, n) > 1 - 1e-10) {
      this._clip(a, i, b, j, n, origin, m);
    } else if (j >= 0 && dot(b.normals[j]!, n) < -1 + 1e-10) {
      this._clip(b, j, a, i, this._n.copy(n).scale(-1), origin, m);
    }

    if (!m.count) {
      this._edge(origin, m);
    }
  }

  private _clip(ref: Polyhedron, i: number, inc: Polyhedron, j: number, n: V, origin: V, m: Manifold): void {
    const face = ref.faces[i]!,
      other = inc.faces[j];
    let size = other?.length ?? inc.count;

    for (let k = 0; k < size; k++) {
      take(this._in, k)
        .copy(inc.vertices[other ? other[k]! : k]!)
        .add(n, -inc.radius);
    }

    for (let k = 0; k < face.length && size; k++) {
      const x = ref.vertices[face[k]!]!,
        y = ref.vertices[face[(k + 1) % face.length]!]!;
      const axis = this._axis.cross(this._u.sub(y, x), n);
      let p = this._in[size - 1]!,
        d = dot(axis, this._d.sub(p, x)),
        count = 0;

      for (let t = 0; t < size; t++) {
        const q = this._in[t]!,
          e = dot(axis, this._d.sub(q, x));

        if ((d < 0 && e > 0) || (d > 0 && e < 0)) {
          take(this._out, count++)
            .sub(q, p)
            .scale(d / (d - e))
            .add(p);
        }

        if (e <= 0) {
          take(this._out, count++).copy(q);
        }

        p = q;
        d = e;
      }

      const tmp = this._in;
      this._in = this._out;
      this._out = tmp;
      size = count;
    }

    this._reduce(size, dot(n, ref.vertices[face[0]!]!), n, origin, m);
  }

  private _reduce(size: number, plane: number, n: V, origin: V, m: Manifold): void {
    // Select the deepest witness, then spread the remaining points across the contact patch.
    for (let k = 0; k < 4; k++) {
      let priority = -Infinity;
      let best = -Infinity,
        index = -1;

      for (let t = 0; t < size; t++) {
        const p = this._in[t]!;
        const depth = plane - dot(n, p);

        if (depth < -1e-10) {
          continue;
        }

        let score = k ? Infinity : depth;

        for (let l = 0; l < k; l++) {
          score = Math.min(score, squared(p, this._in[this._selected[l]!]!));
        }

        // Order near-ties in a fixed oblique direction. Otherwise the deepest
        // corner alternates under tiny tilts and invalidates the warm cache.
        const tie = p.x + 0.5 * p.y + 0.25 * p.z;
        const tolerance = k ? Math.max(best, 0) * 0.001 : 0.0005;

        if (score > best + tolerance || (score > 0 && Math.abs(score - best) <= tolerance && tie > priority)) {
          priority = tie;
          index = t;
          best = score;
        }
      }

      if (index < 0 || (k && best < 1e-18)) {
        break;
      }

      this._selected[k] = index;
      const p = this._in[index]!,
        depth = Math.max(0, plane - dot(n, p));
      m.point(depth)
        .copy(p)
        .add(n, 0.5 * depth)
        .add(origin);
    }
  }

  private _edge(origin: V, m: Manifold): void {
    const { a, b, normal: n } = this;
    let best = Infinity;
    const point = m.point(-this.gap);

    // Closest witnesses on support edges. Include endpoints for vertex contacts.
    for (let i = -2; i < a.edges.length; i += 2) {
      const p = a.vertices[i < 0 ? a.max : a.edges[i]!]!,
        p1 = a.vertices[i < 0 ? a.max : a.edges[i + 1]!]!;

      if (Math.min(dot(p, n), dot(p1, n)) < a.high - a.radius - 1e-8) {
        continue;
      }

      const u = this._u.sub(p1, p),
        aa = dot(u, u);

      for (let j = -2; j < b.edges.length; j += 2) {
        const q = b.vertices[j < 0 ? b.min : b.edges[j]!]!,
          q1 = b.vertices[j < 0 ? b.min : b.edges[j + 1]!]!;

        if (Math.max(dot(q, n), dot(q1, n)) > b.low + b.radius + 1e-8) {
          continue;
        }

        const v = this._v.sub(q1, q),
          bb = dot(v, v),
          ab = dot(u, v),
          d = this._d.sub(q, p),
          du = dot(d, u),
          dv = dot(d, v);
        const cross = this._axis.cross(u, v),
          det = dot(cross, cross);
        let s = det > 0 ? unit(dot(this._n.cross(d, v), cross) / det) : 0;
        const t = bb ? unit((s * ab - dv) / bb) : 0;
        s = aa ? unit((du + t * ab) / aa) : 0;
        d.add(v, t).add(u, -s);
        const score = dot(d, d);

        if (score < best) {
          best = score;
          point
            .copy(p)
            .add(u, s)
            .add(d, 0.5)
            .add(n, 0.5 * (a.radius - b.radius))
            .add(origin);
        }
      }
    }
  }
}
