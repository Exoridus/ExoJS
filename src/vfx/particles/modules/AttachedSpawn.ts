import type { SceneNode } from '#core/SceneNode';
import { Matrix } from '#math/Matrix';

import type { ParticleEmitter } from '#vfx/particles/ParticleStorage';

import { ParticleSpawnModule } from './ParticleSpawnModule';

/**
 * Samples a borrowed SceneNode or BoneSocket transform for an owned spawner.
 * Positions and velocities are source-local; scale and rotation remain in target simulation units.
 * World-space targets retain emitted particles when the source moves, rotates or is reparented.
 */
export class AttachedSpawn extends ParticleSpawnModule {
  public readonly source: SceneNode;
  public readonly spawner: ParticleSpawnModule;
  private readonly _matrix = new Matrix();

  public constructor(source: SceneNode, spawner: ParticleSpawnModule) {
    super();
    this.source = source;
    this.spawner = spawner;
  }

  public override apply(emitter: ParticleEmitter, dt: number): void {
    this._emit(emitter, dt, false);
  }

  public override _trigger(emitter: ParticleEmitter): void {
    this._emit(emitter, 0, true);
  }

  private _emit(emitter: ParticleEmitter, dt: number, immediate: boolean): void {
    const system = emitter.particleSystem;

    if (system?._sourceTransform(this.source, this._matrix) !== true) {
      return;
    }

    const generation = system._particleGeneration;
    const previous = system._beginSpawnRecording();
    let slots: readonly number[];

    try {
      if (immediate && this.spawner._trigger !== undefined) {
        this.spawner._trigger(emitter);
      } else {
        this.spawner.apply(emitter, dt);
      }
    } finally {
      slots = system._endSpawnRecording(previous);
    }

    if (generation !== system._particleGeneration || system.destroyed) {
      return;
    }

    const storage = system._storage;
    const matrix = this._matrix;

    for (const slot of slots) {
      const x = storage.posX[slot] ?? 0;
      const y = storage.posY[slot] ?? 0;
      const vx = storage.velX[slot] ?? 0;
      const vy = storage.velY[slot] ?? 0;

      storage.posX[slot] = x * matrix.a + y * matrix.b + matrix.x;
      storage.posY[slot] = x * matrix.c + y * matrix.d + matrix.y;
      storage.velX[slot] = vx * matrix.a + vy * matrix.b;
      storage.velY[slot] = vx * matrix.c + vy * matrix.d;
    }
  }

  public override destroy(): void {
    this.spawner.destroy();
    this._matrix.destroy();
  }
}
