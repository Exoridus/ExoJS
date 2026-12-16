import type { Vector3Like } from '@codexo/exojs/spatial';

import type { PhysicsCollider3D } from './Collider3D';
import type { Aabb3D, Hull } from './geometry';
import { clamp, dot, scalar, validate, Vec } from './math';
import type { PhysicsBody3D } from './PhysicsBody3D';
import { SurfaceRay } from './SurfaceContact';

/** Caller-owned world-space point and unit normal. Distance is in meters regardless of input direction length. */
export interface RayHit3D {
  readonly body: PhysicsBody3D;
  readonly collider: PhysicsCollider3D;
  readonly point: Vector3Like;
  readonly normal: Vector3Like;
  readonly distance: number;
}

export class RayQuery {
  public readonly bounds = { min: new Vec(), max: new Vec() };
  public readonly normal = new Vec();
  public readonly direction = new Vec();
  private _surface?: SurfaceRay;
  private _max = 0;
  private readonly _origin = new Vec();
  private readonly _p = new Vec();
  private readonly _q = new Vec();

  public set(origin: Vector3Like, direction: Vector3Like, max: number): void {
    this._max = scalar(max, 0);
    validate(origin);
    validate(direction);
    const length = scalar(Math.sqrt(dot(direction, direction)), 1e-15, 2e12);
    this._origin.copy(origin);
    this.direction.copy(direction).scale(1 / length);
    const end = this._p.copy(origin).add(this.direction, max);
    this.bounds.min.set(Math.min(end.x, origin.x), Math.min(end.y, origin.y), Math.min(end.z, origin.z));
    this.bounds.max.set(Math.max(end.x, origin.x), Math.max(end.y, origin.y), Math.max(end.z, origin.z));
  }

  /** Cull oblique rays against the three branch slabs before visiting leaves. */
  public crosses({ min, max }: Aabb3D): boolean {
    const o = this._origin,
      d = this.direction;
    let low = 0,
      high = Infinity;

    if (d.x !== 0) {
      const a = (min.x - o.x) / d.x,
        b = (max.x - o.x) / d.x;
      low = Math.max(low, Math.min(a, b));
      high = Math.min(high, Math.max(a, b));
    }

    if (d.y !== 0) {
      const a = (min.y - o.y) / d.y,
        b = (max.y - o.y) / d.y;
      low = Math.max(low, Math.min(a, b));
      high = Math.min(high, Math.max(a, b));
    }

    if (d.z !== 0) {
      const a = (min.z - o.z) / d.z,
        b = (max.z - o.z) / d.z;
      low = Math.max(low, Math.min(a, b));
      high = Math.min(high, Math.max(a, b));
    }

    return low <= high;
  }

  private _convex(shape: NonNullable<Hull['convex']>, b: Hull): number {
    const d = this.direction,
      n = this.normal,
      p = this._p;
    let enter = 0,
      exit = Infinity;

    for (const face of shape.faces) {
      const axis = this._q.rotate(face.normal, b.colliderRotation);
      const delta = dot(face.normal, shape.vertices[face.indices[0]!]!) - dot(axis, p);
      const v = dot(axis, d);

      if (v === 0) {
        if (delta < 0) {
          return Infinity;
        }

        continue;
      }

      const t = delta / v;

      if (v < 0) {
        if (t > enter) {
          enter = t;
          n.copy(axis);
        }
      } else {
        exit = Math.min(exit, t);
      }

      if (exit < enter) {
        return Infinity;
      }
    }

    return enter;
  }

  public intersect(b: Hull): number {
    const d = this.direction,
      n = this.normal,
      p = this._p.sub(this._origin, b.colliderPosition);
    n.copy(d).scale(-1);

    if (b.surface) {
      return (this._surface ??= new SurfaceRay()).intersect(b, this._origin, d, this._max, n);
    }

    if (b.convex) {
      return this._convex(b.convex, b);
    }

    if (b.box) {
      let enter = 0,
        exit = Infinity;

      for (let i = 0; i < 3; i++) {
        const a = b.axes[i]!,
          x = dot(a, p),
          v = dot(a, d),
          e = b.extent[i]!;

        if (v === 0) {
          if (Math.abs(x) > e) {
            return Infinity;
          }

          continue;
        }

        const s = v > 0 ? 1 : -1,
          t = (-s * e - x) / v;

        if (t > enter) {
          enter = t;
          n.copy(a).scale(-s);
        }

        exit = Math.min(exit, (s * e - x) / v);

        if (exit < enter) {
          return Infinity;
        }
      }

      return enter;
    }

    return this._round(b);
  }

  private _round(b: Hull): number {
    const d = this.direction,
      p = this._p,
      n = this.normal;
    const axis = b.axes[1],
      h = b.half,
      r2 = b.radius * b.radius;
    const y = dot(axis, p),
      v = dot(axis, d),
      q = this._q.copy(p).add(axis, -clamp(y, h));

    if (dot(q, q) <= r2) {
      return 0;
    }

    let best = Infinity;

    if (h) {
      q.copy(p).add(axis, -y);
      const a = dot(n.copy(d).add(axis, -v), n),
        k = dot(q, n);
      const mid = a > 0 ? -k / a : 0;
      q.add(n, mid);
      const disc = r2 - dot(q, q);

      if (a > 0 && disc >= 0) {
        const t = mid - Math.sqrt(disc / a);

        if (t >= 0 && Math.abs(y + t * v) <= h) {
          best = t;
        }
      }
    }

    for (let sign = -1; sign <= 1; sign += 2) {
      q.copy(p).add(axis, sign * h);
      const t = -dot(q, d);

      if (t >= 0) {
        q.add(d, t);
        const delta = r2 - dot(q, q);

        if (delta >= 0) {
          best = Math.min(best, Math.max(0, t - Math.sqrt(delta)));
        }
      }

      if (!h) {
        break;
      }
    }

    if (Number.isFinite(best)) {
      n.copy(p)
        .add(d, best)
        .add(axis, -clamp(y + v * best, h))
        .normalize();
    }

    return best;
  }
}
