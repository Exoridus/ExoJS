import type { RendererBinding } from '#core/extensions/Extension';
import type { Matrix } from '#math/Matrix';
import type { RenderPlanBuilder } from '#rendering/plan/RenderPlanBuilder';
import { Drawable } from '#rendering/Drawable';
import type { Texture } from '#rendering/texture/Texture';

import { ParticleSystem } from './ParticleSystem';
import type { ParticleRenderMode } from '#vfx/particles/renderModes/ParticleRenderMode';
import { QuadParticles } from '#vfx/particles/renderModes/QuadParticles';

/** Independent presentation of a borrowed population; native resources and transforms remain explicit. */
export interface ParticleRenderOutputOptions {
  /** Owned by this output. Omission borrows the source's render mode. */
  readonly render?: ParticleRenderMode;
  /**
   * Borrowed presentation texture; omission follows the source's texture. The output reuses
   * source quad dimensions and normalized atlas UVs, including its flipY choice. Supply a
   * texture authored with the same atlas layout and orientation; no independent UV remap runs.
   */
  readonly texture?: Texture;
  /** Source simulation transform by default; node uses this output's native world transform. */
  readonly transform?: 'source' | 'node';
}

/**
 * Another native draw of the same particle population. No particles, simulation clock,
 * device allocator or field state are duplicated. Scene order and blend mode belong to
 * this drawable; the source remains responsible for update and population lifetime.
 * Destroying an output never destroys its source or texture. Destroying the source
 * suppresses all dependent outputs. GPU outputs must accept the population's existing
 * instance or trail layout; a different material does not imply a different simulation.
 * Texture overrides change sampled content, while frame geometry and UVs remain source-owned.
 */
export class ParticleRenderOutput extends Drawable {
  public static override readonly rendererBinding: RendererBinding = {
    targets: [ParticleRenderOutput],
    // Registry resolution uses only the constructor; the prototype requests the existing canonical renderer.
    create: backend => backend.rendererRegistry.resolve(ParticleSystem.prototype),
  };

  public readonly particleSystem: ParticleSystem;
  private readonly _renderMode: ParticleRenderMode | null;
  private readonly _texture: Texture | null;
  private readonly _sourceTransform: boolean;

  public constructor(source: ParticleSystem, options: ParticleRenderOutputOptions = {}) {
    super();
    const mode = options.render ?? source.renderMode;

    if (source.destroyed) {
      throw new Error('ParticleRenderOutput requires a live source.');
    }

    if (source.populationOwnership === 'device') {
      const history = source.renderMode.gpuTrail;
      const requested = mode.gpuTrail;

      if (!(mode instanceof QuadParticles) && requested === null) {
        throw new Error('Device particle outputs require the native quad or GPU ribbon layout.');
      }

      if (
        requested !== null &&
        (requested.points !== history?.points ||
          requested.width !== history.width ||
          requested.interval !== history.interval ||
          requested.detach !== history.detach)
      ) {
        throw new Error('GPU trail outputs share the history and geometry configuration of their source.');
      }
    }

    this.particleSystem = source;
    this._renderMode = options.render === source.renderMode ? null : (options.render ?? null);
    this._texture = options.texture ?? null;
    this._sourceTransform = options.transform !== 'node';
    this.cullable = false;
  }

  public get renderMode(): ParticleRenderMode {
    return this._renderMode ?? this.particleSystem.renderMode;
  }

  public get texture(): Texture {
    return this._texture ?? this.particleSystem.texture;
  }

  public get slotUpperBound(): number {
    return this.particleSystem.destroyed ? 0 : this.particleSystem.slotUpperBound;
  }

  public getParticleTransform(): Matrix {
    return this._sourceTransform ? this.particleSystem.getParticleTransform() : this.getWorldTransform();
  }

  public override collect(builder: RenderPlanBuilder, seq?: number): void {
    if (this.particleSystem.destroyed) {
      return;
    }

    this.particleSystem.prepareParticleBackend(builder.backend);
    this.particleSystem.gpuAdaptation?.observe(builder.cullRect, this, false);
    super.collect(builder, seq);
  }

  public override destroy(): void {
    if (this.destroyed) {
      return;
    }

    this._renderMode?.destroy();
    super.destroy();
  }
}
