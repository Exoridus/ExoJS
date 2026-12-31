import { Container } from '@codexo/exojs/rendering';
import { GpuParticleProgram, ParticleSystem } from '@codexo/exojs/vfx';
import { afterEach, describe, expect, test, vi } from 'vitest';

import type { EffectLayerType } from '../../../src/vfx/composition/EffectLayerType';
import { GpuParticleEffectLayerType } from '../../../src/vfx/composition/GpuParticleEffectLayerType';
import { VisualEffect } from '../../../src/vfx/composition/VisualEffect';
import { VisualEffectInstance, type VisualEffectPlayOptions } from '../../../src/vfx/composition/VisualEffectInstance';

const definition = new VisualEffect({
  id: 'seek',
  parameters: { intensity: { type: 'number', default: 40, min: 0, max: 200 } },
  cues: [{ id: 'mid', at: 0.5 }],
  timeline: [
    {
      id: 'burst',
      at: 0,
      duration: 0.3,
      layer: {
        type: 'particles',
        simulation: 'cpu',
        capacity: 256,
        burst: 24,
        rate: 30,
        lifetime: [0.4, 1.2],
        speed: [20, 80],
        size: [1, 3],
        modules: [
          { type: 'force', x: 0, y: 60 },
          { type: 'drag', value: 0.5 },
        ],
      },
      bindings: [{ parameter: 'intensity', property: 'rate' }],
    },
    // Starts off the 1/60-second grid, so replay must reproduce split boundary steps.
    {
      id: 'trail',
      at: 0.37,
      duration: 0.8,
      layer: { type: 'particles', simulation: 'cpu', space: 'world', capacity: 256, rate: 50, lifetime: 0.6, speed: [10, 30] },
    },
    { id: 'ring', at: 0, duration: 1, layer: { type: 'ring', radius: 10 } },
  ],
});

type Options = VisualEffectPlayOptions<typeof definition.document.parameters>;

const create = (options: Options = {}): VisualEffectInstance<typeof definition.document.parameters> => {
  const instance = new VisualEffectInstance(definition, { seed: 7, ...options });
  new Container().setPosition(40, 25).addChild(instance);

  return instance;
};

const snapshot = (instance: VisualEffectInstance<typeof definition.document.parameters>) =>
  ['burst', 'trail'].map(id => {
    const node = instance.layer(id) as ParticleSystem | undefined;

    if (node === undefined) {
      return null;
    }

    const storage = node._storage;

    return { count: node.aliveCount, x: [...storage.posX.subarray(0, storage.count)], y: [...storage.posY.subarray(0, storage.count)] };
  });

const straight = (time: number, options: Options = {}) => {
  const instance = create(options);
  const frames = Math.floor(time * 60 + 1e-6);

  for (let frame = 0; frame < frames; frame++) {
    instance.update(1 / 60);
  }

  if (time - frames / 60 > 1e-9) {
    instance.update(time - frames / 60);
  }

  const state = snapshot(instance);
  instance.destroy();

  return state;
};

const counted = <T>(run: () => T): { result: T; updates: number } => {
  const spy = vi.spyOn(ParticleSystem.prototype, 'update');
  const result = run();
  const updates = spy.mock.calls.length;
  spy.mockRestore();

  return { result, updates };
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe('stateful particle seek', () => {
  test('equals straight 1/60-second playback, on and off the frame grid', () => {
    for (const time of [0.5, 0.712, 1.15]) {
      const instance = create();
      instance.update(0.25);
      instance.seek(time);
      const expected = straight(time);
      expect(expected[0]!.count).toBeGreaterThan(0);
      expect(snapshot(instance)).toEqual(expected);
      expect(instance.elapsed).toBeCloseTo(time, 9);
      instance.destroy();
    }
  });

  test('reuses checkpoints captured by earlier seeks and replays fewer steps', () => {
    const fromZero = counted(() => {
      const instance = create();
      instance.seek(0.9);

      return instance;
    });
    const instance = create({ checkpointInterval: 0.25 });
    instance.seek(1);
    const exact = counted(() => instance.seek(1));
    const nearby = counted(() => instance.seek(0.9));
    expect(snapshot(instance)).toEqual(straight(0.9));
    expect(snapshot(instance)).toEqual(snapshot(fromZero.result));
    expect(nearby.updates).toBeLessThan(fromZero.updates / 3);
    expect(exact.updates).toBeLessThan(nearby.updates);
    instance.seek(1.15);
    expect(snapshot(instance)).toEqual(straight(1.15));

    instance.parameters.intensity = 120;
    const changed = counted(() => instance.seek(0.9));
    expect(changed.updates).toBeGreaterThanOrEqual(fromZero.updates);
    expect(snapshot(instance)).toEqual(straight(0.9, { parameters: { intensity: 120 } }));
    fromZero.result.destroy();
    instance.destroy();
  });

  test('bounds retained checkpoints and replay work, failing before any state changes', () => {
    const baseline = counted(() => create().seek(0.35));
    const bounded = create({ checkpointInterval: 0.1, maxCheckpoints: 2 });
    bounded.seek(1);
    expect(counted(() => bounded.seek(0.95)).updates).toBeLessThan(baseline.updates);
    // Eviction keeps the retained checkpoints spread over time, so an early one survives.
    expect(counted(() => bounded.seek(0.35)).updates).toBeLessThan(baseline.updates);
    expect(snapshot(bounded)).toEqual(straight(0.35));
    baseline.result.destroy();
    bounded.destroy();

    const limited = create({ maxSeekSteps: 30, checkpointInterval: 0.25 });
    limited.update(0.1);
    const layer = limited.layer('burst');
    const elapsed = limited.elapsed;
    expect(() => limited.seek(0.75)).toThrow(new RangeError('Seeking needs 45 replay updates; maxSeekSteps is 30.'));
    expect(limited.layer('burst')).toBe(layer);
    expect(limited.elapsed).toBe(elapsed);
    limited.seek(0.5);
    limited.seek(0.75);
    expect(snapshot(limited)).toEqual(straight(0.75));
    limited.destroy();
    expect(() => new VisualEffectInstance(definition, { maxSeekSteps: 0 })).toThrow(RangeError);
    expect(() => new VisualEffectInstance(definition, { checkpointInterval: -1 })).toThrow(RangeError);

    const stopped = create();
    stopped.update(0.1).stop();
    expect(() => stopped.seek(0.2)).toThrow('draining');
    stopped.destroy();
  });

  test('dispatches no cues, preserves pause and rejects shared or non-replayable stateful layers', () => {
    const instance = create();
    const cues = vi.fn();
    instance.onCue.add(cues);
    instance.pause().seek(0.8);
    expect(instance.state).toBe('paused');
    instance.resume().update(0.1);
    expect(cues).not.toHaveBeenCalled();
    instance.cancel();
    expect(() => instance.seek(0)).toThrow('Replay a settled');
    instance.destroy();

    const stateful: EffectLayerType = {
      type: 'custom:stateful',
      analytic: false,
      validate() {},
      instantiate: () => ({ node: new Container(), complete: false, advance() {}, set() {}, destroy() {} }),
    };
    const custom = new VisualEffectInstance(
      new VisualEffect({
        id: 'custom',
        layerTypes: [stateful],
        timeline: [{ id: 'state', at: 0, duration: 1, layer: { type: 'custom:stateful', data: {} } }],
      }),
    );
    expect(() => custom.seek(0.5)).toThrow('cannot seek');
    custom.destroy();

    const timeline = [
      {
        id: 'sparks',
        at: 0,
        duration: 0.5,
        layer: { type: 'gpu-particles', capacity: 64, program: { stages: [{ lifetime: 0.5 }] }, emissions: [{ at: 0, count: 8 }] },
      },
    ] as const;
    // A private device population replays; the device itself is exercised by the WebGPU suite.
    const device = new VisualEffectInstance(new VisualEffect({ id: 'device', layerTypes: [new GpuParticleEffectLayerType()], timeline }));
    expect(() => device.seek(0.1)).not.toThrow();
    device.destroy();

    const pool = new ParticleSystem({
      capacity: 64,
      simulationSpace: 'world',
      gpuProgram: new GpuParticleProgram({ stages: [{ lifetime: 0.5 }] }),
    });
    const pooled = new VisualEffectInstance(
      new VisualEffect({ id: 'pooled', layerTypes: [new GpuParticleEffectLayerType({ pools: [pool] })], timeline }),
    );
    expect(() => pooled.seek(0.1)).toThrow('cannot seek');
    pooled.destroy();
    pool.destroy();
  });
});
