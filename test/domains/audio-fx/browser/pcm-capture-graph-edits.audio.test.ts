import { getAudioContext, registerAudioWorkletProcessor } from '@codexo/exojs/audio';
import { userEvent } from 'vitest/browser';

import { PcmCapture } from '../../../../src/audio/dsp/PcmCapture';
import lateClockSource from '../fixtures/late-clock-counter.worklet.ts?worklet';

const scale = 2 ** 22;

it('captures contiguous samples while graph edits make the native clock late', async () => {
  const context = getAudioContext();
  const button = document.createElement('button');
  document.body.append(button);
  await userEvent.click(button);
  await context.resume();
  await registerAudioWorkletProcessor(context, 'late-clock-counter', lateClockSource);

  // Every sample names its own frame, so a lost, repeated or shifted quantum is visible.
  const ramp = context.createBuffer(1, Math.ceil(context.sampleRate * 20), context.sampleRate);
  const reference = ramp.getChannelData(0);

  for (let frame = 0; frame < reference.length; frame++) {
    reference[frame] = (frame + 1) / scale;
  }

  const input = context.createBufferSource();
  input.buffer = ramp;
  const counter = new AudioWorkletNode(context, 'late-clock-counter', { numberOfOutputs: 0 });
  input.connect(counter);
  let late = 0;

  counter.port.onmessage = (event: MessageEvent<number>) => {
    late = event.data;
  };

  const capture = new PcmCapture({ source: input, blockFrames: 1024, poolSize: 16 });
  const problems: string[] = [];
  let blocks = 0;
  let nextFrame = -1;
  let origin = Number.NaN;
  let dropped = 0;
  capture.onData.add(block => {
    const samples = block.channels[0]!;
    dropped += block.droppedFrames;

    if (nextFrame >= 0 && (block.discontinuity || block.startFrame !== nextFrame)) {
      problems.push(`block ${block.sequence} starts at ${block.startFrame}, expected ${nextFrame}`);
    }

    nextFrame = block.startFrame + block.frames;
    blocks++;

    for (let frame = 0; frame < block.frames; frame++) {
      const position = Math.round(samples[frame]! * scale) - 1;

      // Silence precedes the source start; afterwards the offset between graph
      // frame and sample position is one constant for the whole recording.
      if (position === -1 && Number.isNaN(origin)) {
        continue;
      }

      const offset = block.startFrame + frame - position;
      origin = Number.isNaN(origin) ? offset : origin;

      if (offset !== origin) {
        problems.push(`block ${block.sequence} frame ${frame} is shifted by ${offset - origin}`);
        break;
      }
    }
  });

  try {
    await capture.ready;
    capture.start();
    input.start();
    await expect.poll(() => blocks).toBeGreaterThanOrEqual(2);
    const before = late;
    const start = blocks;

    // Each edit takes the graph lock that the render thread needs to refresh its
    // clock. Yielding between short bursts keeps capture buffers returning.
    await expect
      .poll(
        () => {
          const from = context.createGain();
          const to = context.createGain();

          for (let edit = 0; edit < 400; edit++) {
            from.connect(to);
            from.disconnect();
          }

          return blocks - start;
        },
        { interval: 1, timeout: 12_000 },
      )
      .toBeGreaterThanOrEqual(40);
    console.info('Repeated clock readings during graph edits', late - before);
    const through = blocks + 2;
    await expect.poll(() => blocks).toBeGreaterThanOrEqual(through);

    expect(problems).toEqual([]);
    expect(dropped).toBe(0);
    expect(Number.isNaN(origin)).toBe(false);
  } finally {
    capture.destroy();
    counter.port.postMessage('stop');
    counter.port.close();
    input.stop();
    input.disconnect();
    counter.disconnect();
    button.remove();
  }
});
