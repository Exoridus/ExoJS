import type { PointLike } from '@codexo/exojs/math';

import { type ClothGrid, range } from './ClothGrid';

interface SpatialCenter extends PointLike {
  readonly z: number;
}

/** A one-way world-space obstacle. Its center is borrowed and sampled on each fixed tick. */
export interface ClothObstacle<P> {
  readonly center: P;
  readonly radius: number;
}

/** Relative segment against a translating circle or sphere. Project on the entry tangent half-space. */
export class ClothContact {
  private _x;
  private _y;
  private _z;
  private _dx = 0;
  private _dy = 0;
  private _dz = 0;
  private readonly _planes;
  private readonly _radius;
  private readonly _center;

  public constructor(
    obstacle: ClothObstacle<PointLike | SpatialCenter>,
    private readonly _spatial: boolean,
    size: number,
  ) {
    this._planes = new Float64Array(size * 3);
    this._radius = range(obstacle.radius, 1e-6, 1e6);
    this._center = obstacle.center;
    this._x = range(this._center.x);
    this._y = range(this._center.y);
    this._z = _spatial ? range((this._center as SpatialCenter).z) : 0;
  }

  public sample(): void {
    this._dx = range(this._center.x) - this._x;
    this._dy = range(this._center.y) - this._y;
    this._dz = this._spatial ? range((this._center as SpatialCenter).z) - this._z : 0;
  }

  public commit(): void {
    this._x += this._dx;
    this._y += this._dy;
    this._z += this._dz;
  }

  public solve(grid: ClothGrid, step: number, count: number, first: boolean): number {
    const planes = this._planes;

    if (first) {
      planes.fill(0);
    }

    const { x, y, z, weights } = grid;
    const r = this._radius;
    const ox = this._x + (step * this._dx) / count,
      oy = this._y + (step * this._dy) / count,
      oz = this._z + (step * this._dz) / count;
    const cx = this._x + ((step + 1) * this._dx) / count,
      cy = this._y + ((step + 1) * this._dy) / count,
      cz = this._z + ((step + 1) * this._dz) / count;
    let peak = 0;

    for (let i = 0; i < weights.length; i++) {
      if (weights[i] === 0) {
        continue;
      }

      const ax = x.before[i]! - ox,
        ay = y.before[i]! - oy,
        az = z ? z.before[i]! - oz : 0;
      const bx = x.p[i]! - cx,
        by = y.p[i]! - cy,
        bz = z ? z.p[i]! - cz : 0;
      const distance2 = ax * ax + ay * ay + az * az;
      const j = i * 3;
      let nx = planes[j]!,
        ny = planes[j + 1]!,
        nz = planes[j + 2]!;

      // Later structural sweeps may otherwise move a particle behind the obstacle again.
      if (nx === 0 && ny === 0 && nz === 0) {
        const dx = bx - ax,
          dy = by - ay,
          dz = bz - az;
        const length2 = dx * dx + dy * dy + dz * dz;
        const approach = -(ax * dx + ay * dy + az * dz);
        const closest = length2 ? Math.min(1, Math.max(0, approach / length2)) : 0;
        const px = ax + closest * dx,
          py = ay + closest * dy,
          pz = az + closest * dz;

        if (px * px + py * py + pz * pz >= r * r) {
          continue;
        }

        // Solve around the closest approach to avoid cancellation for fast, small obstacles.

        nx = ax;
        ny = ay;
        nz = az;

        if (distance2 > r * r && length2 > 0) {
          const t = approach / length2;
          const u = ax + t * dx,
            v = ay + t * dy,
            w = az + t * dz;
          const back = Math.sqrt(Math.max(0, (r * r - u * u - v * v - w * w) / length2));
          nx = u - back * dx;
          ny = v - back * dy;
          nz = w - back * dz;
        }

        const length = Math.sqrt(nx * nx + ny * ny + nz * nz);

        if (length > 0) {
          nx /= length;
          ny /= length;
          nz /= length;
        } else {
          nx = 1;
        }

        planes[j] = nx;
        planes[j + 1] = ny;
        planes[j + 2] = nz;
      }

      const correction = r - (bx * nx + by * ny + bz * nz);

      if (correction > 0) {
        x.p[i]! += correction * nx;
        y.p[i]! += correction * ny;

        if (z) {
          z.p[i]! += correction * nz;
        }

        // Exclude initial overlap recovery from the velocity reconstruction.
        const recovery = Math.min(correction, Math.max(0, r - Math.sqrt(distance2)));
        x.before[i]! += recovery * nx;
        y.before[i]! += recovery * ny;

        if (z) {
          z.before[i]! += recovery * nz;
        }

        peak = Math.max(peak, correction);
      }
    }

    return peak;
  }
}
