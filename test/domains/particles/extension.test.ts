import type { RenderBackend } from '@codexo/exojs/rendering/sdk';
import { RenderBackendType } from '@codexo/exojs/rendering';
import { describe, expect, it } from 'vitest';

import { createParticlesExtension, particlesExtension } from '../../../src/vfx/particles/particlesExtension';
import { ParticleSystem } from '../../../src/vfx/particles/ParticleSystem';
import { WebGl2ParticleRenderer } from '../../../src/vfx/particles/renderers/WebGl2ParticleRenderer';
import { WebGpuParticleRenderer } from '../../../src/vfx/particles/renderers/WebGpuParticleRenderer';

const mockBackend = (backendType: RenderBackendType): RenderBackend => ({ backendType }) as RenderBackend;

describe('@codexo/exojs-particles root', () => {
  it('particlesExtension has correct id', () => {
    expect(particlesExtension.id).toBe('@codexo/exojs-particles');
  });

  it('particlesExtension has renderer bindings', () => {
    expect(particlesExtension.renderers).toBeDefined();
    expect(particlesExtension.renderers!.length).toBe(1);
  });

  it('particlesExtension renderer binding targets ParticleSystem', () => {
    const binding = particlesExtension.renderers![0];
    expect(binding.targets).toContain(ParticleSystem);
  });

  it('createParticlesExtension() returns an extension with same id', () => {
    const ext = createParticlesExtension();
    expect(ext.id).toBe('@codexo/exojs-particles');
  });

  it('createParticlesExtension() accepts batchSize option', () => {
    const ext = createParticlesExtension({ batchSize: 4096 });
    expect(ext.id).toBe('@codexo/exojs-particles');
    expect(ext.renderers).toBeDefined();
  });

  it('createParticlesExtension() rejects a batchSize that is not a positive integer', () => {
    for (const batchSize of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => createParticlesExtension({ batchSize })).toThrow(/batchSize/);
    }
  });
});

describe('particlesExtension renderer binding — renders through the package', () => {
  it('create() produces a WebGl2ParticleRenderer for a WebGL2 backend', () => {
    const binding = particlesExtension.renderers![0];
    const renderer = binding.create(mockBackend(RenderBackendType.WebGl2));
    expect(renderer).toBeInstanceOf(WebGl2ParticleRenderer);
  });

  it('create() produces a WebGpuParticleRenderer for a WebGPU backend', () => {
    const binding = particlesExtension.renderers![0];
    const renderer = binding.create(mockBackend(RenderBackendType.WebGpu));
    expect(renderer).toBeInstanceOf(WebGpuParticleRenderer);
  });

  it('create() throws for an unsupported backend', () => {
    const binding = particlesExtension.renderers![0];
    expect(() => binding.create(mockBackend('unknown' as unknown as RenderBackendType))).toThrow('Unsupported render backend');
  });

  it('binding targets the package ParticleSystem (not a Core type)', () => {
    const binding = particlesExtension.renderers![0];
    expect(binding.targets).toContain(ParticleSystem);
  });

  it('createParticlesExtension({ batchSize }) still produces a WebGL2 renderer', () => {
    const ext = createParticlesExtension({ batchSize: 4096 });
    const renderer = ext.renderers![0].create(mockBackend(RenderBackendType.WebGl2));
    expect(renderer).toBeInstanceOf(WebGl2ParticleRenderer);
  });
});

describe('ParticleSystem.rendererBinding', () => {
  it('brings both backend renderers with the class, so no extension is needed', () => {
    const binding = ParticleSystem.rendererBinding;

    expect(Object.hasOwn(ParticleSystem, 'rendererBinding')).toBe(true);
    expect(binding.targets).toEqual([ParticleSystem]);
    expect(binding.create(mockBackend(RenderBackendType.WebGl2))).toBeInstanceOf(WebGl2ParticleRenderer);
    expect(binding.create(mockBackend(RenderBackendType.WebGpu))).toBeInstanceOf(WebGpuParticleRenderer);
  });

  it('creates a fresh renderer per call, so every backend owns its own', () => {
    const binding = ParticleSystem.rendererBinding;

    expect(binding.create(mockBackend(RenderBackendType.WebGpu))).not.toBe(binding.create(mockBackend(RenderBackendType.WebGpu)));
  });
});
