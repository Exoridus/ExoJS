import { logger } from '@codexo/exojs';
import { getAudioContext, Sound } from '@codexo/exojs/audio';

import { ConvolutionEffect } from '../../../../src/audio/dsp/effects/ConvolutionEffect';

describe('convolution playback preparation', () => {
  beforeEach(() => getAudioContext());
  afterEach(() => vi.restoreAllMocks());

  it('snapshots impulse samples before caller edits and shares only its private immutable copy', async () => {
    const context = getAudioContext();
    const original = context.createBuffer(2, 4, context.sampleRate);
    original.getChannelData(0).set([1, 0.5, 0.25, 0]);
    original.getChannelData(1).set([0, 0.25, 0.5, 1]);
    const effect = new ConvolutionEffect({ impulse: original, wet: 0.4 });
    const createBuffer = vi.spyOn(context, 'createBuffer');
    const definition = effect.snapshot();

    expect(createBuffer).not.toHaveBeenCalled();
    original.getChannelData(0).fill(0);
    original.getChannelData(1).fill(0);
    effect.setImpulse(null);
    effect.wet = 0.9;
    effect.destroy();

    const createConvolver = vi.spyOn(context, 'createConvolver');
    const first = definition.instantiate();
    const second = definition.instantiate();
    await Promise.all([first.ready, second.ready]);
    const firstNode = createConvolver.mock.results[0]!.value as ConvolverNode;
    const secondNode = createConvolver.mock.results[1]!.value as ConvolverNode;

    expect(firstNode).not.toBe(secondNode);
    expect(firstNode.buffer).not.toBe(original);
    expect(secondNode.buffer).toBe(firstNode.buffer);
    expect([...firstNode.buffer!.getChannelData(0)]).toEqual([1, 0.5, 0.25, 0]);
    expect([...firstNode.buffer!.getChannelData(1)]).toEqual([0, 0.25, 0.5, 1]);
    expect((first as ConvolutionEffect).wet).toBe(0.4);
    first.destroy();
    second.destroy();
  });

  it('captures the current Sound buffer before the asset is replaced', async () => {
    const context = getAudioContext();
    const original = context.createBuffer(1, 2, context.sampleRate);
    original.getChannelData(0).set([0.75, 0.25]);
    const sound = new Sound(original);
    const effect = new ConvolutionEffect({ impulse: sound });
    const definition = effect.snapshot();
    sound._setBuffer(context.createBuffer(1, 2, context.sampleRate));
    sound.destroy();
    const createConvolver = vi.spyOn(context, 'createConvolver');
    const runtime = definition.instantiate();
    await runtime.ready;

    const node = createConvolver.mock.results[0]!.value as ConvolverNode;
    expect([...node.buffer!.getChannelData(0)]).toEqual([0.75, 0.25]);
    effect.destroy();
    runtime.destroy();
  });

  it('keeps ready pending until its initial impulse conversion is applied', async () => {
    const context = getAudioContext();
    let finish!: (buffer: AudioBuffer) => void;
    vi.spyOn(OfflineAudioContext.prototype, 'startRendering').mockReturnValue(
      new Promise<AudioBuffer>(resolve => {
        finish = resolve;
      }),
    );
    const createConvolver = vi.spyOn(context, 'createConvolver');
    const effect = new ConvolutionEffect({ impulse: context.createBuffer(1, 4, 48000), wet: 0.8 });
    let ready = false;
    void effect.ready.then(() => {
      ready = true;
    });
    await Promise.resolve();

    expect(ready).toBe(false);
    expect(effect._isInitialized).toBe(false);
    const converted = context.createBuffer(1, 4, context.sampleRate);
    finish(converted);
    await effect.ready;

    expect((createConvolver.mock.results[0]!.value as ConvolverNode).buffer).toBe(converted);
    expect(effect._isInitialized).toBe(true);
    effect.destroy();
  });

  it('initial conversion failure rejects ready while keeping a dry bypass', async () => {
    const context = getAudioContext();
    const failure = new Error('IR conversion failed');
    let reject!: (error: Error) => void;
    vi.spyOn(OfflineAudioContext.prototype, 'startRendering').mockReturnValue(
      new Promise<AudioBuffer>((_resolve, fail) => {
        reject = fail;
      }),
    );
    vi.spyOn(logger, 'error').mockImplementation(() => {});
    const effect = new ConvolutionEffect({ impulse: context.createBuffer(1, 4, 48000), wet: 0.8 });
    const dry = vi.spyOn(effect['_setup']!.dryGain.gain, 'setTargetAtTime');
    const wet = vi.spyOn(effect['_setup']!.wetGain.gain, 'setTargetAtTime');
    effect.wet = 0.3;
    effect.gain = 2;

    expect(dry).not.toHaveBeenCalled();
    expect(wet).not.toHaveBeenCalled();
    reject(failure);
    await expect(effect.ready).rejects.toBe(failure);
    expect(effect._isInitialized).toBe(false);
    effect.destroy();
  });

  it('a replacement impulse can finish preparation before a superseded conversion returns', async () => {
    const context = getAudioContext();
    let finishOld!: (buffer: AudioBuffer) => void;
    vi.spyOn(OfflineAudioContext.prototype, 'startRendering').mockReturnValue(
      new Promise<AudioBuffer>(resolve => {
        finishOld = resolve;
      }),
    );
    const createConvolver = vi.spyOn(context, 'createConvolver');
    const effect = new ConvolutionEffect({ impulse: context.createBuffer(1, 4, 48000) });
    const replacement = context.createBuffer(1, 4, context.sampleRate);
    effect.setImpulse(replacement);
    await effect.ready;
    finishOld(context.createBuffer(1, 4, context.sampleRate));
    await Promise.resolve();
    await Promise.resolve();

    expect((createConvolver.mock.results[0]!.value as ConvolverNode).buffer).toBe(replacement);
    effect.destroy();
  });

  it('destroy rejects pending preparation and discards a late converted impulse', async () => {
    const context = getAudioContext();
    let finish!: (buffer: AudioBuffer) => void;
    vi.spyOn(OfflineAudioContext.prototype, 'startRendering').mockReturnValue(
      new Promise<AudioBuffer>(resolve => {
        finish = resolve;
      }),
    );
    const createConvolver = vi.spyOn(context, 'createConvolver');
    const effect = new ConvolutionEffect({ impulse: context.createBuffer(1, 4, 48000) });
    const ready = effect.ready;
    effect.destroy();

    await expect(ready).rejects.toMatchObject({ name: 'AbortError' });
    finish(context.createBuffer(1, 4, context.sampleRate));
    await Promise.resolve();
    await Promise.resolve();
    expect((createConvolver.mock.results[0]!.value as ConvolverNode).buffer).toBeNull();
  });
});
