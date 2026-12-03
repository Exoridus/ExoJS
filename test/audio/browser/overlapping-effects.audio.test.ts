import { userEvent } from 'vitest/browser';

import type { AudioBus } from '#audio/AudioBus';
import { getAudioContext } from '#audio/audioContext';
import { AudioEffect, type AudioEffectDefinition } from '#audio/AudioEffect';
import type { AudioSystem } from '#audio/AudioSystem';
import { snapshotEffects } from '#audio/playbackEffects';
import { Sound } from '#audio/Sound';
import { SoundVoice } from '#audio/SoundVoice';

const rate = 48000;
const delayFrames = 3840;

/** A native feedback delay whose graph belongs to the explicit offline context. */
class NativeDelay extends AudioEffect {
  private readonly input: GainNode;
  private readonly delay: DelayNode;
  private readonly feedback: GainNode;

  public constructor(private readonly context: OfflineAudioContext) {
    super();
    this.input = context.createGain();
    this.delay = context.createDelay(1);
    this.delay.delayTime.value = delayFrames / rate;
    this.feedback = context.createGain();
    this.feedback.gain.value = 0.5;
    this._deferSetup(() => {
      this.input.connect(this.delay);
      this.delay.connect(this.feedback).connect(this.delay);
    });
  }

  public get inputNode(): AudioNode {
    return this.input;
  }

  public get outputNode(): AudioNode {
    return this.delay;
  }

  public override snapshot(): AudioEffectDefinition {
    return { instantiate: () => new NativeDelay(this.context) };
  }

  public override destroy(): void {
    this._teardown();
    this.input.disconnect();
    this.delay.disconnect();
    this.feedback.disconnect();
  }
}

test('overlapping voices share Sound samples while keeping their native delay history and stop lifetime independent', async () => {
  const live = getAudioContext();
  const button = document.createElement('button');
  document.body.append(button);
  await userEvent.click(button);
  await live.resume();
  button.remove();
  const context = new OfflineAudioContext(2, rate / 2, rate);
  const buffer = context.createBuffer(1, rate, rate);
  buffer.getChannelData(0).fill(0.125);
  const template = new NativeDelay(context);
  const sound = new Sound(buffer, { effects: [template] });
  // Only the context and route are injected. Source nodes, voice processing,
  // effect snapshots, delay state and the rendered samples are native.
  const unusedRoute = context.createGain();
  const bus = { getInputNode: () => unusedRoute } as unknown as AudioBus;
  const system = { _registerVoice() {}, _unregisterVoice() {} } as unknown as AudioSystem;

  const makeVoice = (volume: number): SoundVoice => {
    const voice = new SoundVoice({
      audioContext: context as unknown as AudioContext,
      output: context.createGain(),
      bus,
      system,
      volume,
      buffer: sound.audioBuffer!,
      loop: true,
      playbackRate: 1,
      detune: 0,
      offset: 0,
      window: { base: 0, end: 1, loopStart: 0, loopEnd: 1 },
    });
    voice._installEffects(snapshotEffects(sound.effects));

    return voice;
  };

  const first = makeVoice(1);
  const second = makeVoice(0);
  const merger = context.createChannelMerger(2);
  first.processedOutput.connect(merger, 0, 0);
  second.processedOutput.connect(merger, 0, 1);
  merger.connect(context.destination);
  let rendering: Promise<AudioBuffer> | null = null;

  try {
    await Promise.all([first.effectsReady, second.effectsReady]);
    expect(first.effects[0]).not.toBe(second.effects[0]);
    expect(first.effects[0]).not.toBe(template);
    const checkpoint = context.suspend(0.2);
    rendering = context.startRendering();
    await checkpoint;
    const changeFrame = Math.round(context.currentTime * rate);
    first.stop();
    expect(second.ended).toBe(false);
    expect(second.effects[0]!.destroyed).toBe(false);
    second.volume = 1;
    await context.resume();
    const audio = await rendering;
    const active = audio.getChannelData(0);
    const initiallyQuiet = audio.getChannelData(1);
    expect(active.subarray(0, delayFrames).every(sample => sample === 0)).toBe(true);
    expect(active.subarray(delayFrames + 128, changeFrame).every(sample => sample > 0.1)).toBe(true);
    expect(active.subarray(changeFrame).every(sample => sample === 0)).toBe(true);
    // The muted voice receives no signal before the checkpoint. Its delay must
    // stay empty even while the first voice has a nonzero feedback history.
    expect(initiallyQuiet.subarray(0, changeFrame + delayFrames).every(sample => sample === 0)).toBe(true);
    expect(initiallyQuiet.subarray(changeFrame + 2 * delayFrames).every(sample => sample > 0.1)).toBe(true);
    expect(template.destroyed).toBe(false);
  } finally {
    first.stop();
    second.stop();
    sound.destroy();
    template.destroy();
    merger.disconnect();
    unusedRoute.disconnect();

    if (rendering !== null) {
      if (context.state === 'suspended') {
        await context.resume();
      }

      await rendering;
    }
  }
});
