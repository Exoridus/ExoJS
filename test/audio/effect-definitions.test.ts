import { getAudioContext } from '#audio/audioContext';
import { AudioEffect } from '#audio/AudioEffect';
import { BiquadEffect } from '#audio/BiquadEffect';
import { HighpassFilter } from '#audio/filters/HighpassFilter';
import { LowpassFilter } from '#audio/filters/LowpassFilter';

describe('audio effect definitions', () => {
  beforeEach(() => getAudioContext());
  afterEach(() => vi.restoreAllMocks());

  it.each([
    ['biquad', () => new BiquadEffect({ type: 'notch', frequency: 1200, resonance: 3, gain: 4, detune: 50 })],
    ['lowpass', () => new LowpassFilter({ frequency: 1200, resonance: 3 })],
    ['highpass', () => new HighpassFilter({ frequency: 1200, resonance: 3 })],
  ] as const)('%s snapshots values without creating nodes and instantiates independent runtimes', (_name, create) => {
    const effect = create();
    const nodes = vi.spyOn(getAudioContext(), 'createBiquadFilter');
    const definition = effect.snapshot();

    expect(nodes).not.toHaveBeenCalled();
    effect.frequency = 4200;
    effect.resonance = 8;
    effect.destroy();

    const first = definition.instantiate() as BiquadEffect;
    const second = definition.instantiate() as BiquadEffect;

    expect(first.frequency).toBe(1200);
    expect(first.resonance).toBe(3);
    expect(first.inputNode).not.toBe(second.inputNode);
    expect(first).not.toBe(effect);

    if (first instanceof BiquadEffect) {
      expect(first.type).toBe('notch');
      expect(first.gain).toBe(4);
      expect(first.detune).toBe(50);
    }

    first.frequency = 700;
    first.destroy();
    expect(second.frequency).toBe(1200);
    expect(second.destroyed).toBe(false);
    second.destroy();
  });

  it('requires an explicit snapshot implementation for custom effects', () => {
    class CustomEffect extends AudioEffect {
      public get inputNode(): AudioNode {
        throw new Error('unused');
      }

      public get outputNode(): AudioNode {
        throw new Error('unused');
      }

      public override destroy(): void {
        this._teardown();
      }
    }

    expect(() => new CustomEffect().snapshot()).toThrow(/implement snapshot/);
  });

  it('does not silently replace a custom subclass with its built-in base', () => {
    class CustomFilter extends LowpassFilter {}

    const effect = new CustomFilter();
    expect(() => effect.snapshot()).toThrow(/implement snapshot/);
    effect.destroy();
  });

  it('rejects a destroyed configuration before allocating a runtime', () => {
    const effect = new LowpassFilter();
    effect.destroy();

    expect(() => effect.snapshot()).toThrow(/destroyed/);
  });

  it('distinguishes initialized effects from their destroyed runtimes', async () => {
    const effect = new LowpassFilter();
    await effect.ready;
    expect(effect._isInitialized).toBe(true);

    effect.destroy();

    expect(effect.destroyed).toBe(true);
    expect(effect._isInitialized).toBe(false);
  });
});
