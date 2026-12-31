import { describe, expect, test, vi } from 'vitest';

import { DistortionEffectLayerType } from '../../../src/vfx/composition/DistortionEffectLayerType';
import type { DistortionEffectLayer, FluidEffectLayer } from '../../../src/vfx/composition/effectDefinition';
import { FluidEffectLayerType } from '../../../src/vfx/composition/FluidEffectLayerType';
import { VisualEffect } from '../../../src/vfx/composition/VisualEffect';
import { VisualEffectInstance } from '../../../src/vfx/composition/VisualEffectInstance';
import { DistortionField } from '../../../src/vfx/DistortionField';
import type { DistortionSource } from '../../../src/vfx/DistortionSource';
import { FluidField } from '../../../src/vfx/FluidField';
import type { FluidSource } from '../../../src/vfx/FluidSource';

const shockwave: DistortionEffectLayer = { type: 'distortion', kind: 'wave', strength: 12, thickness: 0.3 };
const smoke: FluidEffectLayer = {
  type: 'fluid',
  source: { radius: 6, density: 2, velocityY: -10 },
  impulses: [
    { at: 0.2, x: 5, density: 3, velocityX: 4 },
    { at: 0, density: 1 },
  ],
};

const distortionEffect = (field: DistortionField) =>
  new VisualEffect({
    id: 'shockwave',
    parameters: { power: { type: 'number', default: 1, min: 0, max: 4 } },
    layerTypes: [new DistortionEffectLayerType({ field })],
    timeline: [
      {
        id: 'wave',
        at: 0,
        duration: 1,
        layer: shockwave,
        bindings: [{ parameter: 'power', property: 'strength', scale: 10 }],
        tracks: [
          {
            property: 'radius',
            keys: [
              { t: 0, v: 10 },
              { t: 1, v: 110 },
            ],
          },
        ],
      },
    ],
  });

const fluidEffect = (field: FluidField) =>
  new VisualEffect({
    id: 'smoke',
    parameters: { power: { type: 'number', default: 2, min: 0, max: 4 } },
    layerTypes: [new FluidEffectLayerType({ field })],
    timeline: [{ id: 'smoke', at: 0, duration: 0.5, layer: smoke, bindings: [{ parameter: 'power', property: 'rate' }] }],
  });

const withLayer = (definition: VisualEffect, layer: object) => ({
  ...definition.toJSON(),
  timeline: [{ id: 'layer', at: 0, duration: 1, layer }],
});

describe('distortion effect layers', () => {
  test('round-trip through the canonical document and require their registered runtime', () => {
    const field = new DistortionField({ width: 16, height: 16 });
    const definition = distortionEffect(field);
    const document = definition.toJSON();
    const registered = { layerTypes: [new DistortionEffectLayerType({ field })] };

    expect(definition.analytic).toBe(true);
    expect(document.timeline[0]!.layer).toEqual(shockwave);
    expect(VisualEffect.fromJSON(JSON.parse(JSON.stringify(document)), registered).toJSON()).toEqual(document);
    expect(() => VisualEffect.fromJSON(document)).toThrow('register DistortionEffectLayerType');
    expect(() => VisualEffect.fromJSON(withLayer(definition, { ...shockwave, strenght: 1 }), registered)).toThrow('unknown property');
    expect(() => VisualEffect.fromJSON(withLayer(definition, { ...shockwave, radius: -1 }), registered)).toThrow('radius');
    expect(() => VisualEffect.fromJSON(withLayer(definition, { ...shockwave, kind: 'boom' }), registered)).toThrow('kind');
    expect(() =>
      VisualEffect.fromJSON(
        {
          ...withLayer(definition, shockwave),
          timeline: [{ id: 'layer', at: 0, duration: 1, layer: shockwave, tracks: [{ property: 'rate', keys: [{ t: 0, v: 1 }] }] }],
        },
        registered,
      ),
    ).toThrow('animated property');
    field.destroy();
  });

  test('place one animated source at the world position, seek directly and release it when the window closes', () => {
    const field = new DistortionField({ width: 16, height: 16 });
    const add = vi.spyOn(field, 'add');
    const instance = new VisualEffectInstance(distortionEffect(field), { position: { x: 40, y: 30 }, parameters: { power: 2 } });
    instance.update(0.5);
    const source = add.mock.results[0]!.value as DistortionSource;

    expect(field.size).toBe(1);
    expect(source).toMatchObject({ kind: 'wave', x: 40, y: 30, strength: 20, thickness: 0.3, enabled: true });
    expect(source.radius).toBeCloseTo(60, 0);

    instance.pause().seek(0.25);
    const sought = add.mock.results[1]!.value as DistortionSource;
    expect(field.size).toBe(1);
    expect(sought.radius).toBeCloseTo(35, 0);

    instance.parameters.power = 4;
    instance.resume().update(1 / 60);
    expect(sought.strength).toBe(40);

    for (let step = 0; step < 90 && instance.state !== 'completed'; step++) {
      instance.update(1 / 60);
    }

    expect(instance.state).toBe('completed');
    expect(field.size).toBe(0);
    instance.destroy();
    field.destroy();
  });

  test('fail the instance on an out-of-range binding', async () => {
    const field = new DistortionField({ width: 16, height: 16 });
    const definition = new VisualEffect({
      id: 'wide',
      parameters: { power: { type: 'number', default: 1, min: 0, max: 1e6 } },
      layerTypes: [new DistortionEffectLayerType({ field })],
      timeline: [
        { id: 'wave', at: 0, duration: 1, layer: shockwave, bindings: [{ parameter: 'power', property: 'strength', scale: 1000 }] },
      ],
    });
    const instance = new VisualEffectInstance(definition, { parameters: { power: 100 } });
    instance.update(1 / 60);

    expect((await instance.finished).status).toBe('failed');
    expect(field.size).toBe(0);
    instance.destroy();
    field.destroy();
  });
});

describe('fluid effect layers', () => {
  test('round-trip through the canonical document and validate nested injections', () => {
    const field = new FluidField({ width: 16, height: 16 });
    const definition = fluidEffect(field);
    const document = definition.toJSON();
    const registered = { layerTypes: [new FluidEffectLayerType({ field })] };

    expect(definition.analytic).toBe(false);
    expect(VisualEffect.fromJSON(JSON.parse(JSON.stringify(document)), registered).toJSON()).toEqual(document);
    expect(() => VisualEffect.fromJSON(document)).toThrow('register FluidEffectLayerType');

    const invalid: Array<[object, string]> = [
      [{ type: 'fluid' }, 'source or impulses'],
      [{ type: 'fluid', emitter: {} }, 'unknown property'],
      [{ type: 'fluid', source: { densty: 1 } }, 'unknown property'],
      [{ type: 'fluid', source: { density: -1 } }, 'density'],
      [{ type: 'fluid', source: { color: [1, 1] } }, 'color'],
      [{ type: 'fluid', impulses: [{ density: 1 }] }, 'impulses[0].at'],
      [{ type: 'fluid', impulses: [{ at: 0, enabled: false }] }, 'unknown property'],
      [{ type: 'fluid', impulses: {} }, 'impulses'],
    ];

    for (const [layer, message] of invalid) {
      expect(() => VisualEffect.fromJSON(withLayer(definition, layer), registered)).toThrow(message);
    }

    field.destroy();
  });

  test('schedule impulses and a persistent source through the world transform and release the source', () => {
    const field = new FluidField({ width: 16, height: 16 });
    const impulse = vi.spyOn(field, 'impulse');
    const addSource = vi.spyOn(field, 'addSource');
    const removeSource = vi.spyOn(field, 'removeSource');
    const instance = new VisualEffectInstance(fluidEffect(field), { position: { x: 20, y: 10 }, scale: 2 });
    instance.update(0.1);
    const source = addSource.mock.calls[0]![0] as FluidSource;

    expect(impulse).toHaveBeenCalledTimes(1);
    expect(impulse.mock.calls[0]![0]).toMatchObject({ x: 20, y: 10, density: 2 });
    expect(source).toMatchObject({ x: 20, y: 10, radius: 6, density: 4, velocityY: -20, enabled: true });

    instance.update(0.15);
    expect(impulse).toHaveBeenCalledTimes(2);
    expect(impulse.mock.calls[1]![0]).toMatchObject({ x: 30, y: 10, density: 6, velocityX: 8 });
    expect(() => instance.seek(0.1)).toThrow('replay');

    instance.update(0.3);
    expect(instance.state).toBe('completed');
    expect(removeSource).toHaveBeenCalledWith(source);
    instance.destroy();
    field.destroy();
  });
});
