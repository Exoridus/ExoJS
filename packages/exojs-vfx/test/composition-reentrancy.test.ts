import { Container } from '@codexo/exojs';
import { describe, expect, test } from 'vitest';

import type { EffectLayerType } from '../src/composition/EffectLayerType';
import { VisualEffect } from '../src/composition/VisualEffect';
import { VisualEffectInstance } from '../src/composition/VisualEffectInstance';

interface Probe {
  readonly node: Container;
  advances: number;
  sets: number;
  destroys: number;
}

/** Custom code may synchronously request playback changes from any native hook. */
const fixture = (
  hook: (phase: 'instantiate' | 'set' | 'advance' | 'destroy', instance: VisualEffectInstance, probe: Probe, delta: number) => void,
  bindings = false,
) => {
  const probes: Probe[] = [];
  const type: EffectLayerType = {
    type: 'custom:reentrancy',
    analytic: false,
    validate: () => undefined,
    instantiate() {
      const probe = { node: new Container(), advances: 0, sets: 0, destroys: 0 };
      probes.push(probe);
      hook('instantiate', instance, probe, 0);

      return {
        node: probe.node,
        complete: false,
        advance(delta) {
          probe.advances++;
          expect(probe.destroys, 'advance must never run after owned resource teardown').toBe(0);
          hook('advance', instance, probe, delta);
        },
        set() {
          probe.sets++;
          expect(probe.destroys, 'set must never run after owned resource teardown').toBe(0);
          hook('set', instance, probe, 0);
        },
        destroy() {
          probe.destroys++;
          probe.node.destroy();
          hook('destroy', instance, probe, 0);
        },
      };
    },
  };
  const definition: VisualEffect = new VisualEffect({
    id: 'reentrant',
    parameters: { opacity: { type: 'number', default: 1, min: 0, max: 1 } },
    timeline: [
      {
        id: 'probe',
        at: 0,
        duration: 1,
        layer: { type: 'custom:reentrancy', data: {} },
        ...(bindings ? { bindings: [{ parameter: 'opacity', property: 'opacity' as const }] } : {}),
      },
    ],
    layerTypes: [type],
  });
  const instance = new VisualEffectInstance(definition);

  return { instance, probes };
};

describe('custom effect callback lifecycle boundaries', () => {
  test('replay during advance starts at zero and consumes none of the prior run delta', async () => {
    let replayed = false;
    const { instance, probes } = fixture((phase, target, _probe, delta) => {
      if (phase === 'advance' && delta > 0 && !replayed) {
        replayed = true;
        target.replay();
      }
    });
    instance.update(0);
    const previous = instance.finished;
    instance.update(0.125);
    expect(await previous).toEqual({ status: 'cancelled' });
    expect(instance.finished).not.toBe(previous);
    expect(instance.outcome).toBeUndefined();
    expect(instance.elapsed).toBe(0);
    expect(instance.pendingTime).toBe(0);
    expect(probes[0]?.destroys).toBe(1);
    instance.update(0);
    expect(probes).toHaveLength(2);
    expect(instance.layer('probe')).toBe(probes[1]?.node);
    instance.destroy();
  });

  test('cancellation during construction releases the just-returned runtime without adopting it', async () => {
    const { instance, probes } = fixture((phase, target) => {
      if (phase === 'instantiate') {
        target.cancel();
      }
    });
    instance.update(0);
    expect(await instance.finished).toEqual({ status: 'cancelled' });
    expect(probes).toHaveLength(1);
    expect(probes[0]?.destroys).toBe(1);
    expect(probes[0]?.advances).toBe(0);
    expect(probes[0]?.node.destroyed).toBe(true);
    expect(instance.layer('probe')).toBeUndefined();
    expect(instance.children).toHaveLength(0);
    instance.destroy();
    expect(probes[0]?.destroys).toBe(1);
  });

  test('cancellation from a parameter binding never advances the destroyed runtime', async () => {
    const { instance, probes } = fixture((phase, target) => {
      if (phase === 'set') {
        target.cancel();
      }
    }, true);
    instance.update(0);
    expect(await instance.finished).toEqual({ status: 'cancelled' });
    expect(probes[0]?.sets).toBe(1);
    expect(probes[0]?.advances).toBe(0);
    expect(probes[0]?.destroys).toBe(1);
    expect(instance.layer('probe')).toBeUndefined();
    instance.destroy();
  });

  test('replay from a binding does not resume a stale activation or complete the new run', async () => {
    let replayed = false;
    const { instance, probes } = fixture((phase, target) => {
      if (phase === 'set' && !replayed) {
        replayed = true;
        target.replay();
      }
    }, true);
    const previous = instance.finished;
    instance.update(0);
    expect(await previous).toEqual({ status: 'cancelled' });
    expect(instance.outcome).toBeUndefined();
    expect(instance.elapsed).toBe(0);
    expect(probes[0]?.destroys).toBe(1);
    expect(probes[0]?.advances).toBe(0);
    instance.update(0);
    expect(probes).toHaveLength(2);
    expect(instance.layer('probe')).toBe(probes[1]?.node);
    instance.destroy();
  });
  test('destruction rejects replay from custom teardown and settles its captured completion promise', async () => {
    const { instance, probes } = fixture((phase, target) => {
      if (phase === 'destroy') {
        target.replay();
      }
    });
    instance.update(0);
    const finished = instance.finished;
    instance.destroy();
    const outcome = await finished;
    expect(outcome.status).toBe('failed');
    expect(instance.finished).toBe(finished);
    expect(instance.destroyed).toBe(true);
    expect(probes).toHaveLength(1);
    expect(probes[0]?.destroys).toBe(1);
    expect(probes[0]?.node.destroyed).toBe(true);
    instance.destroy();
    expect(probes[0]?.destroys).toBe(1);
  });
});
