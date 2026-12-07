import { AudioBus } from '#audio/AudioBus';
import { getAudioContext } from '#audio/audioContext';
import { AudioEffect } from '#audio/AudioEffect';
import { AudioEffectChain } from '#audio/AudioEffectChain';
import { AudioSystem } from '#audio/AudioSystem';
import { BiquadEffect } from '#audio/BiquadEffect';
import { Sound } from '#audio/Sound';
import { logger } from '#core/Logger';

import { mutable } from '../support/mutable';

class FailingConnectionEffect extends AudioEffect {
  private readonly _input: GainNode;
  private readonly _output: GainNode;
  public finish!: () => void;

  public constructor() {
    super();
    const context = getAudioContext();
    this._input = context.createGain();
    this._output = context.createGain();
    this._deferSetup(
      () =>
        new Promise<void>(resolve => {
          this.finish = resolve;
        }),
    );
  }

  public get inputNode(): AudioNode {
    return this._input;
  }

  public get outputNode(): AudioNode {
    return this._output;
  }

  public override destroy(): void {
    this._teardown();
    this._input.disconnect();
    this._output.disconnect();
  }
}

describe('audio composition ownership and scheduling regressions', () => {
  const cleanups: Array<() => void> = [];

  beforeEach(() => {
    mutable(getAudioContext()).currentTime = 0;
    vi.spyOn(logger, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    for (const cleanup of cleanups.splice(0).reverse()) {
      cleanup();
    }

    vi.restoreAllMocks();
    mutable(getAudioContext()).currentTime = 0;
  });

  it('destroys a newly owned runtime once when graph installation throws', () => {
    const runtime = new BiquadEffect();
    const destroy = vi.spyOn(runtime, 'destroy');
    const chain: AudioEffectChain = new AudioEffectChain(
      () => {
        if (chain.effects.length > 0) {
          throw new Error('connection failed');
        }

        return true;
      },
      () => {},
    );

    expect(() => chain.instantiate([{ instantiate: () => runtime }])).toThrow('connection failed');
    expect(destroy).toHaveBeenCalledTimes(1);
  });

  it('does not report a newly ready insert installed before its graph callback runs', async () => {
    const effect = new FailingConnectionEffect();
    let connected = false;
    let observed: { installed: boolean; connected: boolean } | undefined;
    const chain = new AudioEffectChain(
      () => {
        connected = chain.isActive(effect);

        return true;
      },
      () => {},
    );
    cleanups.push(
      () => effect.destroy(),
      () => chain.destroy(),
    );
    void effect.ready.then(() => {
      observed = { installed: chain.installed, connected };
    });
    chain.add(effect);
    effect.finish();

    await effect.ready;

    expect(observed).toEqual({ installed: false, connected: false });
    expect(chain.installed).toBe(true);
    expect(connected).toBe(true);
  });

  it('bypasses an async insert whose graph connection fails and restores the dry route', async () => {
    const system = new AudioSystem();
    const sound = new Sound({ duration: 2 } as AudioBuffer);
    const effect = new FailingConnectionEffect();
    cleanups.push(
      () => system.destroy(),
      () => sound.destroy(),
      () => effect.destroy(),
    );
    const voice = system.play(sound);
    const connect = vi.spyOn(voice.output, 'connect');
    vi.spyOn(effect.outputNode, 'connect').mockImplementation(() => {
      throw new Error('connection failed');
    });
    voice.addEffect(effect);
    const ready = voice.effectsReady;
    connect.mockClear();
    effect.finish();

    await expect(ready).rejects.toThrow('connection failed');

    expect(connect).toHaveBeenLastCalledWith(system.sound.getInputNode());
    expect(voice.ended).toBe(false);
  });

  it('honors an explicit zero deadline that becomes late during preparation', async () => {
    const system = new AudioSystem();
    const sound = new Sound({ duration: 2 } as AudioBuffer);
    cleanups.push(
      () => system.destroy(),
      () => sound.destroy(),
    );
    const prepared = system.prepare(sound, { startAt: 0, late: 'skip' });
    await prepared.ready;
    mutable(getAudioContext()).currentTime = 1;

    prepared.start();

    expect(prepared.voice.ended).toBe(true);
  });

  it('releases earlier borrowed inserts when a later bus constructor insert is unavailable', () => {
    const first = new BiquadEffect();
    const busy = new BiquadEffect();
    const existing = new AudioBus('existing-owner', { effects: [busy] });
    const retry = new AudioBus('retry-owner');
    cleanups.push(
      () => first.destroy(),
      () => busy.destroy(),
      () => existing.destroy(),
      () => retry.destroy(),
    );

    expect(() => new AudioBus('failed-owner', { effects: [first, busy] })).toThrow(/already attached/);
    expect(() => retry.addEffect(first)).not.toThrow();
    expect(first.destroyed).toBe(false);
  });

  it('releases bus nodes even when an onDestroy listener throws', () => {
    const bus = new AudioBus('throwing-destroy-listener');
    const output = bus.getOutputNode()!;
    const disconnect = vi.spyOn(output, 'disconnect');
    bus.onDestroy.add(() => {
      throw new Error('listener failure');
    });

    try {
      bus.destroy();
    } catch {
      // Reporting the listener failure may throw after teardown has completed.
    }

    expect(bus.destroyed).toBe(true);
    expect(bus.getInputNode()).toBeNull();
    expect(bus.getOutputNode()).toBeNull();
    expect(disconnect).toHaveBeenCalled();
  });
  it('continues releasing every registered bus after a bus destruction listener throws', () => {
    const system = new AudioSystem();
    const extra = new AudioBus('last-bus', { parent: system.master });
    system.registerBus(extra);
    system.master.onDestroy.add(() => {
      throw new Error('master listener failed');
    });

    try {
      system.destroy();
    } catch {
      // The public destroy call may report failure after every bus is released.
    }

    expect(system.master.destroyed).toBe(true);
    expect(system.music.destroyed).toBe(true);
    expect(system.sound.destroyed).toBe(true);
    expect(extra.destroyed).toBe(true);
  });

  it('does not reconnect a destroyed bus route directly to the speakers during graph refresh', async () => {
    const system = new AudioSystem();
    const sound = new Sound({ duration: 2 } as AudioBuffer);
    const bus = new AudioBus('ended-route');
    cleanups.push(
      () => system.destroy(),
      () => sound.destroy(),
      () => bus.destroy(),
    );
    const voice = system.play(sound, { bus });
    bus.destroy();
    const connect = vi.spyOn(voice.output, 'connect');
    await voice.effectsReady;
    expect(connect).not.toHaveBeenCalledWith(getAudioContext().destination);
    expect(voice.ended).toBe(false);
  });
});
