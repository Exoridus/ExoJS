import * as vfx from '@codexo/exojs/vfx';
import * as particles from '@codexo/exojs-module-particles';
import { describe, expect, test } from 'vitest';

describe('unified VFX compatibility entry', () => {
  test('shares every particle export by identity', () => {
    const unified: Readonly<Record<string, unknown>> = vfx;

    for (const [name, value] of Object.entries(particles)) {
      expect(unified[name]).toBe(value);
    }
  });

  test('shares lazy native renderer and serializer identities', () => {
    expect(vfx.ParticleSystem.rendererBinding).toBeDefined();
    expect(vfx.ParticleSystem.rendererBinding).toBe(particles.ParticleSystem.rendererBinding);
    expect(vfx.ParticleSystem.serializerBinding).toBe(particles.ParticleSystem.serializerBinding);
    expect(vfx.particlesExtension).toBe(particles.particlesExtension);
    expect(vfx.particlesExtension.renderers?.[0]?.targets[0]).toBe(vfx.ParticleSystem);

    const system = new vfx.ParticleSystem({ capacity: 4 });

    expect(system).toBeInstanceOf(particles.ParticleSystem);
    system.destroy();
  });
});
