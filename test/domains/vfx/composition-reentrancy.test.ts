import { type Application, Component, Scene, SceneDirector, Signal, Time } from '@codexo/exojs';
import { Container } from '@codexo/exojs/rendering';
import { describe, expect, test, vi } from 'vitest';

import type { EffectLayerType } from '../../../src/vfx/composition/EffectLayerType';
import { VisualEffect } from '../../../src/vfx/composition/VisualEffect';
import { VisualEffectInstance } from '../../../src/vfx/composition/VisualEffectInstance';
import { VisualEffectSystem } from '../../../src/vfx/composition/VisualEffectSystem';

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

const ownedDefinition = (onDestroy: () => void = () => {}) => {
  const probes: Probe[] = [];
  const type: EffectLayerType = {
    type: 'custom:owned',
    analytic: false,
    validate: () => undefined,
    instantiate() {
      const probe: Probe = { node: new Container(), advances: 0, sets: 0, destroys: 0 };
      probes.push(probe);

      return {
        node: probe.node,
        complete: false,
        advance() {
          probe.advances++;
        },
        set() {
          probe.sets++;
        },
        destroy() {
          probe.destroys++;
          probe.node.destroy();
          onDestroy();
        },
      };
    },
  };
  const definition = new VisualEffect({
    id: 'owned',
    timeline: [{ id: 'probe', at: 0, duration: 1, layer: { type: 'custom:owned', data: {} } }],
    layerTypes: [type],
  });

  return { definition, probes };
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

  test.each(['play', 'replay'] as const)('system detachment rejects %s from custom teardown even with an explicit root', async action => {
    const root = new Container();
    const system = new VisualEffectSystem({ root });
    let armed = false;
    const { definition, probes } = ownedDefinition(() => {
      if (armed) {
        armed = false;
        system.onDetach();

        if (action === 'play') {
          system.play(definition);
        } else {
          owner.replay();
        }
      }
    });
    const owner = system.play(definition);
    const other = system.play(definition);
    const finished = owner.finished;
    const run = owner._runId;
    armed = true;
    system.onDetach();
    expect(system.activeCount).toBe(0);
    expect(root.children).toHaveLength(0);
    expect(probes).toHaveLength(2);
    expect(probes.map(probe => probe.destroys)).toEqual([1, 1]);
    expect(owner.finished).toBe(finished);
    expect(owner._runId).toBe(run);
    expect((await finished).status).toBe('failed');
    expect((await other.finished).status).toBe('cancelled');
    expect(root.destroyed).toBe(false);

    // Explicit-root manual playback becomes available again only after teardown returns.
    owner.replay();
    expect(system.activeCount).toBe(1);
    expect(probes).toHaveLength(3);
    system.destroy();
    other.destroy();
    root.destroy();
  });

  test('native scene-removal callbacks may replay without replacing old resource ownership', async () => {
    const errors: Error[] = [];
    const onError = new Signal<[Error]>();
    onError.add(error => errors.push(error));
    const app = {
      loader: { _releaseScope: vi.fn() },
      interaction: { attachRoot: vi.fn(), detachRoot: vi.fn(), attachUIRoot: vi.fn(), detachUIRoot: vi.fn() },
      onError,
    } as unknown as Application;
    class EffectScene extends Scene {}

    const director = new SceneDirector(app, { main: EffectScene });
    await director.change(EffectScene);
    const scene = director.currentScene!;
    const system = new VisualEffectSystem();
    scene.systems.add(system);
    const { definition, probes } = ownedDefinition();
    const instance = system.play(definition);
    let armed = false;

    class ReplayOnRemoval extends Component<VisualEffectInstance> {
      protected override onSceneChange(previous: Scene | null): void {
        if (previous !== null && this.scene === null && armed) {
          armed = false;
          this.node.replay();
        }
      }
    }

    const observer = instance.addComponent(new ReplayOnRemoval());
    expect(observer.scene).toBe(scene);
    const previous = instance.finished;
    armed = true;
    instance.cancel();
    expect(await previous).toEqual({ status: 'cancelled' });
    expect(errors).toEqual([]);
    expect(instance.finished).not.toBe(previous);
    expect(instance.outcome).toBeUndefined();
    expect(instance.parent).toBe(scene.root);
    expect(observer.scene).toBe(scene);
    expect(system.activeCount).toBe(1);
    expect(probes).toHaveLength(2);
    expect(probes[0]?.destroys).toBe(1);
    expect(probes[1]?.destroys).toBe(0);
    expect(instance.layer('probe')).toBe(probes[1]?.node);
    expect(instance.children).toEqual([probes[1]?.node]);
    const advances = probes[1]!.advances;
    system.update(Time.seconds(1 / 60));
    expect(probes[1]!.advances).toBeGreaterThan(advances);
    system.destroy();
    director.destroy();
    expect(probes.map(probe => probe.destroys)).toEqual([1, 1]);
  });

  test('system destruction releases every instance before rethrowing a native component teardown failure', async () => {
    const root = new Container();
    const system = new VisualEffectSystem({ root });
    const { definition, probes } = ownedDefinition();
    const first = system.play(definition);
    const second = system.play(definition);
    const sentinel = new Error('native component teardown');

    class ThrowOnDestroy extends Component {
      protected override onDestroy(): void {
        throw sentinel;
      }
    }

    first.addComponent(new ThrowOnDestroy());
    expect(() => system.destroy()).toThrow(sentinel);
    expect(first.destroyed).toBe(true);
    expect(second.destroyed).toBe(true);
    expect(system.activeCount).toBe(0);
    expect(root.children).toHaveLength(0);
    expect(probes.map(probe => probe.destroys)).toEqual([1, 1]);
    expect(await first.finished).toEqual({ status: 'cancelled' });
    expect(await second.finished).toEqual({ status: 'cancelled' });
    expect(() => system.destroy()).not.toThrow();
    expect(root.destroyed).toBe(false);
    root.destroy();
  });
});
