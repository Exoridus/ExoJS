import type { Vector3Like as V } from '@codexo/exojs/spatial';

import { convexMetadata } from './ConvexHull3D';
import { ConvexSatScratch, writeRotationMatrix } from './ConvexSat';
import { collideConvexTriangleLocal } from './ConvexTriangle';
import type { Hull } from './geometry';
import { Manifold } from './Manifold';
import { dot, squared, Vec } from './math';
import { PolyContact } from './Polyhedron';
import { SurfaceScan } from './Surface3D';

/** Discard lateral witnesses supported only by a shared flat edge or an interior vertex. */
export const seam = (poly: PolyContact, mask: number): boolean => {
  if (!mask || Math.abs(dot(poly.normal, poly.b.normals[0]!)) > 1 - 1e-10) {
    return false;
  }

  const p = poly.b.vertices,
    n = poly.normal;

  for (let i = 0; i < 3; i++) {
    if (!(mask & (1 << i))) {
      continue;
    }

    const x = dot(p[i]!, n),
      y = dot(p[(i + 1) % 3]!, n),
      z = dot(p[(i + 2) % 3]!, n);

    if (Math.abs(x - y) < 1e-9 && x < z - 1e-10) {
      return true;
    }

    if (mask & (1 << ((i + 1) % 3)) && y < x && y < z) {
      return true;
    }
  }

  return false;
};

export class SurfaceContacts {
  private readonly _scan = new SurfaceScan();
  private readonly _poly = new PolyContact();
  private readonly _tmp = new Manifold();
  private _sat?: ConvexSatScratch;
  public readonly patches: Manifold[] = [];
  public count = 0;

  public collide(a: Hull, b: Hull): boolean {
    const flip = !!a.surface;
    const surface = flip ? a : b,
      solid = flip ? b : a,
      origin = solid.colliderPosition;
    const scan = this._scan;
    this.count = 0;

    if (solid.convex) {
      const meta = convexMetadata(solid.convex);
      const scratch = (this._sat ??= new ConvexSatScratch());
      writeRotationMatrix(solid.colliderRotation, scratch.f, 0);

      for (const i of scan.candidates(surface, solid.bounds)) {
        scan.triangle(surface, i, origin);
        const m = this._tmp;
        m.count = 0;

        if (
          !collideConvexTriangleLocal(
            meta,
            origin,
            solid.colliderRotation,
            scan.a,
            scan.b,
            scan.c,
            surface.surface!.inactive[i]!,
            scratch,
            m,
            true,
          )
        ) {
          continue;
        }

        if (flip) {
          m.normal.scale(-1);
        }

        this._merge(m, i);
      }

      return this.count > 0;
    }

    const poly = this._poly;
    poly.a.read(solid, origin);

    for (const i of scan.candidates(surface, solid.bounds)) {
      scan.triangle(surface, i, origin);
      poly.b.triangle(scan);

      if (poly.separate(true) > 0 || seam(poly, surface.surface!.inactive[i]!)) {
        continue;
      }

      const m = this._tmp;
      m.count = 0;
      poly.contacts(origin, m);

      if (flip) {
        m.normal.scale(-1);
      }

      this._merge(m, i);
    }

    return this.count > 0;
  }

  private _merge(m: Manifold, triangle: number): void {
    let j = 0;

    while (j < this.count && dot(this.patches[j]!.normal, m.normal) < 1 - 1e-8) {
      j++;
    }

    const p = (this.patches[j] ??= new Manifold());

    if (j === this.count) {
      this.count++;
      p.normal.copy(m.normal);
      p.count = 0;
    }

    for (let i = 0; i < m.count; i++) {
      this._insert(p, m.points[i]!, m.depths[i]!, triangle);
    }
  }

  // Prefer a wide support patch to a cluster of points from the first cell.
  private _insert(p: Manifold, v: V, depth: number, triangle: number): void {
    let nearest = Infinity,
      replace = 0,
      low = Infinity;

    for (let k = 0; k < p.count; k++) {
      const d = squared(v, p.points[k]!);

      if (d < 1e-16) {
        return;
      }

      nearest = Math.min(nearest, d);

      if (p.count === 4) {
        for (let j = k + 1; j < 4; j++) {
          const dist = squared(p.points[k]!, p.points[j]!);

          if (dist < low) {
            low = dist;
            replace = p.depths[k]! < p.depths[j]! ? k : j;
          }
        }
      }
    }

    if (p.count < 4) {
      p.point(depth, triangle).copy(v);
    } else if (nearest > low || depth > p.depths[replace]! + 1e-5) {
      p.points[replace]!.copy(v);
      p.depths[replace] = depth;
      p.triangles[replace] = triangle;
    }
  }
}

export class SurfaceRay {
  private readonly _scan = new SurfaceScan();
  private readonly _edge = new Vec();
  private readonly _edge2 = new Vec();
  private readonly _axis = new Vec();
  private readonly _relative = new Vec();
  private readonly _p = new Vec();

  public intersect(h: Hull, origin: V, d: V, max: number, normal: Vec): number {
    const scan = this._scan;
    // Transform the segment's world bounds into surface space.
    const end = this._p.copy(origin).add(d, max);
    const min = scan.a.set(Math.min(origin.x, end.x), Math.min(origin.y, end.y), Math.min(origin.z, end.z));
    const high = scan.b.set(Math.max(origin.x, end.x), Math.max(origin.y, end.y), Math.max(origin.z, end.z));
    let best = Infinity;

    for (const index of scan.candidates(h, { min, max: high })) {
      scan.triangle(h, index, origin);
      const a = scan.a,
        u = this._edge.sub(scan.b, a),
        v = this._edge2.sub(scan.c, a),
        n = this._axis.cross(u, v);
      const denom = dot(n, d);

      if (denom === 0) {
        continue;
      }

      const t = dot(n, a) / denom;

      if (t < 0 || t > max || t >= best) {
        continue;
      }

      const p = this._relative.copy(d).scale(t).add(a, -1);
      const area = dot(n, n);
      const x = dot(this._p.cross(p, v), n) / area,
        y = dot(this._p.cross(u, p), n) / area;

      if (x < -1e-10 || y < -1e-10 || x + y > 1 + 1e-10) {
        continue;
      }

      best = t;
      normal.copy(n).scale((denom > 0 ? -1 : 1) / Math.sqrt(area));
    }

    return best;
  }
}
