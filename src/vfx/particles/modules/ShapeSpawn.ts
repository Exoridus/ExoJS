import type { ParticleEmitter } from '#vfx/particles/ParticleStorage';
import type { ParticleShape } from '#vfx/particles/sampling/ParticleShape';

import { ParticleSpawnModule } from './ParticleSpawnModule';

/** Initial values and a bounded reveal for {@link ShapeSpawn}. */
export interface ShapeSpawnOptions {
  readonly lifetime?: number;
  readonly scale?: number;
  /** Fraction of the shape released, in [0, 1]. Default 1. Decreasing it does not remove existing particles. */
  readonly progress?: number;
  /** Boundary order; defaults to shape index, which preserves a correspondence's identity. */
  readonly order?: 'index' | 'x' | 'y';
  /** Maximum accepted emissions in one apply call. Default shape.count. */
  readonly maxPerUpdate?: number;
}

/**
 * Emits every source sample once, preserving its color and assigning its sample index
 * as the stable particle seed. Pair it with a {@link MorphToShape} using the same
 * {@link ShapeCorrespondence.source}. A partial capacity resumes next update; it
 * never overwrites live particles or allocates an unbounded pending queue.
 *
 * Increase progress to move a dissolve boundary through the shape. reset() rearms
 * emission but deliberately leaves already emitted particles owned by the system.
 */
export class ShapeSpawn extends ParticleSpawnModule {
  public readonly shape: ParticleShape;
  public lifetime: number;
  public scale: number;
  public progress: number;
  public readonly maxPerUpdate: number;

  private readonly _order: Uint32Array;
  private _cursor = 0;

  public constructor(shape: ParticleShape, options: ShapeSpawnOptions = {}) {
    super();
    this.shape = shape;
    this.lifetime = options.lifetime ?? 5;
    this.scale = options.scale ?? 1;
    this.progress = options.progress ?? 1;
    this.maxPerUpdate = options.maxPerUpdate ?? shape.count;

    if (!Number.isSafeInteger(this.maxPerUpdate) || this.maxPerUpdate < 0) {
      throw new RangeError('ShapeSpawn: maxPerUpdate must be a nonnegative integer.');
    }

    this._order = Uint32Array.from({ length: shape.count }, (_, index) => index);

    if (options.order === 'x') {
      this._order.sort((a, b) => shape.getX(a) - shape.getX(b) || a - b);
    } else if (options.order === 'y') {
      this._order.sort((a, b) => shape.getY(a) - shape.getY(b) || a - b);
    }
  }

  /** Number accepted by the emitter since construction or reset. */
  public get emittedCount(): number {
    return this._cursor;
  }

  public reset(): void {
    this._cursor = 0;
  }

  public override apply(emitter: ParticleEmitter, _dt: number): void {
    const fraction = Number.isFinite(this.progress) ? Math.min(1, Math.max(0, this.progress)) : 0;
    const end = Math.min(Math.floor(fraction * this.shape.count), this._cursor + this.maxPerUpdate);

    while (this._cursor < end) {
      const particle = emitter.emit();

      if (particle === null) {
        return;
      }

      const index = this._order[this._cursor] ?? 0;

      particle.position.set(this.shape.getX(index), this.shape.getY(index));
      particle.color = this.shape.getColor(index);
      particle.seed = index;
      particle.lifetime = this.lifetime;
      particle.scale.set(this.scale, this.scale);
      this._cursor++;
    }
  }
}
