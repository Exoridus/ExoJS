import { Time } from '@codexo/exojs';
import { AudioInstrument, AudioRegion, AudioSystem, getAudioContext, Sound } from '@codexo/exojs/audio';
import { userEvent } from 'vitest/browser';

import { AudioTimeline } from '../../../../src/audio/music/AudioTimeline';
import { PcmCapture } from '../../../../src/audio/dsp/PcmCapture';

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
  const trace: Array<{
    sequence: number;
    epoch: number;
    startFrame: number;
    frames: number;
    gapFrames: number | null;
    droppedFrames: number;
    discontinuity: boolean;
    contextFrame: number;
    receivedAtMs: number;
  }> = [];
  let omittedBlocks = 0;
  let precedingEnd: number | null = null;
  let startFrame = 0;
  let stallMs = 0;
  let stallStartFrame = 0;
  let stallEndFrame = 0;
  let reported = false;

  const report = (): void => {
    const expectedAttacks = [0, 0.1, 0.2, 0.3].map(offset => Math.round(startFrame + offset * context.sampleRate));
    const expectedReleases = expectedAttacks.map(frame => frame + buffer.length);
    console.info(
      `timeline-pcm ${JSON.stringify({ fixture: 'live-native-graph-worklet', sampleRate: context.sampleRate, startFrame, measuredAttacks: attacks, measuredReleases: releases, expectedAttacks, expectedReleases, onsetErrors: attacks.map((frame, index) => frame - expectedAttacks[index]!), releaseErrors: releases.map((frame, index) => frame - expectedReleases[index]!), droppedFrames: dropped, stallMs, stallStartFrame, stallEndFrame, lookAhead: 0.5, nativeContexts: 1, capture: { blockFrames: capture.blockFrames, poolSize: capture.poolSize, capacityMs: (1000 * capture.blockFrames * capture.poolSize) / context.sampleRate }, through, trace, omittedBlocks })}`,
    );
    reported = true;
  };

  capture.onData.add(block => {
    dropped += block.droppedFrames;

    if (trace.length < 128) {
      trace.push({
        sequence: block.sequence,
        epoch: block.epoch,
        startFrame: block.startFrame,
        frames: block.frames,
        gapFrames: precedingEnd === null ? null : block.startFrame - precedingEnd,
        droppedFrames: block.droppedFrames,
        discontinuity: block.discontinuity,
        contextFrame: Math.round(context.currentTime * context.sampleRate),
        receivedAtMs: performance.now(),
      });
    } else {
      omittedBlocks++;
    }

    precedingEnd = block.startFrame + block.frames;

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
    startFrame = Math.ceil((context.currentTime + 0.2) * context.sampleRate);
    const startAt = startFrame / context.sampleRate;
    const prepared = audio.prepare(timeline, { startAt, lookAhead: 0.5 });
    await prepared.ready;
    const music = prepared.start();
    sound._evictBuffer();
    await expect.poll(() => context.currentTime).toBeGreaterThan(startAt + 0.03);
    stallStartFrame = Math.round(context.currentTime * context.sampleRate);
    const stalledAt = performance.now();

    // Deliberate qualification load: all four native deadlines are inside the bounded lookahead.
    while (performance.now() - stalledAt < 80) {
      // A render-frame callback cannot deliver musical attacks while this thread is stalled.
    }

    stallMs = performance.now() - stalledAt;
    stallEndFrame = Math.round(context.currentTime * context.sampleRate);
    await expect.poll(() => through).toBeGreaterThan(startFrame + 0.34 * context.sampleRate);
    const expectedAttacks = [0, 0.1, 0.2, 0.3].map(offset => Math.round(startFrame + offset * context.sampleRate));
    const expectedReleases = expectedAttacks.map(frame => frame + buffer.length);
    report();
    expect(dropped).toBe(0);
    expect(attacks).toHaveLength(4);
    expect(releases).toHaveLength(4);
    const onsetErrors = attacks.map((frame, index) => frame - expectedAttacks[index]!);
    const releaseErrors = releases.map((frame, index) => frame - expectedReleases[index]!);
    expect(onsetErrors.every(error => Math.abs(error) <= 1)).toBe(true);
    expect(releaseErrors.every(error => Math.abs(error) <= 1)).toBe(true);
    music.destroy();
  } finally {
    if (!reported) {
      report();
    }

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
