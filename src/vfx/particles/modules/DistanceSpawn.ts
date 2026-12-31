import { Color } from '#core/Color';
import { Vector } from '#math/Vector';

import type { ParticleEmitter } from '#vfx/particles/ParticleStorage';

import { fillParticle, type ParticleSpawnFields } from './spawnFields';
import { ParticleSpawnModule } from './ParticleSpawnModule';

export interface DistanceSpawnConfig extends ParticleSpawnFields {
  /** Observed emission point in simulation coordinates. Mutate its coordinates before each update. */
  readonly source: Readonly<Pick<Vector, 'x' | 'y'>>;
  /** Distance between emissions, in simulation units. */
  readonly spacing: number;
  /** Per-update attempt bound. Excess samples are dropped without a future backlog. Defaults to 4096. */
  readonly maxPerUpdate?: number;
  /** Larger movements break continuity and emit no bridge. Defaults to infinity. */
  readonly teleportDistance?: number;
}

/**
 * Emits uniformly along observed movement segments and carries fractional distance across frames.
 * The first observation establishes the origin; `reset()` deliberately breaks a trail after teleporting.
 * Configured positions are offsets from each sampled point. Long-frame work and capacity overflow are bounded.
 * Segment interpolation is linear; curved attachment motion requires sufficiently frequent observations.
 */
export class DistanceSpawn extends ParticleSpawnModule {
  public readonly config: DistanceSpawnConfig;
  public dropped = 0;
  private readonly _vector = new Vector();
  private readonly _color = new Color();
  private _x = 0;
  private _y = 0;
  private _remainder = 0;
  private _initialized = false;

  public constructor(config: DistanceSpawnConfig) {
    super();
    this.config = config;

    if (
      !Number.isFinite(config.spacing) ||
      config.spacing <= 0 ||
      !Number.isSafeInteger(config.maxPerUpdate ?? 4096) ||
      (config.maxPerUpdate ?? 4096) < 0 ||
      !((config.teleportDistance ?? Infinity) > 0)
    ) {
      throw new RangeError('DistanceSpawn requires positive spacing/teleportDistance and a non-negative integer maxPerUpdate.');
    }
  }

  public reset(): this {
    this._initialized = false;
    this._remainder = 0;

    return this;
  }

  public override apply(emitter: ParticleEmitter, _dt: number): void {
    const config = this.config;
    const { x, y } = config.source;

    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      this.reset();

      return;
    }

    const fromX = this._x;
    const fromY = this._y;

    this._x = x;
    this._y = y;

    if (!this._initialized) {
      this._initialized = true;

      return;
    }

    const length = Math.hypot(x - fromX, y - fromY);

    if (length === 0) {
      return;
    }

    if (!Number.isFinite(length) || length > (config.teleportDistance ?? Infinity)) {
      this._remainder = 0;

      return;
    }

    const spacing = config.spacing;
    const start = spacing - this._remainder;
    const count = length < start ? 0 : Math.floor((length - start) / spacing) + 1;
    const attempts = Math.min(count, config.maxPerUpdate ?? 4096);

    const residue = length % spacing;

    this._remainder = residue >= start ? residue - start : residue + this._remainder;
    this.dropped = Math.min(Number.MAX_SAFE_INTEGER, this.dropped + count - attempts);

    for (let i = 0; i < attempts; i++) {
      const particle = emitter.emit();

      if (particle === null) {
        this.dropped = Math.min(Number.MAX_SAFE_INTEGER, this.dropped + attempts - i);

        break;
      }

      const t = Math.min(1, (start + i * spacing) / length);

      fillParticle(particle, config, this._vector, this._color);
      particle.position.set(particle.position.x + fromX + (x - fromX) * t, particle.position.y + fromY + (y - fromY) * t);
    }
  }
}
