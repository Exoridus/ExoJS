import type { Vector3Like as V } from '@codexo/exojs/spatial';

import type { Body } from './Body';
import type { Child, PhysicsCollider3D } from './Collider3D';
import type { Hull } from './geometry';
import { Manifold } from './Manifold';
import { dot, Vec } from './math';
import type { PhysicsBody3D } from './PhysicsBody3D';
import { PolyContact } from './Polyhedron';
import { SurfaceScan } from './Surface3D';
import { seam } from './SurfaceContact';

/** A caller-owned hit. The normal points out of the obstacle. Depth is nonzero only at an initial overlap. */
export interface ShapeHit3D {
  body: PhysicsBody3D;
  collider: PhysicsCollider3D;
  normal: { x: number; y: number; z: number };
  point: { x: number; y: number; z: number };
  fraction: number;
  depth: number;
}

/** Fixed-orientation translation. Each separating plane bounds the earliest possible impact from below. */
export class ShapeCast {
  public readonly bounds = { min: new Vec(), max: new Vec() };
  private readonly _poly = new PolyContact();
  private readonly _m = new Manifold();
  private readonly _scan = new SurfaceScan();
  private readonly _delta = new Vec();
  private _best = Infinity;
  public hit: ShapeHit3D | null = null;
  private _out: ShapeHit3D | undefined;

  public begin(probe: Hull, d: V, out?: ShapeHit3D): void {
    const { min, max } = probe.bounds;
    this.bounds.min.set(min.x + Math.min(0, d.x), min.y + Math.min(0, d.y), min.z + Math.min(0, d.z));
    this.bounds.max.set(max.x + Math.max(0, d.x), max.y + Math.max(0, d.y), max.z + Math.max(0, d.z));
    this._delta.copy(d);
    this.hit = null;
    this._best = Infinity;
    this._out = out;
  }

  public test(probe: Hull, b: Body, c: Body | Child, skipLeaving: boolean): void {
    const origin = probe.colliderPosition,
      poly = this._poly;

    if (c.surface) {
      const scan = this._scan;

      for (const i of scan.candidates(c, this.bounds)) {
        scan.triangle(c, i, origin);
        poly.b.triangle(scan);
        this._advance(probe, b, c, c.surface.inactive[i]!, skipLeaving);
      }
    } else {
      poly.b.read(c, origin);
      this._advance(probe, b, c, 0, skipLeaving);
    }
  }

  private _advance(probe: Hull, b: Body, c: Body | Child, mask: number, skipLeaving: boolean): void {
    const poly = this._poly,
      d = this._delta,
      origin = probe.colliderPosition;
    poly.a.read(probe, origin);
    let fraction = 0;

    for (let iteration = 0; iteration < 48; iteration++) {
      const gap = poly.separate();
      const speed = dot(poly.normal, d);

      if (gap <= 1e-9) {
        if ((skipLeaving && speed <= 1e-10 && gap >= -1e-7) || seam(poly, mask)) {
          return;
        }

        if (fraction === this._best && this.hit && (fraction > 0 || this.hit.depth >= -gap)) {
          return;
        }

        this._best = fraction;
        const m = this._m;
        m.count = 0;
        poly.contacts(origin, m);
        const hit = (this._out ??= { body: b, collider: c.collider, fraction, normal: new Vec(), point: new Vec(), depth: 0 });
        hit.body = b;
        hit.collider = c.collider;
        hit.fraction = fraction;
        hit.normal.x = -m.normal.x;
        hit.normal.y = -m.normal.y;
        hit.normal.z = -m.normal.z;
        hit.depth = Math.max(0, -gap);
        const p = m.points[0]!;
        hit.point.x = p.x;
        hit.point.y = p.y;
        hit.point.z = p.z;
        this.hit = hit;

        return;
      }

      if (speed <= 0) {
        return;
      }

      const step = gap / speed;
      fraction += step;

      if (fraction > 1 + 1e-12 || fraction > this._best) {
        return;
      }

      fraction = Math.min(1, fraction);
      poly.a.center.add(d, step);

      for (let i = 0; i < poly.a.count; i++) {
        poly.a.vertices[i]!.add(d, step);
      }
    }
  }
}
