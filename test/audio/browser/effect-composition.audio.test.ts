import { userEvent } from 'vitest/browser';

import type { AudioBus } from '#audio/AudioBus';
import { getAudioContext } from '#audio/audioContext';
import { AudioEffect, type AudioEffectDefinition } from '#audio/AudioEffect';
import type { AudioSystem } from '#audio/AudioSystem';
import { snapshotEffects } from '#audio/playbackEffects';
import { PreparedPlayback } from '#audio/PreparedPlayback';
import { SoundVoice } from '#audio/SoundVoice';

const rate = 48000;

beforeAll(async () => {
  const context = getAudioContext();
  const unlock = document.createElement('button');
  document.body.append(unlock);
  await userEvent.click(unlock);
  await context.resume();
  unlock.remove();
});

/** Async loading is controlled; the nodes, DSP, clocks and rendered PCM are native. */
class NativeStage extends AudioEffect {
  private node: AudioNode | null = null;

  public constructor(
    private readonly context: OfflineAudioContext,
    private readonly square: boolean,
    private readonly loading: Promise<void>,
  ) {
    super();
    this._deferSetup(async () => {
      await loading;

      if (this.destroyed) {
        return;
      }

      if (square) {
        const node = context.createWaveShaper();
        node.curve = Float32Array.from({ length: 4097 }, (_, index) => (index / 2048 - 1) ** 2);
        this.node = node;
      } else {
        const node = context.createGain();
        node.gain.value = 0.5;
        this.node = node;
      }
    });
  }

  public get inputNode(): AudioNode {
    if (this.node === null) {
      throw new Error('Native stage still loading');
    }

    return this.node;
  }

  public get outputNode(): AudioNode {
    return this.inputNode;
  }

  public override snapshot(): AudioEffectDefinition {
    return { instantiate: () => new NativeStage(this.context, this.square, this.loading) };
  }

  public override destroy(): void {
    this._teardown();
    this.node?.disconnect();
    this.node = null;
  }
}

const makeVoice = (context: OfflineAudioContext, busInput: AudioNode, prepare: boolean): SoundVoice => {
  const buffer = context.createBuffer(1, rate, rate);
  buffer.getChannelData(0).fill(0.4);
  const bus = {
    getInputNode: () => busInput,
    parent: null,
    effectsReady: Promise.resolve(),
    _effectsInstalled: true,
  } as unknown as AudioBus;
  const system = { _registerVoice() {}, _unregisterVoice() {} } as unknown as AudioSystem;

  return new SoundVoice({
    audioContext: context as unknown as AudioContext,
    output: context.createGain(),
    bus,
    system,
    volume: 1,
    buffer,
    loop: true,
    playbackRate: 1,
    detune: 0,
    offset: 0,
    prepare,
    window: { base: 0, end: 1, loopStart: 0, loopEnd: 1 },
  });
};

test('prepared source stays silent, then its actual ordered inserts process the first sample and preserve both taps', async () => {
  const context = new OfflineAudioContext(3, rate / 4, rate);
  const merger = context.createChannelMerger(3);
  const busGain = context.createGain();
  busGain.gain.value = 0.5;
  busGain.connect(merger, 0, 0);
  merger.connect(context.destination);
  let releaseFirst!: () => void;
  let releaseSecond!: () => void;
  const first = new NativeStage(
    context,
    false,
    new Promise(resolve => {
      releaseFirst = resolve;
    }),
  );
  const second = new NativeStage(
    context,
    true,
    new Promise(resolve => {
      releaseSecond = resolve;
    }),
  );
  const voice = makeVoice(context, busGain, true);
  voice._installEffects(snapshotEffects([first, second]));
  voice.output.connect(merger, 0, 1);
  const processed = voice.processedOutput;
  processed.connect(merger, 0, 2);
  const prepared = new PreparedPlayback(voice, voice);
  const checkpoint = context.suspend(2048 / rate);
  const rendering = context.startRendering();

  try {
    releaseSecond();
    await voice.effects[1]!.ready;
    await checkpoint;
    const onset = Math.round(context.currentTime * rate);
    releaseFirst();
    await prepared.ready;
    expect(voice.processedOutput).toBe(processed);
    expect(prepared.start()).toBe(voice);
    await context.resume();
    const audio = await rendering;

    for (let channel = 0; channel < 3; channel++) {
      expect(
        audio
          .getChannelData(channel)
          .subarray(0, onset)
          .every(sample => sample === 0),
      ).toBe(true);
    }

    // (0.4 * 0.5)^2 = 0.04; reversing the inserts would yield 0.08.
    expect(audio.getChannelData(0)[onset]).toBeCloseTo(0.02, 5);
    expect(audio.getChannelData(1)[onset]).toBeCloseTo(0.4, 5);
    expect(audio.getChannelData(2)[onset]).toBeCloseTo(0.04, 5);
  } finally {
    voice.stop();
    first.destroy();
    second.destroy();
    merger.disconnect();
    busGain.disconnect();

    if (context.state === 'suspended') {
      await context.resume();
    }

    await rendering;
  }
});

test('cancelling an asynchronously prepared native graph renders only silence', async () => {
  const context = new OfflineAudioContext(1, 4096, rate);
  let release!: () => void;
  const template = new NativeStage(
    context,
    false,
    new Promise(resolve => {
      release = resolve;
    }),
  );
  const voice = makeVoice(context, context.destination, true);
  voice._installEffects(snapshotEffects([template]));
  const runtime = voice.effects[0]!;
  const prepared = new PreparedPlayback(voice, voice);
  const rejection = prepared.ready.catch((error: unknown) => error);
  prepared.cancel();
  release();
  expect(await rejection).toMatchObject({ name: 'AbortError' });
  const result = await context.startRendering();
  expect(result.getChannelData(0).every(sample => sample === 0)).toBe(true);
  expect(runtime.destroyed).toBe(true);
  template.destroy();
});
