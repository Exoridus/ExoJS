import { AudioBus, AudioInput, AudioSystem, getAudioContext, LowpassFilter, type Sound, Time, type Voice } from '@codexo/exojs';
import { userEvent } from 'vitest/browser';

import { AudioRecording } from '../../src/AudioRecording';
import { PcmCapture } from '../../src/PcmCapture';
import { magnitudeAt } from './_audio-harness';

describe('processed Sound recording in native Web Audio', () => {
  beforeAll(async () => {
    const context = getAudioContext();
    const button = document.createElement('button');
    document.body.append(button);
    await userEvent.click(button);
    await context.resume();
    button.remove();
  });

  it('records an unmonitored input after inserts, preserves stereo, and replays as an independent Sound', async () => {
    const context = getAudioContext();
    const left = context.createOscillator();
    const right = context.createOscillator();
    left.frequency.value = 250;
    right.frequency.value = 4000;
    const merger = context.createChannelMerger(2);
    left.connect(merger, 0, 0);
    right.connect(merger, 0, 1);
    const level = context.createGain();
    level.gain.value = 0.1;
    const external = context.createMediaStreamDestination();
    merger.connect(level).connect(external);
    left.start();
    right.start();

    const input = new AudioInput(external.stream);
    const system = new AudioSystem();
    const voice = system.open(input);
    const filter = new LowpassFilter({ frequency: 800, resonance: Math.SQRT1_2 });
    voice.addEffect(filter);
    const warmup = new PcmCapture({ source: voice, channels: 2 });
    const recordings: AudioRecording[] = [];
    const sounds: Sound[] = [];
    const silentBus = new AudioBus('recording-replay', { volume: 0 });
    let replay: Voice | null = null;

    try {
      // MediaStreamDestination starts asynchronously. Establish continuous input
      // before measuring the recording contract, without hiding recorder losses.
      let continuous = 0;
      warmup.onData.add(block => {
        const stereo = block.channels.every(channel => channel.some(sample => Math.abs(sample) > 0.05));
        continuous = stereo && !block.discontinuity && block.droppedFrames === 0 ? continuous + 1 : 0;
      });
      await Promise.all([warmup.ready, voice.effectsReady]);
      warmup.start();
      await expect.poll(() => continuous).toBeGreaterThanOrEqual(2);
      warmup.destroy();
      const options = { duration: Time.seconds(0.3), channels: 2 as const };
      const processed = new AudioRecording(voice, options);
      const beforeInserts = new AudioRecording(voice, { ...options, stage: 'output' });
      recordings.push(processed, beforeInserts);
      await Promise.all(recordings.map(recording => recording.ready));
      const [wet, dry] = await Promise.all(recordings.map(recording => recording.result));
      sounds.push(wet!, dry!);
      expect(voice.monitoring).toBe(false);
      expect(wet!.audioBuffer!.length).toBe(Math.ceil(0.3 * context.sampleRate));
      expect(wet!.audioBuffer!.numberOfChannels).toBe(2);
      const wetLeft = wet!.audioBuffer!.getChannelData(0).subarray(2048);
      const wetRight = wet!.audioBuffer!.getChannelData(1).subarray(2048);
      const dryRight = dry!.audioBuffer!.getChannelData(1).subarray(2048);
      expect(magnitudeAt(wetLeft, 250, context.sampleRate)).toBeGreaterThan(0.03);
      expect(magnitudeAt(dryRight, 4000, context.sampleRate)).toBeGreaterThan(0.03);
      expect(magnitudeAt(wetRight, 4000, context.sampleRate)).toBeLessThan(0.005);
      expect(magnitudeAt(wetLeft, 4000, context.sampleRate)).toBeLessThan(0.001);
      expect(magnitudeAt(wetRight, 250, context.sampleRate)).toBeLessThan(0.001);

      voice.stop();
      input.destroy();
      expect(external.stream.getAudioTracks()[0]!.readyState).toBe('live');
      // The captured buffer has no dependency on its former input or effect graph.
      const offline = new OfflineAudioContext(2, wet!.audioBuffer!.length, context.sampleRate);
      const offlineSource = offline.createBufferSource();
      offlineSource.buffer = wet!.audioBuffer;
      offlineSource.connect(offline.destination);
      offlineSource.start();
      const rendered = await offline.startRendering();
      expect(rendered.getChannelData(0)).toEqual(wet!.audioBuffer!.getChannelData(0));
      expect(rendered.getChannelData(1)).toEqual(wet!.audioBuffer!.getChannelData(1));

      replay = system.play(wet!, { bus: silentBus, loop: true });
      const replayRecording = new AudioRecording(replay, { duration: Time.seconds(0.1), channels: 2 });
      recordings.push(replayRecording);
      const replayed = await replayRecording.result;
      sounds.push(replayed);
      expect(magnitudeAt(replayed.audioBuffer!.getChannelData(0), 250, context.sampleRate)).toBeGreaterThan(0.02);
      expect(magnitudeAt(replayed.audioBuffer!.getChannelData(1), 4000, context.sampleRate)).toBeLessThan(0.005);
    } finally {
      warmup.destroy();

      for (const recording of recordings) {
        recording.destroy();
      }

      replay?.stop();
      voice.stop();
      input.destroy();

      for (const sound of sounds) {
        sound.destroy();
      }

      filter.destroy();
      silentBus.destroy();
      system.destroy();
      left.stop();
      right.stop();
      left.disconnect();
      right.disconnect();
      merger.disconnect();
      level.disconnect();

      for (const track of external.stream.getTracks()) {
        track.stop();
      }
    }
  });
});
