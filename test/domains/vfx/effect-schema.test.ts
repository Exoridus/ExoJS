import { Color } from '@codexo/exojs';
import { PointLight, SpotLight } from '@codexo/exojs/lighting/2d';
import { Container } from '@codexo/exojs/rendering';
import { GpuParticleAdaptation, ParticleRenderOutput, type ParticleSystem } from '@codexo/exojs/vfx';
import { describe, expect, test, vi } from 'vitest';

import type { GpuParticleEffectLayer, VisualEffectDocument } from '../../../src/vfx/composition/EffectDefinition';
import { FluidEffectLayerType } from '../../../src/vfx/composition/FluidEffectLayerType';
import { GpuParticleEffectLayerType } from '../../../src/vfx/composition/GpuParticleEffectLayerType';
import { VisualEffect } from '../../../src/vfx/composition/VisualEffect';
import { VisualEffectAssetType } from '../../../src/vfx/composition/VisualEffectAssetType';
import { VisualEffectInstance } from '../../../src/vfx/composition/VisualEffectInstance';
import { VisualEffectSystem } from '../../../src/vfx/composition/VisualEffectSystem';
import { FluidField } from '../../../src/vfx/FluidField';
import { GpuField } from '../../../src/vfx/GpuField';
import { LightEffectLayerType } from '../../../src/vfx/lighting/index';
import { ParticleFieldContribution } from '../../../src/vfx/ParticleFieldContribution';

const versionOne = {
  format: 'exojs.vfx',
  version: 1,
  id: 'pulse',
  parameters: { power: { type: 'number', default: 1, min: 0, max: 4 } },
  timeline: [
    {
      id: 'ring',
      at: 0,
      duration: 1,
      layer: { type: 'ring', radius: 8, width: 4 },
      bindings: [{ parameter: 'power', property: 'width', scale: 2 }],
      tracks: [
        {
          property: 'width',
          keys: [
            { t: 0, v: 4 },
            { t: 1, v: 0 },
          ],
        },
      ],
    },
  ],
  resources: {},
  loop: false,
};

const sparks: GpuParticleEffectLayer = {
  type: 'gpu-particles',
  capacity: 64,
  program: { exportMotion: true, stages: [{ lifetime: 0.5, velocityY: -20 }] },
  emissions: [{ at: 0, count: 8 }],
  trail: { points: 6, width: 2 },
  outputs: [
    { type: 'render', mode: 'quads', tint: '#ff8800', additive: true, renderOrder: 1 },
    { type: 'field', field: 'heat', radius: 6, rates: [2, 0, 0, 0] },
  ],
};

const deviceDocument = (layer: object): unknown => ({
  format: 'exojs.vfx',
  version: 2,
  id: 'device',
  parameters: {},
  timeline: [{ id: 'sparks', at: 0, duration: 0.5, layer }],
  resources: { heat: { type: 'external' } },
  loop: false,
});

describe('native VFX document version 2', () => {
  test('migrates a version 1 ring stroke to thickness on load and records the source version', async () => {
    const effect = VisualEffect.fromJSON(versionOne);
    const entry = effect.document.timeline[0]!;

    expect(effect.document.version).toBe(2);
    expect(effect.document.metadata).toEqual({ migratedFrom: '1' });
    expect(entry.layer).toMatchObject({ type: 'ring', thickness: 4 });
    expect(entry.layer).not.toHaveProperty('width');
    expect(entry.bindings).toEqual([{ parameter: 'power', property: 'thickness', scale: 2, offset: 0 }]);
    expect(entry.tracks?.[0]?.property).toBe('thickness');
    // A saved migrated document is canonical version 2 and reloads unchanged.
    const saved = JSON.stringify(effect.toJSON());
    expect(JSON.stringify(VisualEffect.fromJSON(JSON.parse(saved)).toJSON())).toBe(saved);
    // The loader applies the same migration without a hook, and a hook may still produce version 1 data.
    const loaded = await new VisualEffectAssetType().codec.decode(JSON.stringify(versionOne), {} as never);
    expect(loaded.timeline[0]!.layer).toMatchObject({ thickness: 4 });
    const hooked = new VisualEffectAssetType([], { migrate: ({ layers, ...rest }) => ({ ...rest, version: 1, timeline: layers }) });
    const { timeline, ...rest } = versionOne;
    const legacy = await hooked.codec.decode(JSON.stringify({ ...rest, version: 0, layers: timeline }), {} as never);
    expect(legacy.metadata).toEqual({ migratedFrom: '0' });
    expect(legacy.timeline[0]!.layer).toMatchObject({ thickness: 4 });
    expect(() => VisualEffect.fromJSON({ ...versionOne, version: 3 })).toThrow('version 1 or 2');
  });

  test('plays a migrated ring with the thickness its version 1 binding drove', () => {
    const instance = new VisualEffectInstance(VisualEffect.fromJSON(versionOne), { parameters: { power: 3 } });
    instance.update(0);

    expect(instance.layer('ring')).toMatchObject({ lineWidth: 4 });
    instance.destroy();
  });

  test('borrows declared external resources per playback or from the system', async () => {
    const field = new FluidField({ width: 16, height: 16 });
    const other = new FluidField({ width: 16, height: 16 });
    const addSource = vi.spyOn(other, 'addSource');
    const document = {
      format: 'exojs.vfx',
      version: 2,
      id: 'smoke',
      timeline: [{ id: 'smoke', at: 0, duration: 1, layer: { type: 'fluid', field: 'smoke', source: { density: 1 } } }],
      resources: { smoke: { type: 'external' } },
    };
    const definition = VisualEffect.fromJSON(document, { layerTypes: [new FluidEffectLayerType({ field })] });

    expect(definition.toJSON().resources).toEqual({ smoke: { type: 'external' } });
    expect(() => new VisualEffectInstance(definition)).toThrow('declared external resources');
    expect(() => new VisualEffectInstance(definition, { resources: { smoke: other, extra: other } })).toThrow(
      'declared external resources',
    );
    const instance = new VisualEffectInstance(definition, { resources: { smoke: other } });
    instance.update(0.1);
    expect(addSource).toHaveBeenCalledTimes(1);
    instance.destroy();

    const wrong = new VisualEffectInstance(definition, { resources: { smoke: new Container() } });
    wrong.update(0.1);
    expect(wrong.state).toBe('failed');
    await expect(wrong.finished).resolves.toMatchObject({
      error: expect.objectContaining({ message: expect.stringContaining('FluidField') }),
    });
    wrong.destroy();

    const root = new Container();
    const system = new VisualEffectSystem({ root, resources: { smoke: other, unrelated: field } });
    system.play(definition).update(0.1);
    expect(addSource).toHaveBeenCalledTimes(2);
    system.destroy();

    expect(() => VisualEffect.fromJSON({ ...document, resources: {} }, { layerTypes: [new FluidEffectLayerType()] })).toThrow(
      'unknown external resource',
    );
    expect(() =>
      VisualEffect.fromJSON(
        { ...document, resources: { smoke: { type: 'texture', source: 'a.png' } } },
        { layerTypes: [new FluidEffectLayerType()] },
      ),
    ).toThrow('unknown external resource');
    expect(() => VisualEffect.fromJSON({ ...document, resources: { smoke: { type: 'external', source: 'x' } } })).toThrow(
      'unknown property',
    );
    field.destroy();
    other.destroy();
  });

  test('draws extra population outputs and deposits into a named field', () => {
    const heat = new GpuField({ width: 8, height: 8 });
    const registered = { layerTypes: [new GpuParticleEffectLayerType()] };
    const definition = VisualEffect.fromJSON(deviceDocument(sparks), registered);
    const deposit = vi.spyOn(ParticleFieldContribution.prototype, 'deposit').mockReturnValue(true);
    const destroy = vi.spyOn(ParticleFieldContribution.prototype, 'destroy');

    expect(VisualEffect.fromJSON(JSON.parse(JSON.stringify(definition.toJSON())), registered).toJSON()).toEqual(definition.toJSON());
    const instance = new VisualEffectInstance(definition, { resources: { heat } });
    instance.update(0.1);
    const node = instance.layer('sparks') as Container;
    const [population, output] = node.children as [ParticleSystem, ParticleRenderOutput];

    expect(population.renderMode.gpuTrail).toMatchObject({ points: 6, width: 2 });
    expect(output).toBeInstanceOf(ParticleRenderOutput);
    expect(output.renderMode.gpuTrail).toBeNull();
    expect(output.zIndex).toBe(1);
    expect(output.tint.toHex()).toBe('#ff8800');

    const backend = {} as never;
    instance.execute(backend);
    expect(deposit).toHaveBeenCalledWith(backend, expect.closeTo(0.1, 6));
    instance.execute(backend);
    expect(deposit).toHaveBeenLastCalledWith(backend, 0);
    instance.destroy();
    expect(destroy).toHaveBeenCalledTimes(1);
    deposit.mockRestore();
    destroy.mockRestore();
    heat.destroy();
  });

  test('configures the adaptation of a private population', () => {
    const registered = { layerTypes: [new GpuParticleEffectLayerType()] };
    const { outputs: _outputs, ...plain } = sparks;
    const adaptation = { cull: true, quality: 0.5, hidden: { interval: 0.5, emission: 0.25 } };
    const definition = VisualEffect.fromJSON({ ...(deviceDocument({ ...plain, adaptation }) as object), resources: {} }, registered);
    const instance = new VisualEffectInstance(definition);
    instance.update(0);
    const system = instance.layer('sparks') as ParticleSystem;

    expect(definition.toJSON().timeline[0]!.layer).toMatchObject({ adaptation });
    expect(system.gpuAdaptation).toBeInstanceOf(GpuParticleAdaptation);
    expect(system.gpuAdaptation?.quality).toBe(0.5);
    instance.destroy();

    for (const [changed, message] of [
      [{ quality: 2 }, 'quality'],
      [{ hidden: { interval: -1 } }, 'interval'],
      [{ cul: true }, 'unknown property'],
      [{ bounds: { x: 0, y: 0, w: 1 } }, 'unknown property'],
    ] as const) {
      expect(() =>
        VisualEffect.fromJSON({ ...(deviceDocument({ ...plain, adaptation: changed }) as object), resources: {} }, registered),
      ).toThrow(message);
    }
  });

  test('rejects invalid outputs and trail options at load time', () => {
    const registered = { layerTypes: [new GpuParticleEffectLayerType()] };
    const invalid: Array<[object, string]> = [
      [{ outputs: [{ type: 'render', mode: 'trail' }], trail: undefined }, 'trail history'],
      [{ outputs: [{ type: 'render', mode: 'lines' }] }, 'output mode'],
      [{ outputs: [{ type: 'field', field: 'heat', rates: [1] }] }, 'four channel rates'],
      [{ outputs: [{ type: 'field', field: 'heat', stage: 4 }] }, 'stage'],
      [{ program: { stages: [{}] }, outputs: [{ type: 'field', field: 'heat', mode: 'velocity' }] }, 'exportMotion'],
      [{ program: { stages: [{}] }, outputs: [{ type: 'field', field: 'heat', stage: 0 }] }, 'exportMotion'],
      [{ outputs: [{ type: 'field', field: 'heat', colour: 1 }] }, 'unknown property'],
      [{ outputs: [{ type: 'field', field: 'missing' }] }, 'unknown external resource'],
      [{ outputs: [{ type: 'sound' }] }, 'expected render or field'],
      [{ trail: { points: 1 } }, 'trail'],
      [{ trail: { lenght: 3 } }, 'unknown property'],
    ];

    for (const [changed, message] of invalid) {
      expect(() => VisualEffect.fromJSON(deviceDocument({ ...sparks, ...changed }), registered)).toThrow(message);
    }

    expect(() =>
      VisualEffect.fromJSON(deviceDocument({ ...sparks, outputs: Array.from({ length: 9 }, () => ({ type: 'render' })) }), registered),
    ).toThrow();
  });

  test('cleans up earlier output resources when a later borrowed field has incompatible units', () => {
    const first = new GpuField({ width: 8, height: 8 });
    const second = new GpuField({ width: 8, height: 8, units: 'domain-per-second' });
    const definition = VisualEffect.fromJSON(
      {
        ...(deviceDocument({
          ...sparks,
          outputs: [
            { type: 'field', field: 'heat' },
            { type: 'field', field: 'velocity' },
          ],
        }) as object),
        resources: { heat: { type: 'external' }, velocity: { type: 'external' } },
      },
      { layerTypes: [new GpuParticleEffectLayerType()] },
    );
    const instance = new VisualEffectInstance(definition, { resources: { heat: first, velocity: second } });
    const destroy = vi.spyOn(ParticleFieldContribution.prototype, 'destroy');

    try {
      instance.update(0);
      expect(instance.state).toBe('failed');
      expect(destroy).toHaveBeenCalledTimes(1);
      expect(first.destroyed).toBe(false);
      expect(second.destroyed).toBe(false);
    } finally {
      instance.destroy();
      destroy.mockRestore();
      first.destroy();
      second.destroy();
    }
  });

  test('plays point and spot light layers that shine while their window is open', () => {
    const definition = new VisualEffect({
      id: 'flash',
      parameters: { glow: { type: 'number', default: 0.5, min: 0, max: 1 }, color: { type: 'color', default: '#ffcc88' } },
      layerTypes: [new LightEffectLayerType()],
      timeline: [
        {
          id: 'flash',
          at: 0,
          duration: 0.5,
          layer: { type: 'light', intensity: 2, radius: 40, height: 10 },
          bindings: [
            { parameter: 'glow', property: 'opacity' },
            { parameter: 'color', property: 'tint' },
          ],
          tracks: [
            {
              property: 'radius',
              keys: [
                { t: 0, v: 40 },
                { t: 1, v: 120 },
              ],
            },
          ],
        },
        { id: 'beam', at: 0, duration: 1, layer: { type: 'light', kind: 'spot', angle: 20, coneSoftness: 0.5 } },
      ],
    });

    expect(definition.analytic).toBe(true);
    expect(VisualEffect.fromJSON(definition.toJSON(), { layerTypes: [new LightEffectLayerType()] }).toJSON()).toEqual(definition.toJSON());
    const instance = new VisualEffectInstance(definition);
    instance.update(0.25);
    const flash = instance.layer('flash') as PointLight;
    const beam = instance.layer('beam') as SpotLight;

    expect(flash).toBeInstanceOf(PointLight);
    expect(flash.enabled).toBe(true);
    expect(flash.intensity).toBeCloseTo(1);
    expect(flash.radius).toBeCloseTo(80);
    expect(flash.height).toBe(10);
    expect(flash.color.equals(Color.fromHex('#ffcc88'))).toBe(true);
    expect(beam).toBeInstanceOf(SpotLight);
    expect(beam.angle).toBe(20);
    instance.parameters.glow = 0;
    instance.update(0.01);
    expect(flash.intensity).toBe(0);
    instance.seek(0.1);
    expect((instance.layer('flash') as PointLight).radius).toBeCloseTo(56);
    instance.update(0.5);
    expect((instance.layer('flash') as PointLight | undefined)?.enabled ?? false).toBe(false);
    instance.destroy();

    const invalid: Array<[object, string]> = [
      [{ type: 'light', kind: 'area' }, 'point or spot'],
      [{ type: 'light', angle: 120 }, 'angle'],
      [{ type: 'light', tint: 'red' }, 'hex color'],
      [{ type: 'light', colour: '#fff' }, 'unknown property'],
    ];

    for (const [layer, message] of invalid) {
      expect(() =>
        VisualEffect.fromJSON(
          { ...(definition.toJSON() as VisualEffectDocument), timeline: [{ id: 'x', at: 0, duration: 1, layer }] },
          { layerTypes: [new LightEffectLayerType()] },
        ),
      ).toThrow(message);
    }

    expect(() => VisualEffect.fromJSON(definition.toJSON())).toThrow('register LightEffectLayerType');
  });
});
