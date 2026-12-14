import { AudioInstrument, AudioRegion, AudioSystem, getAudioContext, Sound, Time } from '@codexo/exojs';
import { userEvent } from 'vitest/browser';

import { AudioTimeline } from '../../src/AudioTimeline';
import { PcmCapture } from '../../src/PcmCapture';

it('captures the complete native timeline graph through an actual worklet during a main-thread stall', async () => {
  const context = getAudioContext();
  const button = document.createElement('button');
  document.body.append(button);
  const audio = new AudioSystem();
  const buffer = context.createBuffer(1, Math.round(context.sampleRate * 0.02), context.sampleRate);
  buffer.getChannelData(0).fill(0.125);
  const sound = new Sound(buffer);
  const instrument = new AudioInstrument({
    regions: [
      new AudioRegion({ sound, envelope: { attack: Time.seconds(0), decay: Time.seconds(0), sustainLevel: 1, release: Time.seconds(0) } }),
    ],
  });
  const timeline = new AudioTimeline({ bpm: 300, length: 2 });
  timeline.addTrack(instrument).note(0, 60, 0.1).note(1, 60, 0.1);
  timeline.addTrack(sound).trigger(0.5).trigger(1.5);
  let output: GainNode | null = null;
  const tap = context.createGain();
  // Keep the parallel measurement tap active after the final source ends so
  // release edges and subsequent silence remain observable when the engine
  // removes idle input channels. This adds exactly zero to the music signal.
  const silence = context.createConstantSource();
  silence.offset.value = 0;
  silence.connect(tap);
  silence.start();
  const capture = new PcmCapture({ source: tap, blockFrames: 1024, poolSize: 8 });
  const attacks: number[] = [];
  const releases: number[] = [];
  let previous = false;
  let through = 0;
  let dropped = 0;
  capture.onData.add(block => {
    dropped += block.droppedFrames;

    for (let frame = 0; frame < block.frames; frame++) {
      const present = Math.abs(block.channels[0]![frame]!) > 0.00001;

      if (present !== previous) {
        (present ? attacks : releases).push(block.startFrame + frame);
      }

      previous = present;
    }

    through = block.startFrame + block.frames;
  });

  try {
    await userEvent.click(button);
    await context.resume();
    await expect.poll(() => audio.music.getOutputNode()).not.toBeNull();
    output = audio.music.getOutputNode();

    if (!output) {
      throw new Error('Audio unlock did not initialize the native music bus.');
    }

    output.connect(tap);
    await capture.ready;
    capture.start();
    const startFrame = Math.ceil((context.currentTime + 0.2) * context.sampleRate);
    const startAt = startFrame / context.sampleRate;
    const prepared = audio.prepare(timeline, { startAt, lookAhead: 0.5 });
    await prepared.ready;
    const music = prepared.start();
    sound._evictBuffer();
    await expect.poll(() => context.currentTime).toBeGreaterThan(startAt + 0.03);
    const stalledAt = performance.now();

    // Deliberate qualification load: all four native deadlines are inside the bounded lookahead.
    while (performance.now() - stalledAt < 80) {
      // A render-frame callback cannot deliver musical attacks while this thread is stalled.
    }

    const stallMs = performance.now() - stalledAt;
    await expect.poll(() => through).toBeGreaterThan(startFrame + 0.34 * context.sampleRate);
    const expectedAttacks = [0, 0.1, 0.2, 0.3].map(offset => Math.round(startFrame + offset * context.sampleRate));
    const expectedReleases = expectedAttacks.map(frame => frame + buffer.length);
    expect(dropped).toBe(0);
    expect(attacks).toHaveLength(4);
    expect(releases).toHaveLength(4);
    const onsetErrors = attacks.map((frame, index) => frame - expectedAttacks[index]!);
    const releaseErrors = releases.map((frame, index) => frame - expectedReleases[index]!);
    expect(onsetErrors.every(error => Math.abs(error) <= 1)).toBe(true);
    expect(releaseErrors.every(error => Math.abs(error) <= 1)).toBe(true);
    console.info(
      `timeline-pcm ${JSON.stringify({ fixture: 'live-native-graph-worklet', sampleRate: context.sampleRate, measuredAttacks: attacks, measuredReleases: releases, onsetErrors, releaseErrors, droppedFrames: dropped, stallMs, lookAhead: 0.5, nativeContexts: 1 })}`,
    );
    music.destroy();
  } finally {
    capture.destroy();
    timeline.destroy();
    instrument.destroy();
    sound.destroy();
    output?.disconnect(tap);
    silence.stop();
    silence.disconnect();
    tap.disconnect();
    audio.destroy();
    button.remove();
  }
});
