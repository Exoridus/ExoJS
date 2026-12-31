import { ParticleSystem } from '@codexo/exojs/vfx';
import { describe, expect, test, vi } from 'vitest';

import type { GpuParticleEffectLayer } from '../../../src/vfx/composition/EffectDefinition';
import { GpuParticleEffectLayerType } from '../../../src/vfx/composition/GpuParticleEffectLayerType';
import { VisualEffect } from '../../../src/vfx/composition/VisualEffect';
import { VisualEffectInstance } from '../../../src/vfx/composition/VisualEffectInstance';

const layer: GpuParticleEffectLayer = {
  type: 'gpu-particles',
  capacity: 256,
  additive: true,
  program: {
    attributes: { heat: 'f32' },
    maxDepth: 1,
    stages: [
      {
        lifetime: [0.5, 1],
        velocityY: [-80, -40],
        curl: { strength: 30 },
        attributes: { heat: 1 },
        events: [{ on: 'death', stage: 1, count: 2 }],
      },
      { lifetime: 0.25 },
    ],
  },
  emissions: [
    { at: 0.2, count: 16, x: 4 },
    { at: 0, count: 32 },
  ],
};

const effect = () =>
  new VisualEffect({
    id: 'device-sparks',
    layerTypes: [new GpuParticleEffectLayerType()],
    timeline: [{ id: 'sparks', at: 0, duration: 0.5, layer }],
  });

describe('device particle effect layers', () => {
  test('normalize deterministically and round-trip through JSON', () => {
    const definition = effect();
    const document = definition.toJSON();
    const sparks = document.timeline[0]!.layer as GpuParticleEffectLayer;

    expect(sparks.emissions.map(emission => emission.at)).toEqual([0.2, 0]);
    expect(definition.analytic).toBe(false);
    expect(
      VisualEffect.fromJSON(JSON.parse(JSON.stringify(document)), { layerTypes: [new GpuParticleEffectLayerType()] }).toJSON(),
    ).toEqual(document);
  });

  test('require an explicitly registered runtime and reject invalid programs', () => {
    const timeline = [{ id: 'sparks', at: 0, duration: 0.5, layer }];

    expect(() => new VisualEffect({ id: 'x', timeline })).toThrow('register GpuParticleEffectLayerType');
    expect(
      () =>
        new VisualEffect({
          id: 'x',
          layerTypes: [new GpuParticleEffectLayerType()],
          timeline: [
            { id: 'sparks', at: 0, duration: 0.5, layer: { ...layer, program: { stages: [{ events: [{ on: 'death', stage: 3 }] }] } } },
          ],
        }),
    ).toThrow();
    expect(() =>
      VisualEffect.fromJSON({ ...effect().toJSON(), timeline: [{ id: 's', at: 0, duration: 1, layer: { ...layer, script: 'x' } }] }),
    ).toThrow('unknown property');
    const registered = { layerTypes: [new GpuParticleEffectLayerType()] };
    const withLayer = (changed: object) => ({
      ...effect().toJSON(),
      timeline: [{ id: 's', at: 0, duration: 1, layer: { ...layer, ...changed } }],
    });
    expect(() => VisualEffect.fromJSON(withLayer({ emissions: [{ at: 0, count: 9999 }] }), registered)).toThrow('count');
    expect(() => VisualEffect.fromJSON(withLayer({ emissions: [{ at: 0, count: 1, stage: 2 }] }), registered)).toThrow('stage');
    expect(() => VisualEffect.fromJSON(withLayer({ program: { stages: [{ lifetim: 1 }] } }), registered)).toThrow('unknown property');
    expect(() => VisualEffect.fromJSON(withLayer({ program: { stages: [{ curl: { strenght: 1 } }] } }), registered)).toThrow(
      'unknown property',
    );
  });

  test('emit on schedule with seeded commands and settle after the longest event chain', () => {
    const emit = vi.spyOn(ParticleSystem.prototype, 'emitGpu').mockImplementation(() => undefined as never);
    const instance = new VisualEffectInstance(effect(), { seed: 7 });

    try {
      instance.update(0.1);
      expect(emit).toHaveBeenCalledTimes(1);
      expect(emit.mock.calls[0]![0]).toBe(32);
      instance.update(0.15);
      expect(emit).toHaveBeenCalledTimes(2);
      expect(emit.mock.calls[1]![1]).toMatchObject({ x: 4 });
      expect(emit.mock.calls[0]![1]!.seed).not.toBe(emit.mock.calls[1]![1]!.seed);

      const node = instance.layer('sparks');
      expect(node).toBeInstanceOf(ParticleSystem);

      let completedAt = -1;

      for (let step = 0; step < 240 && completedAt < 0; step++) {
        instance.update(1 / 60);

        if (instance.state === 'completed') {
          completedAt = instance.elapsed;
        }
      }

      // Emission window 0.5 s plus the longest stage lifetime (1 s) times (maxDepth + 1).
      expect(completedAt).toBeGreaterThanOrEqual(2.5 - 1e-6);
      expect(completedAt).toBeLessThan(2.6);
    } finally {
      instance.destroy();
      emit.mockRestore();
    }
  });

  test('bind rate and speed to scheduled emissions and reject unsupported properties', () => {
    const emit = vi.spyOn(ParticleSystem.prototype, 'emitGpu').mockImplementation(() => undefined as never);
    const definition = new VisualEffect({
      id: 'bound-sparks',
      parameters: { power: { type: 'number', default: 0.5, min: 0, max: 4 } },
      layerTypes: [new GpuParticleEffectLayerType()],
      timeline: [
        {
          id: 'sparks',
          at: 0,
          duration: 0.5,
          layer: { ...layer, emissions: [{ at: 0, count: 32, velocityX: 10 }] },
          bindings: [
            { parameter: 'power', property: 'rate' },
            { parameter: 'power', property: 'speed', scale: 2 },
          ],
        },
      ],
    });
    const instance = new VisualEffectInstance(definition, { seed: 3 });

    try {
      instance.update(0.1);
      expect(emit.mock.calls[0]![0]).toBe(16);
      expect(emit.mock.calls[0]![1]).toMatchObject({ velocityX: 10, velocityY: 0 });
    } finally {
      instance.destroy();
      emit.mockRestore();
    }

    expect(
      () =>
        new VisualEffect({
          id: 'sized',
          parameters: { power: { type: 'number', default: 1 } },
          layerTypes: [new GpuParticleEffectLayerType()],
          timeline: [{ id: 'sparks', at: 0, duration: 0.5, layer, bindings: [{ parameter: 'power', property: 'size' }] }],
        }),
    ).toThrow('unknown parameter/property');
  });
});
