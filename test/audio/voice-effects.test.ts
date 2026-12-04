import type { MockInstance } from 'vitest';

import { AudioBus } from '#audio/AudioBus';
import { getAudioContext } from '#audio/audioContext';
import type { AudioEffect } from '#audio/AudioEffect';
import { AudioSystem } from '#audio/AudioSystem';
import { Sound } from '#audio/Sound';

const makeBufferStub = (): AudioBuffer => ({ duration: 2 }) as AudioBuffer;

const makeStubEffect = (): AudioEffect => {
  const inputNode = { connect: vi.fn(), disconnect: vi.fn() } as unknown as AudioNode;
  const outputNode = { connect: vi.fn(), disconnect: vi.fn() } as unknown as AudioNode;

  return {
    inputNode,
    outputNode,
    destroy: vi.fn(),
    ready: Promise.resolve(),
    _isWired: true,
    _isInitialized: true,
  } as unknown as AudioEffect;
};

/** An effect whose own node setup has not finished yet - `inputNode`/`outputNode` throw, as every built-in effect does pre-setup. */
const makeUnreadyEffect = (): AudioEffect =>
  ({
    get inputNode(): AudioNode {
      throw new Error('not yet initialized');
    },
    get outputNode(): AudioNode {
      throw new Error('not yet initialized');
    },
    ready: new Promise<void>(() => {}),
    destroy: vi.fn(),
  }) as unknown as AudioEffect;

interface CapturedGain {
  connect: MockInstance;
  disconnect: MockInstance;
  gain: {
    setTargetAtTime: MockInstance;
    setValueAtTime: MockInstance;
    cancelScheduledValues: MockInstance;
    linearRampToValueAtTime: MockInstance;
    value: number;
  };
}

/** Capture the first createGain after this call - the voice's output gain. */
const captureVoiceOutput = (): { get node(): CapturedGain | null; restore: () => void } => {
  const ctx = getAudioContext() as AudioContext & { createGain: () => GainNode };
  const original = ctx.createGain.bind(ctx);
  let captured: CapturedGain | null = null;
  const spy = vi.spyOn(ctx, 'createGain').mockImplementation(() => {
    if (captured === null) {
      captured = {
        connect: vi.fn(),
        disconnect: vi.fn(),
        gain: {
          setTargetAtTime: vi.fn(),
          setValueAtTime: vi.fn(),
          cancelScheduledValues: vi.fn(),
          linearRampToValueAtTime: vi.fn(),
          value: 1,
        },
      };

      return captured as unknown as GainNode;
    }

    return original();
  });

  return {
    get node() {
      return captured;
    },
    restore: () => spy.mockRestore(),
  };
};

describe('Voice — per-voice effects', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  test('an unready effect keeps its bypass slot and does not poison later additions', () => {
    const system = new AudioSystem();
    const out = captureVoiceOutput();
    const sound = new Sound(makeBufferStub());
    const voice = system.play(sound);

    out.node!.disconnect.mockClear();

    const pending = makeUnreadyEffect();
    expect(() => voice.addEffect(pending)).not.toThrow();
    expect(voice.effects).toEqual([pending]);

    const ready = makeStubEffect();

    expect(() => voice.addEffect(ready)).not.toThrow();
    expect(out.node!.connect).toHaveBeenCalledWith(ready.inputNode);

    sound.destroy();
    out.restore();
  });

  test('addEffect inserts the effect between the voice output and the bus', () => {
    const system = new AudioSystem(); // before spy so bus gains are not captured
    const out = captureVoiceOutput();
    const sound = new Sound(makeBufferStub());

    const voice = system.play(sound);
    const fx = makeStubEffect();

    voice.addEffect(fx);

    // The voice output is rewired into the effect input...
    expect(out.node?.connect).toHaveBeenCalledWith(fx.inputNode);
    // ...and the effect output continues on to the bus.
    expect((fx.outputNode as unknown as { connect: MockInstance }).connect).toHaveBeenCalled();

    out.restore();
    sound.destroy();
  });

  test('addEffect refuses the same effect twice - a second attach would feed the effect its own output', () => {
    const system = new AudioSystem();
    const sound = new Sound(makeBufferStub());
    const voice = system.play(sound);
    const fx = makeStubEffect();

    voice.addEffect(fx);

    expect(() => voice.addEffect(fx)).toThrow('already attached to the voice');

    sound.destroy();
  });

  test('addEffect returns the voice for chaining', () => {
    const system = new AudioSystem();
    const sound = new Sound(makeBufferStub());
    const voice = system.play(sound);

    expect(voice.addEffect(makeStubEffect())).toBe(voice);

    sound.destroy();
  });

  test('removeEffect detaches the effect from the chain', () => {
    const system = new AudioSystem();
    const sound = new Sound(makeBufferStub());
    const voice = system.play(sound);
    const fx = makeStubEffect();

    voice.addEffect(fx);
    (fx.outputNode as unknown as { disconnect: MockInstance }).disconnect.mockClear();

    voice.removeEffect(fx);
    expect((fx.outputNode as unknown as { disconnect: MockInstance }).disconnect).toHaveBeenCalled();

    sound.destroy();
  });

  test('a borrowed effect transfers to a bus only after removal and survives bus teardown', () => {
    const system = new AudioSystem();
    const sound = new Sound(makeBufferStub());
    const voice = system.play(sound);
    const fx = makeStubEffect();
    const bus = new AudioBus('shared-effect-bus');

    voice.addEffect(fx);
    expect(() => bus.addEffect(fx)).toThrow(/already attached/);
    voice.removeEffect(fx);
    bus.addEffect(fx);

    bus.destroy();

    // A bus never owns the effects handed to it - destroying them here would
    // pull the effect out from under the still-playing voice that also holds it.
    expect(fx.destroy).not.toHaveBeenCalled();
    expect(voice.ended).toBe(false);

    sound.destroy();
    fx.destroy();
  });

  test('removeEffect() tolerates an effect whose nodes are not ready yet', () => {
    const system = new AudioSystem();
    const sound = new Sound(makeBufferStub());
    const voice = system.play(sound);
    const unready = makeUnreadyEffect();

    voice.addEffect(unready);

    expect(() => voice.removeEffect(unready)).not.toThrow();

    sound.destroy();
  });

  test('stopping the voice tolerates an effect whose nodes are not ready yet', () => {
    const system = new AudioSystem();
    const sound = new Sound(makeBufferStub());
    const voice = system.play(sound);
    const unready = makeUnreadyEffect();

    voice.addEffect(unready);

    expect(() => voice.stop()).not.toThrow();
    expect(voice.ended).toBe(true);

    sound.destroy();
  });

  test('stopping the voice detaches its effects', () => {
    const system = new AudioSystem();
    const sound = new Sound(makeBufferStub());
    const voice = system.play(sound);
    const fx = makeStubEffect();

    voice.addEffect(fx);
    voice.stop();

    expect((fx.outputNode as unknown as { disconnect: MockInstance }).disconnect).toHaveBeenCalled();
    expect(voice.ended).toBe(true);

    sound.destroy();
  });
});
