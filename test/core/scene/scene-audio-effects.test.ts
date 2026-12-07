import { getAudioContext } from '#audio/audioContext';
import { AudioEffect, type AudioEffectDefinition } from '#audio/AudioEffect';
import { AudioSystem } from '#audio/AudioSystem';
import { BiquadEffect } from '#audio/BiquadEffect';
import type { Playable, Voice } from '#audio/Playable';
import { Sound } from '#audio/Sound';
import type { Application } from '#core/Application';
import { logger } from '#core/Logger';
import { SceneAudio } from '#core/scene/SceneAudio';
import { SceneState } from '#core/scene/SceneState';

const setupGate = (): { promise: Promise<void>; resolve(): void; reject(error: Error): void } => {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((complete, fail) => {
    resolve = complete;
    reject = fail;
  });

  return { promise, resolve, reject };
};

const effectsInstalled = (voice: Voice): boolean => (voice as Voice & { readonly _effectsInstalled: boolean })._effectsInstalled;

class WaitingEffect extends AudioEffect {
  private _node: GainNode | null = null;

  public constructor(
    private readonly _wait: Promise<void>,
    private readonly _created: WaitingEffect[],
  ) {
    super();
    this._deferSetup(context => {
      this._node = context.createGain();

      return this._wait;
    });
  }

  public get inputNode(): AudioNode {
    return this._node!;
  }

  public get outputNode(): AudioNode {
    return this._node!;
  }

  public override snapshot(): AudioEffectDefinition {
    const wait = this._wait;
    const created = this._created;

    return {
      instantiate: () => {
        const effect = new WaitingEffect(wait, created);

        created.push(effect);

        return effect;
      },
    };
  }

  public override destroy(): void {
    this._teardown();
    this._node?.disconnect();
    this._node = null;
  }
}

const fixture = () => {
  getAudioContext();

  const system = new AudioSystem();
  const sound = new Sound({ duration: 12 } as AudioBuffer);
  const audio = new SceneAudio({ audio: system } as unknown as Application, () => SceneState.Ready);

  return {
    system,
    sound,
    audio,
    dispose: (): void => {
      audio.destroy();
      sound.destroy();
      system.destroy();
    },
  };
};

describe('SceneAudio deferred effect surface', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  test('captures definition values at the request and resolves the original readiness promise after installation', async () => {
    const f = fixture();
    const definition = new BiquadEffect({ frequency: 1200 });
    const effects = [definition];
    const voice = f.audio.play(f.sound, { effects });

    expect(voice.effectsReady).toBeInstanceOf(Promise);
    const ready = voice.effectsReady;
    const view = voice.effects;

    expect(view).toHaveLength(0);
    expect(() => voice.processedOutput).toThrow(/deferred/);
    definition.frequency = 4800;
    effects.length = 0;
    f.audio._flushPending();
    await ready;

    expect(view).toHaveLength(1);
    const runtime = view[0] as BiquadEffect;

    expect(runtime).not.toBe(definition);
    expect(runtime.frequency).toBe(1200);
    expect(voice.processedOutput).not.toBe(voice.output);
    voice.stop();
    expect(runtime.destroyed).toBe(true);
    expect(definition.destroyed).toBe(false);

    definition.destroy();
    f.dispose();
  });

  test('exposes buffered borrowed inserts and keeps the view live across activation', async () => {
    const f = fixture();
    const borrowed = new BiquadEffect({ frequency: 900 });
    const removed = new BiquadEffect({ frequency: 700 });
    const late = new BiquadEffect({ frequency: 500 });
    const voice = f.audio.play(f.sound);
    const view = voice.effects;

    voice.addEffect(borrowed).addEffect(removed).removeEffect(removed);
    expect(view).toEqual([borrowed]);
    f.audio._flushPending();
    await voice.effectsReady;
    expect(view).toEqual([borrowed]);
    voice.addEffect(late);
    await voice.effectsReady;
    expect(view).toEqual([borrowed, late]);
    voice.stop();
    expect(view).toHaveLength(0);
    expect(borrowed.destroyed).toBe(false);
    expect(removed.destroyed).toBe(false);
    expect(late.destroyed).toBe(false);

    borrowed.destroy();
    removed.destroy();
    late.destroy();
    f.dispose();
  });

  test('reserves deferred borrowed inserts until removal or cancellation', () => {
    const f = fixture();
    const effect = new BiquadEffect();
    const first = f.audio.play(f.sound);
    const second = f.audio.play(f.sound);
    const bus = f.system.sound;

    try {
      first.addEffect(effect);
      expect(() => second.addEffect(effect)).toThrow(/already attached/);
      expect(() => first.addEffect(effect)).toThrow(/already attached/);
      expect(() => bus.addEffect(effect)).toThrow(/already attached/);
      expect(first.effects).toEqual([effect]);
      expect(second.effects).toEqual([]);

      first.stop();
      expect(effect.destroyed).toBe(false);
      second.addEffect(effect).removeEffect(effect);
      expect(bus.addEffect(effect).effects).toEqual([effect]);
    } finally {
      f.dispose();
      effect.destroy();
    }
  });

  test('rejects a bus-owned insert before deferred playback activates', () => {
    const f = fixture();
    const effect = new BiquadEffect();
    const voice = f.audio.play(f.sound);
    const bus = f.system.sound;

    try {
      bus.addEffect(effect);
      expect(() => voice.addEffect(effect)).toThrow(/already attached/);
      expect(voice.effects).toEqual([]);

      bus.removeEffect(effect);
      voice.addEffect(effect);
      f.audio._flushPending();
      expect(voice.effects).toEqual([effect]);
      expect(() => bus.addEffect(effect)).toThrow(/already attached/);

      voice.stop();
      expect(effect.destroyed).toBe(false);
      expect(bus.addEffect(effect).effects).toEqual([effect]);
    } finally {
      f.dispose();
      effect.destroy();
    }
  });

  test('attaches effects added during deferred follow replay and releases them on stop', async () => {
    const f = fixture();
    const effect = new BiquadEffect();
    const source: Playable = {
      createVoice: (system, options) => {
        const real = f.sound.createVoice(system, options);
        const follow = real.follow.bind(real);

        real.follow = target => {
          voice.addEffect(effect);

          return follow(target);
        };

        return real;
      },
    };
    const voice = f.audio.play(source);
    const bus = f.system.sound;

    try {
      voice.follow(null);
      f.audio._flushPending();
      await voice.effectsReady;
      expect(voice.effects).toEqual([effect]);
      expect(() => bus.addEffect(effect)).toThrow(/already attached/);

      voice.stop();
      expect(effect.destroyed).toBe(false);
      expect(bus.addEffect(effect).effects).toEqual([effect]);
    } finally {
      f.dispose();
      effect.destroy();
    }
  });

  test('does not report runtime readiness when only the definition has finished', async () => {
    const f = fixture();
    const gate = setupGate();
    const created: WaitingEffect[] = [];
    const definition = new WaitingEffect(gate.promise, created);
    const voice = f.audio.play(f.sound, { effects: [definition] });
    let installed = false;
    const ready = voice.effectsReady.then(() => {
      installed = true;
    });

    gate.resolve();
    await definition.ready;
    expect(installed).toBe(false);
    expect(created).toHaveLength(0);
    f.audio._flushPending();
    await ready;
    expect(installed).toBe(true);
    expect(created).toHaveLength(1);

    definition.destroy();
    f.dispose();
  });

  test('reports native effect installation across activation, later inserts and ending', async () => {
    const f = fixture();
    const gate = setupGate();
    const definition = new WaitingEffect(gate.promise, []);
    const voice = f.audio.play(f.sound, { effects: [definition] });

    expect(effectsInstalled(voice)).toBe(false);
    f.audio._flushPending();
    expect(effectsInstalled(voice)).toBe(false);
    gate.resolve();
    await voice.effectsReady;
    expect(effectsInstalled(voice)).toBe(true);

    const nextGate = setupGate();
    const later = new WaitingEffect(nextGate.promise, []);

    voice.addEffect(later);
    expect(effectsInstalled(voice)).toBe(false);
    nextGate.resolve();
    await voice.effectsReady;
    expect(effectsInstalled(voice)).toBe(true);
    voice.stop();
    expect(effectsInstalled(voice)).toBe(false);

    definition.destroy();
    later.destroy();
    f.dispose();
  });

  test('supports a custom voice without a native installation guard after its effects are ready', async () => {
    const f = fixture();
    const source: Playable = {
      createVoice: (system, options) =>
        new Proxy(f.sound.createVoice(system, options), {
          get: (target, key, receiver) => (key === '_effectsInstalled' ? undefined : Reflect.get(target, key, receiver)),
        }),
    };
    const voice = f.audio.play(source);

    expect(effectsInstalled(voice)).toBe(false);
    f.audio._flushPending();
    await voice.effectsReady;
    expect(effectsInstalled(voice)).toBe(true);
    voice.stop();
    expect(effectsInstalled(voice)).toBe(false);
    f.dispose();
  });

  test('cancellation before activation rejects readiness without creating effect runtimes', async () => {
    const f = fixture();
    const gate = setupGate();
    const created: WaitingEffect[] = [];
    const definition = new WaitingEffect(gate.promise, created);
    const voice = f.audio.play(f.sound, { effects: [definition] });
    const ready = voice.effectsReady;

    voice.stop();
    expect(effectsInstalled(voice)).toBe(false);
    await expect(ready).rejects.toMatchObject({ name: 'AbortError' });
    gate.resolve();
    await definition.ready;
    f.audio._flushPending();
    expect(created).toHaveLength(0);
    expect(voice.ended).toBe(true);
    expect(() => voice.processedOutput).toThrow(/deferred/);

    definition.destroy();
    f.dispose();
  });

  test('cancellation after activation rejects readiness and late setup cannot reconnect', async () => {
    const f = fixture();
    const gate = setupGate();
    const created: WaitingEffect[] = [];
    const definition = new WaitingEffect(gate.promise, created);
    const voice = f.audio.play(f.sound, { effects: [definition] });
    const ready = voice.effectsReady;

    f.audio._flushPending();
    const runtime = created[0]!;
    const connect = vi.spyOn(runtime.outputNode, 'connect');

    voice.stop();
    await expect(ready).rejects.toMatchObject({ name: 'AbortError' });
    expect(runtime.destroyed).toBe(true);
    gate.resolve();
    await definition.ready;
    expect(connect).not.toHaveBeenCalled();
    expect(voice.ended).toBe(true);

    definition.destroy();
    f.dispose();
  });

  test('forwards runtime setup failure and later readiness follows current inserts', async () => {
    const f = fixture();
    const gate = setupGate();
    const created: WaitingEffect[] = [];
    const definition = new WaitingEffect(gate.promise, created);
    const voice = f.audio.play(f.sound, { effects: [definition] });
    const ready = voice.effectsReady;
    const failed = vi.fn();
    const failure = new Error('setup failed');

    vi.spyOn(logger, 'error').mockImplementation(() => {});
    voice.onEffectError.add(failed);
    f.audio._flushPending();
    gate.reject(failure);
    await expect(ready).rejects.toBe(failure);
    expect(failed).toHaveBeenCalledWith(created[0], failure);
    await expect(voice.effectsReady).rejects.toBe(failure);
    voice.removeEffect(created[0]!);
    await voice.effectsReady;
    expect(voice.effects).toHaveLength(0);

    definition.destroy();
    f.dispose();
  });
});
