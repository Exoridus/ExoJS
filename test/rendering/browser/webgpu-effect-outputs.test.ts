import { ParticleRenderOutput, type ParticleSystem } from '@codexo/exojs/particles';
import { GpuField, GpuParticleEffectLayerType, VisualEffect, VisualEffectInstance } from '@codexo/exojs/vfx';

import { createWebGpuTestBackend } from './_backendSetup';

const document = {
  format: 'exojs.vfx',
  version: 2,
  id: 'heat-sparks',
  timeline: [
    {
      id: 'sparks',
      at: 0,
      duration: 1,
      layer: {
        type: 'gpu-particles',
        capacity: 16,
        program: { stages: [{ lifetime: 10 }] },
        emissions: [{ at: 0, count: 1, x: 0.5, y: 0.5 }],
        outputs: [
          { type: 'render', tint: '#ff8800', renderOrder: 1 },
          { type: 'field', field: 'heat', radius: 8, rates: [4, 0, 0, 0] },
        ],
      },
    },
  ],
  resources: { heat: { type: 'external' } },
};

test('a saved version 2 document deposits its device population into a borrowed field', async () => {
  const backend = await createWebGpuTestBackend(64);
  backend.device.pushErrorScope('validation');
  const heat = new GpuField({ width: 64, height: 64, bounds: { x: -32, y: -32, width: 64, height: 64 } });
  const layerTypes = [new GpuParticleEffectLayerType()];
  const saved = JSON.stringify(VisualEffect.fromJSON(document, { layerTypes }).toJSON());
  const instance = new VisualEffectInstance(VisualEffect.fromJSON(JSON.parse(saved), { layerTypes }), { resources: { heat } });

  try {
    instance.update(0);
    const [population, output] = (instance.layer('sparks') as unknown as { children: [ParticleSystem, ParticleRenderOutput] }).children;
    population.prepareParticleBackend(backend);
    expect(output).toBeInstanceOf(ParticleRenderOutput);
    instance.update(0.25);
    instance.execute(backend);
    backend.flush();
    const deposited = await backend.readPixels(heat.texture, 0, 0, 64, 64, 'float32');
    // One particle at (0.5, 0.5): the kernel peaks at rates * delta in the texel it sits in.
    expect(deposited[(32 * 64 + 32) * 4]).toBeCloseTo(1, 3);
    expect(deposited[(32 * 64 + 48) * 4]).toBe(0);

    // A frame without simulated time deposits nothing more.
    const revision = heat.revision;
    instance.execute(backend);
    expect(heat.revision).toBe(revision);
    instance.destroy();
    expect(heat.destroyed).toBe(false);
    expect(await backend.device.popErrorScope()).toBeNull();
  } finally {
    instance.destroy();
    heat.destroy();
    backend.destroy();
  }
});
