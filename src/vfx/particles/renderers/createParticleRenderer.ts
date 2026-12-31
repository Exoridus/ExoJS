import type { Renderer } from '#rendering/Renderer';
import type { RenderBackend } from '#rendering/RenderBackend';
import { RenderBackendType } from '#rendering/RenderBackendType';

import type { ParticleSystem } from '#vfx/particles/ParticleSystem';

import { WebGl2ParticleRenderer } from './WebGl2ParticleRenderer';
import { WebGpuParticleRenderer } from './WebGpuParticleRenderer';

/** Instance-buffer particles the WebGL2 renderer starts with when nothing configures it. */
export const defaultParticleBatchSize = 8192;

/** The particle renderer for `backend`, shared by every {@link ParticleSystem} that backend draws. @internal */
export const createParticleRenderer = (backend: RenderBackend, batchSize: number): Renderer<RenderBackend, ParticleSystem> => {
  if (backend.backendType === RenderBackendType.WebGl2) {
    return new WebGl2ParticleRenderer(batchSize);
  }

  if (backend.backendType === RenderBackendType.WebGpu) {
    return new WebGpuParticleRenderer();
  }

  throw new Error(`Unsupported render backend: ${String(backend.backendType satisfies never)}`);
};
