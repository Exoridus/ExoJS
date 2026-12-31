import type { ParticleBatch } from '#vfx/particles/ParticleStorage';

import type { ParticleCollisionOptions } from './CollideWithPlane';
import { ParticleUpdateModule } from './ParticleUpdateModule';

/** Signed distance to the nearest obstacle surface in simulation units: negative inside, positive outside. */
export type ParticleDistanceFunction = (x: number, y: number) => number;

/** Host-owned signed distances sampled at cell centers, row-major from the top-left of `bounds`. */
export interface ParticleDistanceGrid {
  readonly width: number;
  readonly height: number;
  /** `width * height` signed distances in simulation units. */
  readonly data: ArrayLike<number>;
  readonly bounds: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
}

/** Response options shared by host and device signed-distance collision. */
export interface ParticleDistanceCollisionOptions extends ParticleCollisionOptions {
  /** `'bounce'` (default) reflects inward velocity; `'kill'` also ends the particle's life on contact. */
  readonly response?: 'bounce' | 'kill';
  /** Sphere-tracing samples per particle and step, an integer from 1 through 64. Defaults to 16. */
  readonly iterations?: number;
  /**
   * Feature size of a distance function in simulation units: the gradient spacing and four times the
   * smallest tracing advance. Defaults to 1. A grid always uses its smaller cell extent.
   */
  readonly resolution?: number;
}

/**
 * Visual particle collision against a signed distance field: a JavaScript function or a host grid.
 * Each step traces the segment from `position - velocity * dt` to the integrated position, advancing
 * by the sampled distance minus `radius` (at least a quarter of the resolution), and stops at the
 * first contact. There the particle is moved onto the surface, inward velocity is reflected with
 * `restitution` and tangential velocity reduced by `friction`, exactly like {@link CollideWithPlane};
 * the rest of that step is dropped. The normal is the normalized central-difference gradient; where
 * it vanishes, the reversed motion direction, or `(0, -1)` for a resting particle.
 *
 * Limits: features thinner than a quarter of the resolution can be stepped over; obstacles moving
 * more than their thickness in one step can push particles out of the wrong side; a particle that
 * uses up its iterations stops at the last free sample without colliding. Register this module before
 * modules that change velocity, so the reconstructed segment matches the integrated one. CPU
 * simulation only: functions and host arrays cannot run in shaders, so a system using this module
 * simulates on the CPU on every backend. Device programs use the `distance` field binding.
 */
export class CollideWithDistanceField extends ParticleUpdateModule {
  public readonly distance: ParticleDistanceFunction | ParticleDistanceGrid;
  public restitution: number;
  public friction: number;
  public radius: number;
  public response: 'bounce' | 'kill';
  public readonly iterations: number;
  public readonly resolution: number;

  private readonly _sample: ParticleDistanceFunction;
  private readonly _hit: Hit = { x: 0, y: 0, nx: 0, ny: 0 };

  public constructor(distance: ParticleDistanceFunction | ParticleDistanceGrid, options: ParticleDistanceCollisionOptions = {}) {
    super();
    this.distance = distance;
    this.restitution = options.restitution ?? 0.5;
    this.friction = options.friction ?? 0;
    this.radius = options.radius ?? 0;
    this.response = options.response ?? 'bounce';
    this.iterations = options.iterations ?? 16;

    if (!Number.isInteger(this.iterations) || this.iterations < 1 || this.iterations > 64) {
      throw new RangeError('Distance collision iterations must be an integer from 1 through 64.');
    }

    if (typeof distance === 'function') {
      this.resolution = options.resolution ?? 1;
      this._sample = distance;
    } else {
      this.resolution = Math.min(distance.bounds.width / distance.width, distance.bounds.height / distance.height);
      this._sample = gridSampler(distance);
    }

    if (!Number.isFinite(this.resolution) || this.resolution <= 0) {
      throw new RangeError('Distance collision resolution must be finite and positive.');
    }
  }

  public override apply(particles: ParticleBatch, dt: number): void {
    const restitution = Math.min(1, Math.max(0, this.restitution));
    const tangent = 1 - Math.min(1, Math.max(0, this.friction));
    const hit = this._hit;
    const { x: px, y: py } = particles.position;
    const { x: vx, y: vy } = particles.velocity;

    for (let i = 0; i < particles.count; i++) {
      if (!particles.isAlive(i)) {
        continue;
      }

      const velocityX = vx[i] ?? 0;
      const velocityY = vy[i] ?? 0;
      const contact = this._trace((px[i] ?? 0) - velocityX * dt, (py[i] ?? 0) - velocityY * dt, velocityX * dt, velocityY * dt, hit);

      px[i] = hit.x;
      py[i] = hit.y;

      if (!contact) {
        continue;
      }

      const speed = velocityX * hit.nx + velocityY * hit.ny;

      if (speed < 0) {
        vx[i] = (velocityX - hit.nx * speed) * tangent - hit.nx * speed * restitution;
        vy[i] = (velocityY - hit.ny * speed) * tangent - hit.ny * speed * restitution;
        particles.reportCollision?.(i, hit.nx, hit.ny);

        if (this.response === 'kill') {
          particles.timing.elapsed[i] = particles.timing.lifetime[i] ?? 0;
        }
      }
    }
  }

  /** Sphere-traces one step; on contact `out` holds the surface point and normal, otherwise the last free sample. */
  private _trace(startX: number, startY: number, dx: number, dy: number, out: Hit): boolean {
    const sample = this._sample;
    const radius = Math.max(0, this.radius);
    const h = this.resolution;
    const length = Math.hypot(dx, dy);
    const dirX = length > 0 ? dx / length : 0;
    const dirY = length > 0 ? dy / length : 0;
    let t = 0;

    for (let iteration = 0; iteration < this.iterations; iteration++) {
      out.x = startX + dirX * t;
      out.y = startY + dirY * t;
      const depth = sample(out.x, out.y) - radius;

      if (depth <= 0) {
        contactNormal(sample, out.x, out.y, h, length > 0 ? -dirX : 0, length > 0 ? -dirY : -1, out);
        out.x -= out.nx * depth;
        out.y -= out.ny * depth;

        return true;
      }

      if (t >= length) {
        break;
      }

      t = Math.min(t + Math.max(depth, h / 4), length);
    }

    return false;
  }
}

interface Hit {
  x: number;
  y: number;
  nx: number;
  ny: number;
}

/** Normalized central-difference gradient; the fallback direction where it vanishes. */
const contactNormal = (
  sample: ParticleDistanceFunction,
  x: number,
  y: number,
  h: number,
  fallbackX: number,
  fallbackY: number,
  out: Hit,
): void => {
  const nx = sample(x + h, y) - sample(x - h, y);
  const ny = sample(x, y + h) - sample(x, y - h);
  const norm = Math.hypot(nx, ny);
  const valid = norm > 1e-9 * h;

  out.nx = valid ? nx / norm : fallbackX;
  out.ny = valid ? ny / norm : fallbackY;
};

/** Bilinear interpolation of cell-centered samples; outside the bounds, the distance to them. */
const gridSampler = ({ width, height, data, bounds }: ParticleDistanceGrid): ParticleDistanceFunction => {
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width < 1 ||
    height < 1 ||
    data.length !== width * height ||
    !(bounds.width > 0 && bounds.height > 0)
  ) {
    throw new RangeError('Distance grids require positive integer dimensions, one value per cell and positive bounds.');
  }

  const value = (column: number, row: number): number =>
    data[Math.min(Math.max(row, 0), height - 1) * width + Math.min(Math.max(column, 0), width - 1)] ?? 0;

  const inside = (x: number, y: number): number => {
    const u = ((x - bounds.x) / bounds.width) * width - 0.5;
    const v = ((y - bounds.y) / bounds.height) * height - 0.5;
    const column = Math.floor(u);
    const row = Math.floor(v);
    const fx = u - column;
    const fy = v - row;
    const top = value(column, row) + (value(column + 1, row) - value(column, row)) * fx;
    const bottom = value(column, row + 1) + (value(column + 1, row + 1) - value(column, row + 1)) * fx;

    return top + (bottom - top) * fy;
  };

  // Outside the grid: a lower bound from the gap to it and the edge sample, as on the device.
  return (x, y) => {
    const edgeX = Math.min(Math.max(x, bounds.x), bounds.x + bounds.width);
    const edgeY = Math.min(Math.max(y, bounds.y), bounds.y + bounds.height);
    const gap = Math.hypot(x - edgeX, y - edgeY);
    const edge = inside(edgeX, edgeY);

    return gap > 0 ? Math.max(gap, edge - gap) : edge;
  };
};
