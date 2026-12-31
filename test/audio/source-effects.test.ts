import { AudioBus } from '#audio/AudioBus';
import { getAudioContext } from '#audio/audioContext';
import { AudioEffect, type AudioEffectDefinition } from '#audio/AudioEffect';
import { AudioSystem } from '#audio/AudioSystem';
import { BiquadEffect } from '#audio/BiquadEffect';
import { Sound } from '#audio/Sound';

class DeferredGain extends AudioEffect {
  public node: GainNode | null = null;
  public release!: () => void;
  public fail!: (error: Error) => void;

  public constructor(public value = 0.5) {
    super();
    this._deferSetup(async context => {
      await new Promise<void>((resolve, reject) => {
        this.release = resolve;
        this.fail = reject;
      });

      if (this.destroyed) {
        return;
      }

      this.node = context.createGain();
      this.node.gain.value = this.value;
    });
  }

  public get inputNode(): AudioNode {
    if (this.node === null) {
      throw new Error('Pending gain');
    }

    return this.node;
  }

  public get outputNode(): AudioNode {
    return this.inputNode;
  }

  public override snapshot(): AudioEffectDefinition {
    const value = this.value;

    return { instantiate: () => new DeferredGain(value) };
  }

  public override destroy(): void {
    this._teardown();
    this.node?.disconnect();
    this.node = null;
  }
}

const makeSound = (options = {}): Sound => new Sound({ duration: 2 } as AudioBuffer, options);

describe('Source effect composition', () => {
  const disposers: Array<() => void> = [];

  afterEach(() => {
    for (const dispose of disposers.splice(0).reverse()) {
      dispose();
    }

    vi.restoreAllMocks();
  });

  const fixture = (): { sound: Sound; system: AudioSystem } => {
    getAudioContext();
    const system = new AudioSystem();
    const sound = makeSound();
    disposers.push(
      () => system.destroy(),
      () => sound.destroy(),
    );

    return { sound, system };
  };

  test('each overlap owns a fresh instance and leaves its definition alive', async () => {
    const { sound, system } = fixture();
    const template = new BiquadEffect({ frequency: 700 });
    disposers.push(() => template.destroy());
    sound.effects = [template];
    const first = system.play(sound);
    const second = system.play(sound);
    await Promise.all([first.effectsReady, second.effectsReady]);
    expect(first.effects[0]).toBeInstanceOf(BiquadEffect);
    expect(first.effects[0]).not.toBe(template);
    expect(first.effects[0]).not.toBe(second.effects[0]);
    (first.effects[0] as BiquadEffect).frequency = 300;
    expect((second.effects[0] as BiquadEffect).frequency).toBe(700);
    expect(template.frequency).toBe(700);
    const owned = first.effects[0];
    first.stop();
    expect(owned.destroyed).toBe(true);
    expect(template.destroyed).toBe(false);
    expect(second.ended).toBe(false);
  });

  test('undefined inherits, explicit lists replace, and an empty list leaves bus effects intact', () => {
    const { sound, system } = fixture();
    const filter = new BiquadEffect({ frequency: 700 });
    const override = new BiquadEffect({ frequency: 1700 });
    const busEffect = new BiquadEffect();
    const bus = new AudioBus('effects-test', { effects: [busEffect] });
    disposers.push(
      () => filter.destroy(),
      () => override.destroy(),
      () => busEffect.destroy(),
      () => bus.destroy(),
    );
    sound.effects = [filter];
    expect(system.play(sound, { effects: undefined }).effects).toHaveLength(1);
    expect((system.play(sound, { effects: [override] }).effects[0] as BiquadEffect).frequency).toBe(1700);
    expect(system.play(sound, { effects: [], bus }).effects).toHaveLength(0);
    expect(bus.effects).toEqual([busEffect]);
  });

  test('clip and sprite defaults reuse definitions without sharing runtime state', () => {
    const { sound, system } = fixture();
    const template = new BiquadEffect({ frequency: 900 });
    disposers.push(() => template.destroy());
    sound.effects = [template];
    sound.addSprite('hit', { start: 0, end: 1 });
    const clip = sound.clip(0, 1);
    disposers.push(() => clip.destroy());
    const one = system.play(clip);
    const two = system.play(sound.sprite('hit'));
    expect((one.effects[0] as BiquadEffect).frequency).toBe(900);
    expect(one.effects[0]).not.toBe(two.effects[0]);
  });

  test('snapshot captures parameters and order before asynchronous setup', async () => {
    const { sound, system } = fixture();
    const one = new DeferredGain(0.25);
    const two = new DeferredGain(0.75);
    disposers.push(
      () => one.destroy(),
      () => two.destroy(),
    );
    sound.effects = [one, two];
    const voice = system.play(sound);
    const [first, second] = voice.effects as readonly DeferredGain[];
    one.value = 1;
    sound.effects = [];
    let installed = false;
    const ready = voice.effectsReady.then(() => {
      installed = true;
    });
    second.release();
    await second.ready;
    expect(installed).toBe(false);
    first.release();
    await ready;
    expect(voice.effects).toEqual([first, second]);
    expect(first.node?.gain.value).toBe(0.25);
    expect(second.node?.gain.value).toBe(0.75);
  });

  test('pending borrowed inserts can be added synchronously and removed without late reconnection', async () => {
    const { sound, system } = fixture();
    const voice = system.play(sound);
    const pending = new DeferredGain();
    disposers.push(() => pending.destroy());
    expect(() => voice.addEffect(pending)).not.toThrow();
    const output = voice.processedOutput;
    const connect = vi.spyOn(voice.output, 'connect');
    voice.removeEffect(pending);
    await voice.effectsReady;
    connect.mockClear();
    pending.release();
    await pending.ready;
    await Promise.resolve();
    expect(voice.effects).toEqual([]);
    expect(voice.processedOutput).toBe(output);
    expect(connect).not.toHaveBeenCalled();
    expect(pending.destroyed).toBe(false);
  });

  test('borrowed runtime instances reject simultaneous attachment to another chain', () => {
    const { sound, system } = fixture();
    const effect = new BiquadEffect();
    const bus = new AudioBus('exclusive');
    disposers.push(
      () => effect.destroy(),
      () => bus.destroy(),
    );
    const voice = system.play(sound);
    voice.addEffect(effect);
    expect(() => bus.addEffect(effect)).toThrow(/already attached/);
    voice.removeEffect(effect);
    expect(() => bus.addEffect(effect)).not.toThrow();
    bus.destroy();
    expect(effect.destroyed).toBe(false);
  });

  test('an async failure reports its effect and rejects installation while the voice remains controllable', async () => {
    const { sound, system } = fixture();
    const voice = system.play(sound);
    const effect = new DeferredGain();
    disposers.push(() => effect.destroy());
    voice.addEffect(effect);
    const onError = vi.fn();
    voice.onEffectError.add(onError);
    const ready = voice.effectsReady.catch((error: unknown) => error);
    effect.fail(new Error('cannot load'));
    expect(await ready).toMatchObject({ message: 'cannot load' });
    expect(onError).toHaveBeenCalledWith(effect, expect.objectContaining({ message: 'cannot load' }));
    expect(voice.ended).toBe(false);
    voice.removeEffect(effect);
    await expect(voice.effectsReady).resolves.toBeUndefined();
  });

  test('preparation builds the actual graph without starting or advancing the source', async () => {
    const { sound, system } = fixture();
    const template = new DeferredGain(0.25);
    disposers.push(() => template.destroy());
    const context = getAudioContext();
    const original = context.createBufferSource.bind(context);
    const starts: Array<ReturnType<typeof vi.spyOn>> = [];
    vi.spyOn(context, 'createBufferSource').mockImplementation(() => {
      const source = original();
      starts.push(vi.spyOn(source, 'start'));

      return source;
    });
    const prepared = system.prepare(sound, { effects: [template] });
    expect(starts.every(start => start.mock.calls.length === 0)).toBe(true);
    expect(() => prepared.start()).toThrow(/ready/);
    const effect = prepared.voice.effects[0] as DeferredGain;
    effect.release();
    await prepared.ready;
    expect(starts.every(start => start.mock.calls.length === 0)).toBe(true);
    const voice = prepared.start();
    expect(voice).toBe(prepared.voice);
    expect(voice.effects[0]).toBe(effect);
    expect(starts.reduce((count, start) => count + start.mock.calls.length, 0)).toBe(1);
  });

  test('cancelling preparation releases owned effects and never starts after late completion', async () => {
    const { sound, system } = fixture();
    const template = new DeferredGain();
    disposers.push(() => template.destroy());
    const prepared = system.prepare(sound, { effects: [template] });
    const effect = prepared.voice.effects[0] as DeferredGain;
    const rejected = prepared.ready.catch((error: unknown) => error);
    prepared.cancel();
    effect.release();
    expect(await rejected).toMatchObject({ name: 'AbortError' });
    expect(prepared.voice.ended).toBe(true);
    expect(effect.destroyed).toBe(true);
    expect(() => prepared.start()).toThrow();
  });

  test('aborting while a delegated insert is pending releases the graph and rejects with the abort reason', async () => {
    const { sound, system } = fixture();
    const template = new DeferredGain();
    disposers.push(() => template.destroy());
    const controller = new AbortController();
    const prepared = system.prepare(
      {
        effects: [template],
        createVoice: sound.createVoice.bind(sound),
        createPreparedVoice: sound.createPreparedVoice.bind(sound),
      },
      { signal: controller.signal },
    );
    const effect = prepared.voice.effects[0] as DeferredGain;
    const reason = new Error('left scene');
    controller.abort(reason);
    effect.release();
    await expect(prepared.ready).rejects.toBe(reason);
    expect(effect.destroyed).toBe(true);
    expect(prepared.voice.ended).toBe(true);
    expect(() => prepared.start()).toThrow(/cancelled/);
  });

  test('prepared playback waits for inserts on its shared bus as well', async () => {
    const { sound, system } = fixture();
    const effect = new DeferredGain();
    const bus = new AudioBus('prepared-bus', { effects: [effect], parent: system.sound });
    disposers.push(
      () => effect.destroy(),
      () => bus.destroy(),
    );
    const prepared = system.prepare(sound, { bus });
    let ready = false;
    void prepared.ready.then(() => {
      ready = true;
    });
    await prepared.voice.effectsReady;
    await Promise.resolve();
    expect(ready).toBe(false);
    effect.release();
    await prepared.ready;
    expect(prepared.start().bus).toBe(bus);
  });

  test.each(['pending', 'failed'] as const)('prepared playback ignores an abandoned %s bus after rerouting', async originalState => {
    const { sound, system } = fixture();
    const originalInsert = new DeferredGain();
    const currentInsert = new DeferredGain();
    const original = new AudioBus('original', { effects: [originalInsert] });
    const current = new AudioBus('current', { effects: [currentInsert] });
    disposers.push(
      () => originalInsert.destroy(),
      () => currentInsert.destroy(),
      () => original.destroy(),
      () => current.destroy(),
    );
    const prepared = system.prepare(sound, { bus: original });
    const ready = vi.fn();
    const failed = vi.fn();
    void prepared.ready.then(ready, failed);
    await prepared.voice.effectsReady;

    prepared.voice.bus = current;

    if (originalState === 'failed') {
      originalInsert.fail(new Error('abandoned route failed'));
    }

    await Promise.resolve();
    expect(ready).not.toHaveBeenCalled();
    expect(() => prepared.start()).toThrow(/ready/);
    currentInsert.release();
    await vi.waitFor(() => expect(ready).toHaveBeenCalledOnce(), { timeout: 500 });
    expect(failed).not.toHaveBeenCalled();
    expect(prepared.start().bus).toBe(current);
  });

  test('a throwing owned effect teardown still ends and unregisters its voice', () => {
    const { sound, system } = fixture();
    class ThrowingEffect extends BiquadEffect {
      public override snapshot(): AudioEffectDefinition {
        return { instantiate: () => new ThrowingEffect() };
      }

      public override destroy(): void {
        super.destroy();

        throw new Error('teardown failed');
      }
    }
    const template = new ThrowingEffect();
    disposers.push(() => {
      try {
        template.destroy();
      } catch {
        /* Expected fixture teardown. */
      }
    });
    const unregister = vi.spyOn(system, '_unregisterVoice');
    const voice = system.play(sound, { effects: [template] });
    const end = vi.fn();
    voice.onEnd.add(end);
    expect(() => voice.stop()).toThrow('teardown failed');
    expect(voice.ended).toBe(true);
    expect(unregister).toHaveBeenCalledWith(voice);
    expect(end).toHaveBeenCalledOnce();
    expect(() => voice.stop()).not.toThrow();
  });
});
