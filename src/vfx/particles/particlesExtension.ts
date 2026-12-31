import type { Extension, RendererBinding } from '#core/extensions/Extension';

import { ParticleSystem } from './ParticleSystem';
import { createParticleRenderer, defaultParticleBatchSize } from '#vfx/particles/renderers/createParticleRenderer';

const buildParticlesRendererBinding = (batchSize: number): RendererBinding => ({
  targets: [ParticleSystem],
  create: backend => createParticleRenderer(backend, batchSize),
});

/** Options for {@link createParticlesExtension}. */
export interface ParticlesExtensionOptions {
  /**
   * Particles the WebGL2 renderer's instance buffer is pre-sized for.
   * Defaults to 8192. Must be a positive integer: a negative, fractional or
   * non-finite value throws when the extension is created.
   *
   * This is a starting allocation, not a limit: a system with more live
   * particles grows the buffer instead of dropping the surplus, so raise it
   * only to avoid the initial growth steps for a known-large system.
   */
  readonly batchSize?: number;
}

/**
 * Particles extension descriptor with the default renderer configuration.
 *
 * Not needed for ordinary use: {@link ParticleSystem} brings its renderers
 * itself and every application creates them on first draw. Listing this
 * descriptor only creates them eagerly at construction.
 */
export const particlesExtension: Extension = Object.freeze({
  id: '@codexo/exojs/vfx',
  renderers: [buildParticlesRendererBinding(defaultParticleBatchSize)],
});

/**
 * Create a Particles extension with custom renderer configuration, overriding
 * the renderers {@link ParticleSystem} would otherwise create on first draw.
 * Returns an application-local descriptor - safe to pass to one
 * `Application` only.
 *
 * @example
 * ```ts
 * const ext = createParticlesExtension({ batchSize: 4096 });
 * const app = new Application({ extensions: [ext] });
 * ```
 */
export const createParticlesExtension = (options: ParticlesExtensionOptions = {}): Extension => {
  const batchSize = options.batchSize ?? defaultParticleBatchSize;

  if (!Number.isInteger(batchSize) || batchSize < 1) {
    throw new Error('createParticlesExtension: batchSize must be a positive integer.');
  }

  return {
    id: '@codexo/exojs/vfx',
    renderers: [buildParticlesRendererBinding(batchSize)],
  };
};
