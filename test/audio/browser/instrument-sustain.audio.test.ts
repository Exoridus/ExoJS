import { Time } from '@codexo/exojs';
import { AudioInstrument, AudioSystem, getAudioContext, registerAudioWorkletProcessor, Sound } from '@codexo/exojs/audio';
import { userEvent } from 'vitest/browser';

import { AudioTimeline } from '../../../packages/exojs-audio-fx/src/AudioTimeline';
import { PcmCapture, type PcmCaptureBlock } from '../../../packages/exojs-audio-fx/src/PcmCapture';
import { TempoMap } from '../../../packages/exojs-audio-fx/src/TempoMap';
import captureSource from '../../../packages/exojs-audio-fx/src/worklets/pcm-capture.worklet.ts?worklet';
import captureTraceSource from '../../../packages/exojs-audio-fx/test/fixtures/pcm-capture-trace.worklet.ts?worklet';
import { recordInstrumentEvidence } from './_instrumentFixture';

/** Independent analytic amplitude for a constant sample through a native exponential release. */
const referenceGain = (frame: number, attack: number, release: number, tail: number): number => {
  if (frame < attack || frame >= release + tail) {
    return 0;
  }

  return frame < release ? 1 : Math.exp((-3 * (frame - release)) / tail);
};

const lastAudibleFrame = (samples: Float32Array): number => {
  for (let frame = samples.length - 1; frame >= 0; frame--) {
    if (Math.abs(samples[frame]!) > 0.00001) {
      return frame + 1;
    }
  }

  return 0;
};

it('renders pedal sustain past authored note-off and across a tempo change through the complete native timeline graph', async () => {
  const context = getAudioContext();
  const rate = context.sampleRate;
  const amplitude = 0.125;
  const releaseFrames = 512;
  const prefixFrames = 128;
  const observed = new Float32Array(prefixFrames + Math.ceil(rate) + releaseFrames);
  const coverage = new Uint8Array(observed.length);
  const trace: Array<Omit<PcmCaptureBlock, 'channels'>> = [];
  const nativeDiagnostics: Array<{ kind: string }> = [];
  let clockProbeSeen = false;
  let startupEmptyQuanta = 0;
  const button = document.createElement('button');
  button.textContent = 'Unlock native pedal qualification';
  document.body.append(button);
  const audio = new AudioSystem();
  // Stereo unity avoids a mono-to-stereo equal-power pan coefficient in the
  // bus chain; the capture reads the unmodified left plane explicitly.
  const buffer = context.createBuffer(2, Math.ceil(rate * 2), rate);
  buffer.getChannelData(0).fill(amplitude);
  buffer.getChannelData(1).fill(amplitude);
  const sound = new Sound(buffer);
  const instrument = new AudioInstrument({
    regions: [
      {
        sound,
        envelope: { attack: Time.seconds(0), decay: Time.seconds(0), sustainLevel: 1, release: Time.seconds(releaseFrames / rate) },
      },
    ],
  });
  const timeline = new AudioTimeline({
    tempo: new TempoMap([
      { beat: 0, bpm: 120 },
      { beat: 1, bpm: 60 },
    ]),
    length: 1.5,
  });
  timeline.addTrack(instrument).note(0, 60, 0.75).sustain(0.5, true).sustain(1.25, false);
  // The quieter control has the same note, sample and release but no pedal.
  timeline.addTrack(instrument, { volume: 0.5 }).note(0, 60, 0.75);

  let output: GainNode | null = null;
  const tap = context.createGain();
  const silence = context.createConstantSource();
  silence.offset.value = 0;
  silence.connect(tap);
  silence.start();
  // Register the exact production processor with a test-only observation
  // wrapper, using the normal context/name registration cache. The wrapper
  // delegates every callback and preserves all capture buffer transfers.
  const registration = registerAudioWorkletProcessor(context, 'exojs-pcm-capture', `${captureTraceSource}\n${captureSource}`);
  const capture = new PcmCapture({ source: tap, channels: 1, blockFrames: 512, poolSize: 8 });
  const failures: Error[] = [];
  let firstFrame = Infinity;
  let through = 0;
  let droppedFrames = 0;
  capture.onError.add(error => failures.push(error));
  capture.onData.add(block => {
    const { channels, ...timing } = block;
    trace.push(timing);
    droppedFrames += block.droppedFrames;
    const from = Math.max(block.startFrame, firstFrame);
    const end = Math.min(block.startFrame + block.frames, firstFrame + observed.length);

    if (end > from) {
      observed.set(channels[0]!.subarray(from - block.startFrame, end - block.startFrame), from - firstFrame);
      coverage.fill(1, from - firstFrame, end - firstFrame);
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
    await registration;
    await capture.ready;
    const node = (capture as unknown as { _node: AudioWorkletNode | null })._node;

    if (!node) {
      throw new Error('Native capture worklet is unavailable.');
    }

    node.port.addEventListener(
      'message',
      (
        event: MessageEvent<{ testClockProbe?: boolean; testStartupEmptyQuanta?: number; testClockDiagnostics?: Array<{ kind: string }> }>,
      ) => {
        if (event.data.testClockProbe === true) {
          clockProbeSeen = true;
          startupEmptyQuanta = event.data.testStartupEmptyQuanta ?? 0;
          nativeDiagnostics.push(...(event.data.testClockDiagnostics ?? []));
        }
      },
    );
    capture.start();
    const attackFrame = Math.ceil((context.currentTime + 0.2) * rate) + 17;
    firstFrame = attackFrame - prefixFrames;
    const prepared = audio.prepare(timeline, { startAt: attackFrame / rate, lookAhead: 1.2 });
    await prepared.ready;
    prepared.start();
    let waitFailure: Error | undefined;

    try {
      await expect.poll(() => through, { timeout: 5000 }).toBeGreaterThanOrEqual(firstFrame + observed.length);
    } catch (error) {
      waitFailure = error instanceof Error ? error : new Error('Pedal capture wait failed.', { cause: error });
    }

    capture.stop();
    // Independent clock integral: 0.75 beats at 120 BPM is 0.375 s.
    // Pedal-up at beat 1.25 is 1 * 0.5 s + 0.25 * 1 s = 0.75 s.
    const authoredOff = prefixFrames + 0.375 * rate;
    const pedalUp = prefixFrames + 0.75 * rate;
    const expectedEnd = Math.round(pedalUp + releaseFrames);
    const actualOnset = observed.findIndex(value => Math.abs(value) > 0.00001);
    const actualEnd = lastAudibleFrame(observed);
    const reference = new Float32Array(observed.length);
    let maximumError = 0;

    for (let frame = 0; frame < reference.length; frame++) {
      reference[frame] =
        amplitude *
        (referenceGain(frame, prefixFrames, pedalUp, releaseFrames) + 0.5 * referenceGain(frame, prefixFrames, authoredOff, releaseFrames));
      maximumError = Math.max(maximumError, Math.abs(observed[frame]! - reference[frame]!));
    }

    const evidence = context.createBuffer(2, observed.length, rate);
    evidence.copyToChannel(observed, 0);
    evidence.copyToChannel(reference, 1);
    await recordInstrumentEvidence(
      `instrument-pedal-sustain-${rate}`,
      {
        sampleRate: rate,
        nativeContexts: 1,
        graph: 'AudioSystem / AudioTimeline / AudioInstrument / Sound / PcmCapture',
        channelOrder: ['actual native output', 'independent amplitude reference'],
        firstFrame,
        attackFrame,
        authoredNoteOffFrame: firstFrame + authoredOff,
        pedalUpFrame: firstFrame + pedalUp,
        expectedEndFrame: firstFrame + expectedEnd,
        actualOnsetFrame: firstFrame + actualOnset,
        actualEndFrame: firstFrame + actualEnd,
        releaseFrames,
        maximumError,
        droppedFrames,
        clockProbeSeen,
        startupEmptyQuanta,
        nativeDiagnostics,
        coveredFrames: coverage.reduce((count, value) => count + value, 0),
        captureThroughFrame: through,
        waitFailure: waitFailure?.message ?? null,
        trace,
      },
      evidence,
    );

    if (waitFailure !== undefined) {
      throw waitFailure;
    }

    expect(failures).toEqual([]);
    expect(clockProbeSeen).toBe(true);
    expect(nativeDiagnostics.filter(({ kind }) => kind !== 'late')).toEqual([]);
    expect(droppedFrames).toBe(0);
    expect(coverage.every(value => value === 1)).toBe(true);
    expect(trace[0]!.startFrame).toBeLessThanOrEqual(firstFrame);
    expect(trace[0]).toMatchObject({ sequence: 0, discontinuity: true });

    for (let index = 1; index < trace.length; index++) {
      const prior = trace[index - 1]!;
      expect(trace[index]).toMatchObject({
        epoch: prior.epoch,
        sequence: prior.sequence + 1,
        startFrame: prior.startFrame + prior.frames,
        discontinuity: false,
      });
    }

    expect(actualOnset).toBe(prefixFrames);
    expect(actualEnd).toBe(expectedEnd);
    expect(maximumError).toBeLessThan(0.000001);
    expect(observed[Math.round(prefixFrames + 0.6 * rate)]).toBeCloseTo(amplitude, 7);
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
