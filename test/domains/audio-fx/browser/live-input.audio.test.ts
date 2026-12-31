import { Time } from '@codexo/exojs';
import { AudioBus, AudioInput, AudioSystem, getAudioContext, LowpassFilter } from '@codexo/exojs/audio';
import { userEvent } from 'vitest/browser';

import { PcmCapture } from '../../../../src/audio/dsp/PcmCapture';

describe('virtual live input in native Web Audio', () => {
  it('keeps capture taps live through effect edits and records independently of the voice', async () => {
    const context = getAudioContext();
    const button = document.createElement('button');
    document.body.append(button);
    const oscillator = context.createOscillator();
    oscillator.frequency.value = 220;
    const level = context.createGain();
    level.gain.value = 0.1;
    const external = context.createMediaStreamDestination();
    oscillator.connect(level).connect(external);
    oscillator.start();
    const input = new AudioInput(external.stream);
    const system = new AudioSystem();
    const voice = system.open(input);
    const silentMonitor = new AudioBus('capture-test-monitor', { volume: 0 });
    const capture = new PcmCapture({ source: voice, blockFrames: 1024, poolSize: 2 });
    const secondCapture = new PcmCapture({ source: voice, blockFrames: 1024, poolSize: 2 });
    const filter = new LowpassFilter();
    let blocks = 0;
    let secondBlocks = 0;
    let rms = 0;
    capture.onData.add(block => {
      let sum = 0;

      for (const sample of block.channels[0]!) {
        sum += sample * sample;
      }

      rms = Math.sqrt(sum / block.frames);
      blocks++;
    });
    secondCapture.onData.add(() => secondBlocks++);

    try {
      await userEvent.click(button);
      await context.resume();
      await Promise.all([capture.ready, secondCapture.ready, filter.ready]);
      capture.start();
      secondCapture.start();
      await expect.poll(() => rms).toBeGreaterThan(0.05);
      const before = blocks;
      const secondBefore = secondBlocks;
      voice.addEffect(filter);
      voice.occlusion = 0.5;
      voice.routeTo(silentMonitor);
      voice.removeEffect(filter);
      voice.routeTo(null);
      expect(voice.monitoring).toBe(false);
      await expect.poll(() => blocks).toBeGreaterThan(before + 2);
      await expect.poll(() => secondBlocks).toBeGreaterThan(secondBefore + 2);
      input.enabled = false;
      await expect.poll(() => rms).toBeLessThan(0.001);
      input.enabled = true;
      await expect.poll(() => rms).toBeGreaterThan(0.05);

      if (typeof MediaRecorder === 'undefined') {
        await expect(voice.record(Time.seconds(0.15))).rejects.toThrow('MediaRecorder');
      } else {
        const recording = voice.record(Time.seconds(0.15));
        voice.stop();
        const clip = await recording;
        expect(clip.duration).toBeGreaterThan(0);
        clip.destroy();
      }

      input.destroy();
      expect(external.stream.getAudioTracks()[0]!.readyState).toBe('live');
    } finally {
      capture.destroy();
      secondCapture.destroy();
      voice.stop();
      input.destroy();
      filter.destroy();
      silentMonitor.destroy();
      system.destroy();
      oscillator.stop();
      oscillator.disconnect();
      level.disconnect();

      for (const track of external.stream.getTracks()) {
        track.stop();
      }

      button.remove();
    }

    expect(context.state).toBe('running');
  });
});
