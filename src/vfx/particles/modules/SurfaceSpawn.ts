import { SceneNode } from '#core/SceneNode';
import { Matrix } from '#math/Matrix';
import { Random } from '#math/Random';

import type { ParticleEmitter } from '#vfx/particles/ParticleStorage';
import { type ParticleSurfaceSource, ParticleSurfaceTriangles } from '#vfx/particles/sampling/particleSurface';

import { ParticleSpawnModule } from './ParticleSpawnModule';

/** Options for {@link SurfaceSpawn}. */
export interface SurfaceSpawnOptions {
  /** Seed of the module's own sample stream. Default 0. */
  readonly seed?: number;
}

/**
 * Places the particles another spawner emits on a triangle surface, such as a core `Mesh` or the
 * skinned mesh of a skeleton slot. Triangles are chosen in proportion to their area and sampled with
 * uniform barycentric coordinates, from a seeded stream: the same seed and emission sequence give the
 * same positions. The wrapped spawner decides counts and every other property; its position, if
 * any, is added as a surface-local offset.
 *
 * The surface is re-read once per step: an animated or skinned mesh is followed with one comparison
 * per vertex and index, and its area table is rebuilt only after a change. When the source is a scene
 * node, positions and velocities are surface-local and mapped through its world transform, like
 * {@link AttachedSpawn}. Surfaces are limited to 65,536 triangles. Area-less surfaces emit nothing.
 * Host simulation only; device programs use `emitGpu({ fromSurface: true })`.
 */
export class SurfaceSpawn extends ParticleSpawnModule {
  public readonly source: ParticleSurfaceSource;
  public readonly spawner: ParticleSpawnModule;

  private readonly _triangles = new ParticleSurfaceTriangles();
  private readonly _matrix = new Matrix();
  private readonly _point = { x: 0, y: 0 };
  private _random: Random;
  private readonly _seed: number;

  public constructor(source: ParticleSurfaceSource, spawner: ParticleSpawnModule, options: SurfaceSpawnOptions = {}) {
    super();
    this.source = source;
    this.spawner = spawner;
    this._seed = options.seed ?? 0;
    this._random = new Random(this._seed);
  }

  public override apply(emitter: ParticleEmitter, dt: number): void {
    this._emit(emitter, dt, false);
  }

  public override _trigger(emitter: ParticleEmitter): void {
    this._emit(emitter, 0, true);
  }

  /** Restart the sample stream from the seed. */
  public reset(): this {
    this._random = new Random(this._seed);

    return this;
  }

  private _emit(emitter: ParticleEmitter, dt: number, immediate: boolean): void {
    const system = emitter.particleSystem;
    const triangles = this._triangles;

    triangles.update(this.source);

    if (system === undefined || triangles.area === 0) {
      return;
    }

    const node = this.source instanceof SceneNode ? this.source : null;
    const matrix = this._matrix;

    if (node === null) {
      matrix.copy(Matrix.identity);
    } else if (!system._sourceTransform(node, matrix)) {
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
    const point = this._point;

    for (const slot of slots) {
      triangles.sample(this._random, point);
      const x = (storage.posX[slot] ?? 0) + point.x;
      const y = (storage.posY[slot] ?? 0) + point.y;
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
