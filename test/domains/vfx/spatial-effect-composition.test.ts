import { Color, Time } from '@codexo/exojs';
import { PointLight3D, PunctualLight3D, SpatialEnvironment } from '@codexo/exojs/lighting/3d';
import { Matrix4, Vector3 } from '@codexo/exojs/math';
import { Container, type Texture } from '@codexo/exojs/rendering';
import { enableClusteredLights } from '@codexo/exojs/rendering/3d';
import { Node3D } from '@codexo/exojs/rendering/3d';
import { describe, expect, expectTypeOf, test, vi } from 'vitest';

import type { LightEffectLayer3D } from '../../../src/vfx/3d/composition/effectDefinition3D';
import type { EffectLayerType3D } from '../../../src/vfx/3d/composition/EffectLayerType3D';
import { EffectTimeline3D } from '../../../src/vfx/3d/composition/EffectTimeline3D';
import { ParticleEffectLayerType3D } from '../../../src/vfx/3d/composition/ParticleEffectLayerType3D';
import { VisualEffect3D } from '../../../src/vfx/3d/composition/VisualEffect3D';
import { VisualEffectAssetType3D } from '../../../src/vfx/3d/composition/VisualEffectAssetType3D';
import { VisualEffectInstance3D } from '../../../src/vfx/3d/composition/VisualEffectInstance3D';
import { VisualEffectSystem3D } from '../../../src/vfx/3d/composition/VisualEffectSystem3D';
import { ParticleSystem3D } from '../../../src/vfx/3d/ParticleSystem3D';
import type { CustomEffectLayer } from '../../../src/vfx/composition/effectDefinition';
import { VisualEffect } from '../../../src/vfx/composition/VisualEffect';
import { VisualEffectAssetType } from '../../../src/vfx/composition/VisualEffectAssetType';
import { LightEffectLayerType3D } from '../../../src/vfx/lighting/LightEffectLayerType3D';

interface Probe {
  readonly nodes: Node3D[];
  readonly seeds: number[];
  readonly values: unknown[];
  readonly destroyed: string[];
  readonly inputs: string[];
  steps: number;
}

const probeType = (
  probe: Probe,
  options: { analytic?: boolean; snapshot?: boolean; onAdvance?: () => void; onExecute?: () => void; onTrigger?: () => void } = {},
): EffectLayerType3D<CustomEffectLayer> => ({
  type: 'custom:probe',
  analytic: options.analytic ?? true,
  validate: () => undefined,
  replayable: () => true,
  instantiate(_layer, context) {
    const node = new Node3D();
    let complete = false;
    probe.nodes.push(node);
    probe.seeds.push(context.seed);

    return {
      node,
      get complete() {
        return complete;
      },
      advance(delta, elapsed, emitting) {
        probe.steps++;
        node.position.x = options.analytic === false ? node.position.x + delta : elapsed;
        complete = !emitting;
        options.onAdvance?.();
      },
      set(property, value) {
        probe.values.push([property, value]);
      },
      execute() {
        options.onExecute?.();
      },
      trigger(event) {
        probe.inputs.push(event);
        options.onTrigger?.();

        return event === 'impact';
      },
      ...(options.snapshot === true
        ? {
            capture() {
              return {
                x: node.position.x,
                destroy() {
                  probe.destroyed.push('checkpoint');
                },
              };
            },
            restore(checkpoint: { destroy(): void }) {
              node.position.x = (checkpoint as { x: number; destroy(): void }).x;
            },
          }
        : {}),
      destroy() {
        probe.destroyed.push('layer');
        node.destroy();
      },
    };
  },
});

const createProbe = (): Probe => ({ nodes: [], seeds: [], values: [], destroyed: [], inputs: [], steps: 0 });

const define = (probe: Probe, options: Parameters<typeof probeType>[1] = {}) =>
  new VisualEffect3D({
    id: 'spatial-probe',
    parameters: { power: { type: 'number', default: 1, min: 0, max: 4 }, color: { type: 'color', default: '#ff00ff' } },
    layerTypes: [probeType(probe, options)],
    cues: [
      { id: 'start', at: 0 },
      { id: 'impact', at: 0.5 },
    ],
    timeline: [
      {
        id: 'pulse',
        at: 0,
        duration: 2,
        position: { x: 0, y: 2, z: 3 },
        layer: { type: 'custom:probe', data: {} },
        bindings: [{ parameter: 'power', property: 'strength', scale: 2 }],
      },
    ],
  });

describe('dimension-explicit native effect documents', () => {
  test('keeps 2D assets byte-compatible and rejects cross-dimensional loading', async () => {
    const spatial = define(createProbe());
    expect(spatial.document).toMatchObject({ format: 'exojs.vfx', version: 3, dimension: '3d' });
    expect(Object.isFrozen(spatial.document.timeline[0]!.layer)).toBe(true);
    const source = spatial.toJSON();
    const registry = [probeType(createProbe())];
    expect(VisualEffect3D.fromJSON(source, { layerTypes: registry }).toJSON()).toEqual(source);
    const ordinary = new VisualEffect({ id: 'ordinary', timeline: [] }).toJSON();
    expect(ordinary.version).toBe(2);
    expect('dimension' in ordinary).toBe(false);
    expect(() => VisualEffect.fromJSON(source)).toThrow();
    expect(() => VisualEffect3D.fromJSON(ordinary)).toThrow('dimension 3d');
    await expect(
      Promise.resolve().then(() => new VisualEffectAssetType().codec.decode(JSON.stringify(source), {} as never)),
    ).rejects.toThrow();
    await expect(
      Promise.resolve().then(() => new VisualEffectAssetType3D().codec.decode(JSON.stringify(ordinary), {} as never)),
    ).rejects.toThrow();
  });

  test('uses the existing timeline authoring and closed parameter names', () => {
    const probe = createProbe();
    const timeline = new EffectTimeline3D<'power'>().at(
      0,
      { type: 'custom:probe', data: {} },
      {
        id: 'pulse',
        duration: 1,
        position: { x: 1, y: 2, z: 3 },
        bindings: [{ parameter: 'power', property: 'strength' }],
      },
    );
    const effect = new VisualEffect3D({
      id: 'typed',
      parameters: { power: { type: 'number', default: 1 } },
      timeline,
      layerTypes: [probeType(probe)],
    });
    const instance = new VisualEffectInstance3D(effect, { parameters: { power: 2 } });
    expectTypeOf(instance.parameters.power).toEqualTypeOf<number>();
    instance.update(0);
    expect(instance.layer('pulse')).toBeInstanceOf(Node3D);
    expect(probe.values).toEqual([['strength', 2]]);
    instance.destroy();
  });

  test.each([
    [
      'missing dimension',
      (source: any) => {
        delete source.dimension;
      },
    ],
    [
      'missing Z',
      (source: any) => {
        delete source.timeline[0].position.z;
      },
    ],
    [
      '2D layer',
      (source: any) => {
        source.timeline[0].layer = { type: 'particles' };
      },
    ],
    [
      'unknown property',
      (source: any) => {
        source.timeline[0].position.w = 1;
      },
    ],
    [
      'executable data',
      (source: any) => {
        source.timeline[0].layer.data.run = () => undefined;
      },
    ],
    [
      'painter order',
      (source: any) => {
        source.timeline[0].renderOrder = 2;
      },
    ],
  ])('rejects %s before creating scene nodes', (_name, mutate) => {
    const source = define(createProbe()).toJSON();
    mutate(source);
    expect(() => VisualEffect3D.fromJSON(source, { layerTypes: [probeType(createProbe())] })).toThrow();
  });

  test('loads native texture dependencies through their owner scope', async () => {
    const definition = define(createProbe());
    const document = {
      ...definition.toJSON(),
      resources: { sprite: { type: 'texture' as const, source: '../media/star.png' }, surface: { type: 'external' as const } },
    };
    const texture = {} as Texture;
    const load = vi.fn(async () => texture);
    const type = new VisualEffectAssetType3D([probeType(createProbe())]);
    const asset = await type.createFactory().create(document, { source: 'effects/transport.vfx.json', dependencies: { load } } as never);
    expect(load).toHaveBeenCalledExactlyOnceWith({ type: 'texture', source: 'media/star.png' });
    const surface = { destroy: vi.fn() };
    const instance = new VisualEffectInstance3D(asset, { resources: { surface } });
    instance.update(0).destroy();
    expect(surface.destroy).not.toHaveBeenCalled();
  });
});

describe('shared spatial playback and lifetime', () => {
  test('updates independent instances, typed bindings, cues and named inputs', async () => {
    const probe = createProbe();
    const definition = define(probe);
    const root = new Node3D();
    const effects = new VisualEffectSystem3D({ root });
    const first = effects.play(definition, { position: { x: 2, y: 3, z: 4 }, seed: 7 });
    const second = effects.play(definition, { seed: 7 });
    const cues: string[] = [];
    first.onCue.add(name => cues.push(name));
    first.parameters.power = 2;
    first.parameters.color = Color.blue;
    effects.update(Time.seconds(0.5));
    expect(probe.seeds[0]).toBe(probe.seeds[1]);
    expect(first.elapsed).toBeCloseTo(0.5, 12);
    expect(cues).toEqual(['impact']);
    expect(probe.values).toContainEqual(['strength', 4]);
    expect(first.trigger('impact')).toBe(1);
    expect(first.trigger('missing')).toBe(0);
    expect(() => first.trigger('')).toThrow();
    first.pause();
    effects.update(Time.seconds(0.25));
    expect(first.elapsed).toBeCloseTo(0.5, 12);
    expect(second.elapsed).toBeCloseTo(0.75, 12);
    first.stop().resume().update(0);
    expect(await first.finished).toMatchObject({ status: 'completed' });
    expect(effects.activeCount).toBe(1);
    first.replay();
    expect(effects.activeCount).toBe(2);
    effects.destroy();
    expect(first.destroyed).toBe(true);
    expect(second.destroyed).toBe(true);
    expect(root.destroyed).toBe(false);
    root.destroy();
  });

  test('captures only complete state and shares deterministic replay semantics', () => {
    const probe = createProbe();
    const instance = new VisualEffectInstance3D(define(probe, { analytic: false, snapshot: true }), {
      checkpointInterval: 0.25,
      maxCheckpoints: 2,
    });
    instance.seek(1);
    const straight = instance.layer('pulse')!.position.x;
    instance.seek(0.75).seek(1);
    expect(instance.layer('pulse')!.position.x).toBeCloseTo(straight, 12);
    instance.destroy();
    expect(probe.destroyed.filter(value => value === 'checkpoint').length).toBeGreaterThan(0);

    const replayOnly = createProbe();
    const uncached = new VisualEffectInstance3D(define(replayOnly, { analytic: false }), { checkpointInterval: 0.1 });
    uncached.seek(0.5);
    const expected = uncached.layer('pulse')!.position.x;
    uncached.seek(0.5);
    expect(uncached.layer('pulse')!.position.x).toBeCloseTo(expected, 12);
    uncached.destroy();
  });

  test('is safe when callbacks cancel or replace a run during scheduling', () => {
    const probe = createProbe();
    let enabled = false;
    const definition = define(probe, {
      onAdvance: () => {
        if (enabled) {
          enabled = false;
          instance.replay();
        }
      },
    });
    const instance = new VisualEffectInstance3D(definition);
    instance.update(0);
    const run = instance._runId;
    enabled = true;
    instance.update(0.1);
    expect(instance._runId).toBe(run + 1);
    expect(instance.elapsed).toBe(0);
    instance.destroy();
    expect(instance.state).toBe('cancelled');
    expect(() => instance.replay()).toThrow('destroyed');
  });

  test('rejects a 2D node returned by a spatial runtime and releases it', () => {
    const node = new Container();
    const type: EffectLayerType3D<CustomEffectLayer> = {
      type: 'custom:invalid',
      analytic: true,
      validate: () => undefined,
      instantiate: () => ({
        node: node as unknown as Node3D,
        complete: false,
        advance: () => undefined,
        set: () => undefined,
        destroy: () => node.destroy(),
      }),
    };
    const effect = new VisualEffect3D({
      id: 'invalid',
      layerTypes: [type],
      timeline: [{ id: 'wrong', at: 0, duration: 1, layer: { type: 'custom:invalid', data: {} } }],
    });
    const instance = new VisualEffectInstance3D(effect);
    instance.update(0);
    expect(instance.state).toBe('failed');
    expect(node.destroyed).toBe(true);
    expect(instance.children).toHaveLength(0);
    instance.destroy();
  });
});

describe('spatial attachment ownership', () => {
  test('follows mirrored nonuniform transforms and socket replacement through native matrices', () => {
    const root = new Node3D().setPosition(-3, 5, 8).setRotationEuler(0.2);
    const target = new Node3D().setPosition(4, 2, 1).setScale(-2, 3, 4).setRotationEuler(0.4);
    root.addChild(target);
    let socket: Node3D | null = target;
    const instance = new VisualEffectInstance3D(define(createProbe()), {
      position: { x: 1, y: 2, z: 3 },
      attachment: { getNode: () => socket },
    });
    root.addChild(instance);
    instance.update(0);
    const expected = new Matrix4()
      .copy(target.getWorldMatrix())
      .multiply(new Matrix4().compose({ x: 1, y: 2, z: 3 }, { x: 0, y: 0, z: 0, w: 1 }, { x: 1, y: 1, z: 1 }));

    for (let index = 0; index < 16; index++) {
      expect(instance.getWorldMatrix().elements[index]).toBeCloseTo(expected.elements[index]!, 10);
    }

    const replacement = new Node3D().setPosition(10, 0, 0);
    socket = replacement;
    instance.update(0);
    const point = instance.getWorldMatrix().transformPoint({ x: 0, y: 0, z: 0 }, new Vector3());
    expect(point.x).toBeCloseTo(11, 10);
    expect(point.y).toBeCloseTo(2, 10);
    expect(point.z).toBeCloseTo(3, 10);
    replacement.destroy();
    instance.update(0);
    expect(instance.state).toBe('completed');
    expect(target.destroyed).toBe(false);
    instance.destroy();
    root.destroy();
  });

  test('rejects unrepresentable shear and can explicitly follow position alone', () => {
    const parent = new Node3D().setScale(2, 1, 1);
    const target = new Node3D().setRotationEuler(Math.PI / 4);
    parent.addChild(target);
    const inherited = new VisualEffectInstance3D(define(createProbe()), { attachment: target });
    inherited.update(0);
    expect(inherited.state).toBe('failed');
    expect(inherited.outcome).toMatchObject({ error: expect.objectContaining({ message: expect.stringContaining('shear') }) });
    inherited.destroy();
    const positionOnly = new VisualEffectInstance3D(define(createProbe()), {
      position: { x: 1, y: 2, z: 3 },
      attachment: target,
      attachmentOptions: { inheritRotation: false, inheritScale: false },
    });
    positionOnly.update(0);
    expect(positionOnly.state).toBe('playing');
    const point = target.getWorldMatrix().transformPoint({ x: 1, y: 2, z: 3 }, new Vector3());
    expect(positionOnly.position.x).toBeCloseTo(point.x, 10);
    expect(positionOnly.position.y).toBeCloseTo(point.y, 10);
    expect(positionOnly.position.z).toBeCloseTo(point.z, 10);
    positionOnly.destroy();
    parent.destroy();
  });
});

describe('native spatial particle effect adapter', () => {
  test('plays bounded native populations with bindings, named input, drain and deterministic CPU replay', async () => {
    const definition = new VisualEffect3D({
      id: 'native-pulse',
      parameters: { tint: { type: 'color', default: '#ff0000' }, scale: { type: 'number', default: 1, min: 0, max: 10 } },
      layerTypes: [new ParticleEffectLayerType3D()],
      timeline: [
        {
          id: 'sparks',
          at: 0,
          duration: 0.2,
          layer: {
            type: 'particles3d',
            capacity: 4,
            execution: 'cpu',
            burst: 20,
            lifetime: 0.1,
            velocity: { x: 1, y: 2, z: 3 },
            events: { impact: 1 },
          },
          bindings: [
            { parameter: 'tint', property: 'tint' },
            { parameter: 'scale', property: 'size' },
          ],
        },
      ],
    });
    const instance = new VisualEffectInstance3D(definition, { seed: 987 });
    instance.update(1 / 60);
    const population = instance.layer('sparks');
    expect(population).toBeInstanceOf(ParticleSystem3D);

    if (!(population instanceof ParticleSystem3D)) {
      throw new Error('Missing native particle layer');
    }

    expect(population.activeCount).toBe(4);
    expect(await population.readDiagnostics()).toMatchObject({ born: 4, droppedAllocations: 16 });
    expect((await population.readParticles())[0]).toMatchObject({ color: 0xff0000ff, size: [1, 1], velocity: [1, 2, 3] });
    instance.update(1 / 60);
    const state = await population.readParticles();
    instance.seek(2 / 60);
    const replayed = instance.layer('sparks') as ParticleSystem3D;
    expect(await replayed.readParticles()).toEqual(state);
    instance.parameters.tint = Color.blue;
    expect(instance.trigger('impact')).toBe(1);
    expect(() => instance.seek(0)).toThrow('external');
    instance.stop().update(0.3);
    expect(await instance.finished).toMatchObject({ status: 'completed' });
    expect(replayed.destroyed).toBe(true);
    instance.replay().update(1 / 60);
    expect((await (instance.layer('sparks') as ParticleSystem3D).readParticles())[0]?.color).toBe(0xffff0000);
    instance.destroy();
  });

  test('rejects invalid asset capability limits and opposite native node dimensions', () => {
    const type = new ParticleEffectLayerType3D();

    for (const values of [
      { eventCapacity: 5 },
      { maxEmittersPerStep: 4097 },
      { fadeOut: 1.01 },
      { subEmission: { trigger: 'death', count: 1, maxDepth: 5 } },
      { emissive: 65505 },
      { softDistance: 1, transparency: 'additive' },
    ]) {
      expect(() => type.validate({ type: 'particles3d', capacity: 4, ...values })).toThrow();
    }

    expect(() =>
      type.validate({ type: 'particles3d', capacity: 4, eventCapacity: 0, subEmission: { trigger: 'death', count: 0, maxDepth: 0 } }),
    ).not.toThrow();
    expect(() => new VisualEffectInstance3D(new VisualEffect({ id: 'wrong', timeline: [] }) as never)).toThrow('explicitly spatial');
  });
});

describe('native spatial light effect adapter', () => {
  const lightEffect = (
    layer: Partial<Record<keyof LightEffectLayer3D, unknown>> = {},
    resources: Record<string, { type: 'external' }> = { scene: { type: 'external' } },
  ) =>
    new VisualEffect3D({
      id: 'lantern',
      parameters: { active: { type: 'boolean', default: true }, glow: { type: 'number', default: 1, min: 0, max: 1 } },
      resources,
      layerTypes: [new LightEffectLayerType3D()],
      timeline: [
        {
          id: 'flash',
          at: 0,
          duration: 0.5,
          position: { x: 1, y: 2, z: 3 },
          layer: { type: 'light3d', environment: 'scene', tint: '#ff0000', intensity: 4, radius: 3, ...layer } as LightEffectLayer3D,
          bindings: [
            { parameter: 'active', property: 'enabled' },
            { parameter: 'glow', property: 'opacity' },
          ],
        },
      ],
    });

  test('admits concurrent effect lights up to each environment limit', () => {
    const plain = new SpatialEnvironment();
    const clustered = new SpatialEnvironment();
    plain.maxPointLights = 8;
    enableClusteredLights(clustered, { maxPointLights: 16 });
    const automatic = new SpatialEnvironment();
    const instances = [plain, clustered, automatic].flatMap(environment =>
      Array.from(
        { length: 12 },
        (_, index) => new VisualEffectInstance3D(lightEffect(), { position: { x: index, y: 0, z: 0 }, resources: { scene: environment } }),
      ),
    );

    for (const instance of instances) {
      instance.update(0.1);
    }

    expect([plain.pointLights.length, clustered.pointLights.length, automatic.pointLights.length]).toEqual([8, 12, 12]);
    expect(() => plain.validate()).not.toThrow();
    expect(() => clustered.validate()).not.toThrow();

    for (const instance of instances) {
      instance.destroy();
    }

    expect([plain.pointLights.length, clustered.pointLights.length, automatic.pointLights.length]).toEqual([0, 0, 0]);
  });

  test.each([7, 8])('preserves %i application point lights in a fixed environment', count => {
    const scene = new SpatialEnvironment();
    scene.lightingMode = 'fixed';
    scene.maxPointLights = 8;
    const owned = Array.from({ length: count }, () => new PointLight3D());
    scene.pointLights.push(...owned);
    const effect = new VisualEffectInstance3D(lightEffect(), { resources: { scene } });
    effect.update(0.1);
    expect(scene.pointLights).toHaveLength(8);
    scene.validate();
    effect.destroy();
    expect(scene.pointLights).toEqual(owned);
  });

  test.each([8, 12])('shares %i slots with punctual lights and retries in update order', limit => {
    const scene = new SpatialEnvironment();

    scene.maxPointLights = limit;
    scene.lightingMode = limit === 8 ? 'auto' : 'clustered';

    const owned = Array.from({ length: limit - 2 }, () => new PointLight3D());
    const punctual = new PunctualLight3D('point', new Node3D());
    scene.pointLights.push(...owned);
    scene.punctualLights.push(punctual);
    const first = new VisualEffectInstance3D(lightEffect(), { resources: { scene } });
    const second = new VisualEffectInstance3D(lightEffect(), { resources: { scene } });
    first.update(0.05);
    const light = scene.pointLights.at(-1);
    second.update(0.05);
    expect(scene.pointLights).toHaveLength(limit - 1);
    expect(scene.pointLights.at(-1)).toBe(light);
    scene.validate();

    first.setParameters({ active: false });
    first.update(0.05);
    expect(scene.pointLights).toEqual(owned);
    second.update(0.05);
    expect(scene.pointLights).toHaveLength(limit - 1);
    expect(scene.pointLights.at(-1)).not.toBe(light);
    first.setParameters({ active: true });
    first.update(0.05);
    scene.validate();
    second.destroy();
    expect(scene.pointLights).toEqual(owned);
    first.update(0.05);
    expect(scene.pointLights.at(-1)).toBe(light);
    first.destroy();
    expect(scene.pointLights).toEqual(owned);
    expect(scene.punctualLights).toEqual([punctual]);
    scene.validate();
  });

  test('shines in the borrowed environment at the layer world position only while its window is open', () => {
    const environment = new SpatialEnvironment();
    const instance = new VisualEffectInstance3D(lightEffect(), { position: { x: 10, y: 0, z: 0 }, resources: { scene: environment } });
    expect(environment.pointLights).toHaveLength(0);
    instance.update(0.1);
    expect(environment.pointLights).toHaveLength(1);
    const light = environment.pointLights[0]!;
    expect([light.position.x, light.position.y, light.position.z]).toEqual([11, 2, 3]);
    expect(light.color).toEqual([1, 0, 0]);
    expect([light.intensity, light.radius]).toEqual([4, 3]);
    instance.setParameters({ glow: 0.5 });
    instance.update(0.1);
    expect(light.intensity).toBe(2);
    instance.update(0.5);
    expect(environment.pointLights).toHaveLength(0);
    instance.destroy();
    expect(environment.pointLights).toHaveLength(0);
  });

  test('destroying a shining instance removes only its own light', () => {
    const environment = new SpatialEnvironment();
    const other = new PointLight3D();
    environment.pointLights.push(other);
    const instance = new VisualEffectInstance3D(lightEffect(), { resources: { scene: environment } });
    instance.update(0.1);
    expect(environment.pointLights).toHaveLength(2);
    instance.destroy();
    expect(environment.pointLights).toEqual([other]);
  });

  test('rejects invalid data, undeclared environments and a borrowed resource of another kind', () => {
    expect(() => lightEffect({ radius: 0 })).toThrow('radius');
    expect(() => lightEffect({ intensity: -1 })).toThrow('intensity');
    expect(() => lightEffect({ cone: 1 } as never)).toThrow();
    expect(() => lightEffect({ radius: -5, data: { type: 'light3d', environment: 'scene' } } as never)).toThrow();
    expect(() => lightEffect({}, {})).toThrow('external');
    const instance = new VisualEffectInstance3D(lightEffect(), { resources: { scene: {} } });
    instance.update(0.1);
    expect(instance.outcome).toMatchObject({ status: 'failed' });
    expect(String((instance.outcome as { error?: unknown }).error)).toContain('SpatialEnvironment');
    instance.destroy();
  });
});

describe('shared execution and input reentrancy', () => {
  test('a nested execution and replay cannot execute a new run in the captured system dispatch', () => {
    const effects = new VisualEffectSystem3D({ root: new Node3D() });
    let calls = 0;
    const definition = define(createProbe(), {
      onExecute: () => {
        calls++;

        if (calls === 1) {
          second.replay();
          effects.execute({} as never);
        }
      },
    });
    effects.play(definition);
    const second = effects.play(definition);
    effects.execute({} as never);
    expect(calls).toBe(1);
    effects.execute({} as never);
    expect(calls).toBe(3);
    effects.destroy();
  });

  test('a handled input from an interrupted run cannot invalidate the new run seeking contract', () => {
    let calls = 0;
    const definition = define(createProbe(), {
      onTrigger: () => {
        calls++;
        expect(instance.trigger('impact')).toBe(0);
        instance.replay().update(0);
      },
    });
    const instance = new VisualEffectInstance3D(definition);
    instance.update(0);
    expect(instance.trigger('impact')).toBe(0);
    expect(calls).toBe(1);
    expect(() => instance.seek(0.1)).not.toThrow();
    instance.destroy();
  });
});

test('destroyed instances release their borrowed-resource lookup without destroying the resources', () => {
  const records: Array<ReadonlyMap<string, object>> = [];
  const type = probeType(createProbe());
  const resource = { destroy: vi.fn() };
  const definition = new VisualEffect3D({
    id: 'borrowed-release',
    resources: { shared: { type: 'external' } },
    timeline: [{ id: 'layer', at: 0, duration: 1, layer: { type: 'custom:probe', data: {} } }],
    layerTypes: [
      {
        ...type,
        instantiate(layer, context) {
          records.push(context.resources);

          if (!('data' in layer)) {
            throw new Error('Expected the custom probe layer.');
          }

          return type.instantiate(layer, context);
        },
      },
    ],
  });
  const instance = new VisualEffectInstance3D(definition, { resources: { shared: resource } });
  instance.update(0);
  expect(records[0]?.get('shared')).toBe(resource);
  instance.destroy();
  expect(records[0]?.size).toBe(0);
  expect(resource.destroy).not.toHaveBeenCalled();
});
