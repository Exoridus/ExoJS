import type { ParticleEvent, ParticleEventTrigger } from '#vfx/particles/events/ParticleEvent';
import { ParticleEventModule } from '#vfx/particles/events/ParticleEventModule';
import type { ParticleEmitter } from '#vfx/particles/ParticleStorage';
import type { ParticleSystem } from '#vfx/particles/ParticleSystem';

import type { ParticleSpawnModule } from './ParticleSpawnModule';

/** Attribute composition for a child burst; positions are offsets in a shared simulation space. */
export interface ParticleInheritance {
  readonly position?: boolean;
  /** Adds this multiple of the parent's velocity. */
  readonly velocity?: number;
  readonly rotation?: boolean;
  readonly scale?: boolean;
  readonly color?: 'replace' | 'multiply';
  readonly lifetime?: 'original' | 'remaining';
  readonly seed?: boolean;
}

/** Selects the event that spawns particles, the properties they inherit and the maximum number to emit. */
export interface SpawnOnEventOptions {
  readonly trigger: ParticleEventTrigger;
  readonly inherit?: ParticleInheritance;
  /** Bound on successful child emissions through the supplied emitter for each event. Defaults to the target capacity. */
  readonly maxParticles?: number;
}

/**
 * Bounded CPU sub-emission with parent attribute inheritance. The target is borrowed; the spawner is owned.
 * Source and target must use the same simulation coordinates. Use world-space systems for independent attachments.
 * Custom spawners must emit through the supplied emitter to preserve the bound and lifecycle guards.
 * The target starts children on its next update. A self-target cannot recursively simulate newborn children in this step.
 */
export class SpawnOnEvent extends ParticleEventModule {
  public readonly targetSystem: ParticleSystem;
  public readonly spawner: ParticleSpawnModule;
  public readonly inherit: ParticleInheritance;
  public readonly maxParticles: number;
  private _destroyed = false;

  public constructor(targetSystem: ParticleSystem, spawner: ParticleSpawnModule, options: SpawnOnEventOptions) {
    super(options.trigger);
    this.targetSystem = targetSystem;
    this.spawner = spawner;
    this.inherit = { ...options.inherit };
    this.maxParticles = options.maxParticles ?? targetSystem.capacity;

    if (!Number.isSafeInteger(this.maxParticles) || this.maxParticles < 0) {
      throw new RangeError('Sub-emitter maxParticles must be a non-negative integer.');
    }
  }

  public override onEvent(_system: ParticleSystem, event: ParticleEvent): void {
    const target = this.targetSystem;

    if (this._destroyed || target.destroyed) {
      return;
    }

    const previous = target._beginSpawnRecording();
    const generation = target._particleGeneration;
    let remaining = this.maxParticles;
    const bounded: ParticleEmitter = {
      particleSystem: target,
      emit: () => {
        if (remaining <= 0 || this._isUnavailable() || generation !== target._particleGeneration) {
          return null;
        }

        const writer = target.emit();

        if (writer !== null) {
          remaining--;
        }

        return writer;
      },
    };
    let slots: readonly number[];

    try {
      if (this.spawner._trigger !== undefined) {
        this.spawner._trigger(bounded);
      } else {
        this.spawner.apply(bounded, 0);
      }
    } finally {
      slots = target._endSpawnRecording(previous);
    }

    if (this._isUnavailable() || generation !== target._particleGeneration) {
      return;
    }

    this._inherit(slots, event);
  }

  private _inherit(slots: readonly number[], event: ParticleEvent): void {
    const storage = this.targetSystem._storage;
    const inherit = this.inherit;

    for (const slot of slots) {
      if (inherit.position !== false) {
        storage.posX[slot] = (storage.posX[slot] ?? 0) + event.x;
        storage.posY[slot] = (storage.posY[slot] ?? 0) + event.y;
      }

      if (inherit.velocity !== undefined) {
        storage.velX[slot] = (storage.velX[slot] ?? 0) + event.velocityX * inherit.velocity;
        storage.velY[slot] = (storage.velY[slot] ?? 0) + event.velocityY * inherit.velocity;
      }

      if (inherit.rotation === true) {
        storage.rotations[slot] = (storage.rotations[slot] ?? 0) + event.rotation;
      }

      if (inherit.scale === true) {
        storage.scaleX[slot] = (storage.scaleX[slot] ?? 0) * event.scaleX;
        storage.scaleY[slot] = (storage.scaleY[slot] ?? 0) * event.scaleY;
      }

      if (inherit.color === 'replace') {
        storage.color[slot] = event.color;
      } else if (inherit.color === 'multiply') {
        const child = storage.color[slot] ?? 0;
        let packed = 0;

        for (let shift = 0; shift < 32; shift += 8) {
          packed |= Math.round((((child >>> shift) & 255) * ((event.color >>> shift) & 255)) / 255) << shift;
        }

        storage.color[slot] = packed >>> 0;
      }

      if (inherit.lifetime !== undefined) {
        storage.lifetime[slot] = inherit.lifetime === 'original' ? event.lifetime : Math.max(0, event.lifetime - event.elapsed);
      }

      if (inherit.seed === true) {
        storage.seed[slot] = event.seed;
      }

      storage.eventDepth[slot] = Math.min(65535, event.depth + 1);
    }
  }

  private _isUnavailable(): boolean {
    return this._destroyed || this.targetSystem.destroyed;
  }

  public override destroy(): void {
    if (!this._destroyed) {
      this._destroyed = true;
      this.spawner.destroy();
    }
  }
}
