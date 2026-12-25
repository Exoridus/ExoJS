import type { Vector3Like as V } from '@codexo/exojs/spatial';

import type { ConvexPairCache, SatOptions } from './ConvexSat';
import type { Hull } from './geometry';
import { Manifold } from './Manifold';
import { clamp, dot, squared, Vec } from './math';
import { PolyContact } from './Polyhedron';
import { SurfaceContacts } from './SurfaceContact';

const polygon = (): Vec[] => Array.from({ length: 10 }, () => new Vec());

const closest = (a: V, u: V, h: number, b: V, v: V, k: number, p: Vec, q: Vec): void => {
  const d = p.sub(b, a);
  const x = dot(d, u),
    y = dot(d, v),
    c = dot(u, v),
    cross = q.cross(u, v),
    det = dot(cross, cross);
  // 1 - dot(u,v)^2 loses the crossing of long almost parallel shafts.
  let s = det > 0 ? clamp(dot(d.cross(d, v), cross) / det, h) : 0;
  const t = clamp(s * c - y, k);
  s = clamp(x + t * c, h);
  p.copy(a).add(u, s);
  q.copy(b).add(v, t);
};

/** Specialized primitive intersection with reusable clipping and segment scratch. */
export class Collision extends Manifold {
  private readonly _d = new Vec();
  private readonly _u = new Vec();
  private readonly _v = new Vec();
  private readonly _p = new Vec();
  private readonly _q = new Vec();
  private readonly _axis = new Vec();
  private readonly _polygon = polygon();
  private readonly _clipped = polygon();
  private readonly _cuts = new Float64Array(8);
  private readonly _start = new Float64Array(3);
  private readonly _dir = new Float64Array(3);
  private _depth = Infinity;
  public surface?: SurfaceContacts;
  private _feature = 0;
  private _poly?: PolyContact;

  public test(a: Hull, b: Hull, cache?: ConvexPairCache, options?: SatOptions): boolean {
    this.count = 0;

    if (a.surface || b.surface) {
      if (a.surface && b.surface) {
        return false;
      }

      return (this.surface ??= new SurfaceContacts()).collide(a, b);
    }

    if (a.convex || b.convex) {
      (this._poly ??= new PolyContact()).collide(a, b, this, cache, options);
    } else if (a.box && b.box) {
      this._boxes(a, b);
    } else if (a.box) {
      this._boxRound(a, b);
    } else if (b.box) {
      this._boxRound(b, a);
      this.normal.scale(-1);
    } else {
      this._round(a, b);
    }

    return this.count > 0;
  }

  private _round(a: Hull, b: Hull): void {
    const p = this._p,
      q = this._q,
      n = this.normal;
    const u = a.axes[1],
      v = b.axes[1],
      r = a.radius + b.radius;
    const x = a.colliderPosition,
      y = b.colliderPosition;

    if (a.half || b.half) {
      closest(x, u, a.half, y, v, b.half, p, q);
    } else {
      p.copy(x);
      q.copy(y);
    }

    const distance = Math.sqrt(squared(p, q));

    if (distance > 1e-12) {
      n.sub(q, p).scale(1 / distance);
    } else {
      n.cross(u, v);

      if (dot(n, n) < 1e-16) {
        n.copy(a.axes[0]);
      } else {
        n.normalize();
      }
    }

    if (a.half && b.half && Math.abs(dot(u, v)) > 1 - 1e-12) {
      const d = dot(this._d.sub(y, x), u);
      const min = Math.max(-a.half, d - b.half),
        max = Math.min(a.half, d + b.half);

      if (max - min > 1e-6) {
        for (let i = 0; i < 2; i++) {
          p.copy(x).add(u, i ? min : max);
          q.copy(y).add(v, clamp(dot(this._d.sub(p, y), v), b.half));
          const depth = r - Math.sqrt(squared(p, q));

          if (depth >= 0) {
            if (depth < r) {
              n.sub(q, p).normalize();
            }

            this.point(depth)
              .copy(p)
              .add(n, a.radius - depth * 0.5);
          }
        }

        if (this.count) {
          return;
        }

        closest(x, u, a.half, y, v, b.half, p, q);
      }
    }

    if (distance <= r) {
      this.point(r - distance)
        .copy(p)
        .add(n, a.radius - (r - distance) * 0.5);
    }
  }

  // Squared segment-to-box distance is piecewise quadratic. At each slab
  // crossing the set of clamped coordinates changes. Solve each piece exactly.
  private _boxRound(a: Hull, b: Hull): void {
    const d = this._d.sub(b.colliderPosition, a.colliderPosition);
    const x = this._start,
      v = this._dir,
      t = this._cuts,
      h = b.half;
    let count = 2;
    let pointDistance = 0;
    t[0] = -h;
    t[1] = h;

    for (let i = 0; i < 3; i++) {
      const axis = a.axes[i]!,
        e = a.extent[i]!;
      const p = dot(d, axis),
        s = h ? dot(b.axes[1], axis) : 0;
      x[i] = p;
      v[i] = s;

      if (!h) {
        pointDistance += Math.max(0, Math.abs(p) - e) ** 2;
      } else if (s !== 0) {
        for (let j = -1; j <= 1; j += 2) {
          const cut = (e * j - p) / s;

          if (Math.abs(cut) >= h) {
            continue;
          }

          let k = count++;

          while (k && t[k - 1]! > cut) {
            t[k] = t[k - 1]!;
            k--;
          }

          t[k] = cut;
        }
      }
    }

    if (h) {
      this._closestPiece(a, b, count);
    } else {
      this._shaftContact(a, b, pointDistance, 0, 0);
    }
  }

  private _closestPiece(a: Hull, b: Hull, count: number): void {
    const x = this._start,
      v = this._dir,
      t = this._cuts;
    let best = Infinity,
      lo = 0,
      hi = 0;

    for (let i = 1; i < count; i++) {
      const l = t[i - 1]!,
        r = t[i]!,
        mid = (l + r) * 0.5;
      let vv = 0,
        pv = 0;

      for (let j = 0; j < 3; j++) {
        const p = x[j]!,
          s = Math.abs(v[j]!) < 1e-14 ? 0 : v[j]!,
          e = a.extent[j]!,
          value = p + s * mid;

        if (Math.abs(value) > e) {
          vv += s * s;
          pv += s * (p - Math.sign(value) * e);
        }
      }

      const at = vv ? Math.max(l, Math.min(r, -pv / vv)) : l;
      let dist = 0;

      for (let j = 0; j < 3; j++) {
        dist += Math.max(0, Math.abs(x[j]! + v[j]! * at) - a.extent[j]!) ** 2;
      }

      if (dist < best) {
        best = dist;
        lo = at;
        hi = vv ? at : r;
      } else if (dist === best && !vv) {
        hi = r;
      }
    }

    this._shaftContact(a, b, best, lo, hi);
  }

  private _shaftContact(a: Hull, b: Hull, best: number, lo: number, hi: number): void {
    const h = b.half,
      x = this._start,
      v = this._dir;

    if (best > b.radius * b.radius) {
      return;
    }

    const n = this.normal;
    let depth = b.radius - Math.sqrt(best);

    if (best > 1e-24) {
      n.set(0, 0, 0);

      for (let j = 0; j < 3; j++) {
        const value = x[j]! + v[j]! * lo;
        n.add(a.axes[j]!, value - clamp(value, a.extent[j]!));
      }

      n.normalize();
    } else {
      // The shaft intersects the box. Find the shallowest escape direction
      // of the box extruded by the segment, including edge/shaft axes.
      this._depth = Infinity;

      for (let i = 0; i < 3; i++) {
        this._sat(a, b, a.axes[i]!, i);

        if (h) {
          this._sat(a, b, this._axis.cross(a.axes[i]!, b.axes[1]), 3 + i);
        }
      }

      depth = this._depth;
      const slope = dot(n, b.axes[1]);

      if (Math.abs(slope) > 1e-9) {
        lo = hi = slope > 0 ? -h : h;
      }
    }

    this.point(depth)
      .copy(b.colliderPosition)
      .add(b.axes[1], lo)
      .add(n, depth * 0.5 - b.radius);

    if (hi === lo && h && best > 1e-24) {
      this._secondTip(a, b, lo);
    }

    if (hi - lo > 1e-6) {
      this.point(depth)
        .copy(b.colliderPosition)
        .add(b.axes[1], hi)
        .add(n, depth * 0.5 - b.radius);
    }
  }

  // A small residual angular velocity must not turn a flat capsule
  // into a one-point rocker. Check the other tip against the same face.
  private _secondTip(a: Hull, b: Hull, lo: number): void {
    const at = lo > 0 ? -b.half : b.half;
    const axis = b.axes[1];

    if (Math.abs(at - lo) < 1e-7 || Math.abs(dot(axis, this.normal)) > 0.05) {
      return;
    }

    const delta = this._u.set(0, 0, 0);

    for (let i = 0; i < 3; i++) {
      const x = this._start[i]! + at * this._dir[i]!;
      delta.add(a.axes[i]!, x - clamp(x, a.extent[i]!));
    }

    const distance = Math.sqrt(dot(delta, delta));

    if (distance > b.radius || dot(this.normal, delta) < distance * 0.99999) {
      return;
    }

    this.point(b.radius - distance)
      .copy(b.colliderPosition)
      .add(axis, at)
      .add(this.normal, -0.5 * (distance + b.radius));
  }

  private _sat(a: Hull, b: Hull, n: Vec, feature: number): boolean {
    if (n === this._axis) {
      const len = dot(n, n);

      if (len < 1e-20) {
        return true;
      }

      n.scale(1 / Math.sqrt(len));
    }

    const s = dot(n, this._d);
    const depth = a.project(n) + b.project(n) - Math.abs(s);

    if (depth < 0) {
      return false;
    }

    // Favor coherent face patches over a nearly tied edge axis.
    const bias = feature >= 6 && this._feature < 6 ? Math.min(a.reach, b.reach) * 1e-4 : 0;

    if (depth + bias < this._depth) {
      this._depth = depth;
      this._feature = feature;
      this.normal.copy(n).scale(s < 0 ? -1 : 1);
    }

    return true;
  }

  private _boxes(a: Hull, b: Hull): void {
    this._d.sub(b.colliderPosition, a.colliderPosition);
    this._depth = Infinity;

    for (let i = 0; i < 3; i++) {
      if (!this._sat(a, b, a.axes[i]!, i) || !this._sat(a, b, b.axes[i]!, 3 + i)) {
        return;
      }
    }

    for (let i = 0; i < 3; i++) {
      for (let j = 0; j < 3; j++) {
        if (!this._sat(a, b, this._axis.cross(a.axes[i]!, b.axes[j]!), 6 + 3 * i + j)) {
          return;
        }
      }
    }

    const f = this._feature;

    if (f < 3) {
      this._face(a, b, f, this.normal);
    } else if (f < 6) {
      this._face(b, a, f - 3, this._axis.copy(this.normal).scale(-1));
    } else {
      const i = Math.floor((f - 6) / 3),
        j = f % 3;
      this._support(a, i, 1, this._u);
      this._support(b, j, -1, this._v);
      closest(this._u, a.axes[i]!, a.extent[i]!, this._v, b.axes[j]!, b.extent[j]!, this._p, this._q);
      this.point(this._depth).copy(this._p).add(this._q).scale(0.5);
    }
  }

  private _support(a: Hull, skip: number, sign: number, p: Vec): void {
    p.copy(a.colliderPosition);

    for (let i = 0; i < 3; i++) {
      if (i !== skip) {
        p.add(a.axes[i]!, sign * (dot(a.axes[i]!, this.normal) < 0 ? -1 : 1) * a.extent[i]!);
      }
    }
  }

  private _face(a: Hull, b: Hull, i: number, n: V): void {
    let j = 0;

    for (let k = 1; k < 3; k++) {
      if (Math.abs(dot(n, b.axes[k]!)) > Math.abs(dot(n, b.axes[j]!))) {
        j = k;
      }
    }

    const center = this._p
      .sub(b.colliderPosition, a.colliderPosition)
      .add(b.axes[j]!, dot(n, b.axes[j]!) > 0 ? -b.extent[j]! : b.extent[j]!);
    const u = (j + 1) % 3,
      v = (j + 2) % 3;
    let poly = this._polygon,
      next = this._clipped,
      count = 4;

    for (let k = 0; k < 4; k++) {
      poly[k]!.copy(center)
        .add(b.axes[u]!, k < 2 ? b.extent[u]! : -b.extent[u]!)
        .add(b.axes[v]!, k === 0 || k === 3 ? b.extent[v]! : -b.extent[v]!);
    }

    for (let side = 0; side < 4 && count; side++) {
      const axis = (i + 1 + (side >> 1)) % 3,
        s = side % 2 ? 1 : -1,
        e = a.extent[axis]!,
        dir = a.axes[axis]!;
      let out = 0;
      let prev = poly[count - 1]!,
        d = dot(prev, dir) * s - e;

      for (let k = 0; k < count; k++) {
        const p = poly[k]!,
          f = dot(p, dir) * s - e;

        if ((d < 0 && f > 0) || (d > 0 && f < 0)) {
          next[out++]!.sub(p, prev)
            .scale(d / (d - f))
            .add(prev);
        }

        if (f <= 0) {
          next[out++]!.copy(p);
        }

        prev = p;
        d = f;
      }

      const swap = poly;
      poly = next;
      next = swap;
      count = out;
    }

    for (let k = 0; k < count; k++) {
      const p = poly[k]!,
        depth = a.extent[i]! - dot(n, p);

      if (depth >= -1e-10) {
        this.point(Math.max(0, depth))
          .copy(p)
          .add(n, depth * 0.5)
          .add(a.colliderPosition);
      }
    }

    this._reduce(n);
  }

  private _reduce(n: V): void {
    // Preserve the deepest vertex and remove the smallest area ears.
    while (this.count > 4) {
      let deepest = 0,
        remove = 0,
        min = Infinity;

      for (let k = 1; k < this.count; k++) {
        if (this.depths[k]! > this.depths[deepest]!) {
          deepest = k;
        }
      }

      for (let k = 0; k < this.count; k++) {
        if (k === deepest) {
          continue;
        }

        const left = this._u.sub(this.points[(k + this.count - 1) % this.count]!, this.points[k]!);
        const right = this._v.sub(this.points[(k + 1) % this.count]!, this.points[k]!);
        const area = Math.abs(dot(this._q.cross(left, right), n));

        if (area < min) {
          min = area;
          remove = k;
        }
      }

      this.count--;

      for (let k = remove; k < this.count; k++) {
        this.points[k]!.copy(this.points[k + 1]!);
        this.depths[k] = this.depths[k + 1]!;
      }
    }
  }
}
