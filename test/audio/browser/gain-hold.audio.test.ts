import { rampGain } from '#audio/rampGain';

const QUANTUM = 128;
const INPUT = 0.1;
const RAMP_SECONDS = 0.02;

interface GainObservation {
  readonly now: number;
  readonly frame: number;
  readonly readGain: number;
  readonly expectedGain: number;
  readonly maxDifference: number;
  readonly maxStep: number;
  readonly referenceStep: number;
  readonly actualBoundary: readonly number[];
  readonly referenceBoundary: readonly number[];
  readonly finalSample: number;
}

const largestStep = (samples: Float32Array, start: number): number => {
  let largest = 0;

  for (let frame = Math.max(1, start); frame < samples.length; frame++) {
    largest = Math.max(largest, Math.abs(samples[frame]! - samples[frame - 1]!));
  }

  return largest;
};

/** The render thread is suspended at a known quantum; no timer or message-port meter participates. */
const observeReplacement = async (sampleRate: number, block: number, mode: 'active' | 'idle' | 'settled'): Promise<GainObservation> => {
  const length = Math.ceil(sampleRate * 0.15);
  const context = new OfflineAudioContext(2, length, sampleRate);
  const actual = context.createGain();
  const reference = context.createGain();
  const merger = context.createChannelMerger(2);
  const source = context.createBufferSource();
  const buffer = context.createBuffer(1, length, sampleRate);
  buffer.getChannelData(0).fill(INPUT);
  source.buffer = buffer;
  source.connect(actual);
  source.connect(reference);
  actual.connect(merger, 0, 0);
  reference.connect(merger, 0, 1);
  merger.connect(context.destination);

  const initial = mode === 'idle' ? 0.5 : 0.3;
  actual.gain.setValueAtTime(initial, 0);
  reference.gain.setValueAtTime(initial, 0);

  if (mode !== 'idle') {
    actual.gain.linearRampToValueAtTime(1, RAMP_SECONDS);
    reference.gain.linearRampToValueAtTime(1, RAMP_SECONDS);
  }

  source.start(0);
  const checkpoint = context.suspend((block * QUANTUM + 0.25) / sampleRate);
  const rendered = context.startRendering();

  try {
    await checkpoint;
    const now = context.currentTime;
    const frame = Math.round(now * sampleRate);
    const readGain = actual.gain.value;
    const expectedGain = mode === 'idle' ? initial : initial + (1 - initial) * Math.min(1, now / RAMP_SECONDS);
    const fadeSeconds = mode === 'active' ? 0.05 : RAMP_SECONDS;

    rampGain(actual.gain, 0, now, fadeSeconds);
    reference.gain.cancelAndHoldAtTime(now);

    // Native hold truncates an active ramp at the exact automation value. An
    // idle or completed parameter still needs an explicit current-time anchor.
    if (mode !== 'active') {
      reference.gain.setValueAtTime(expectedGain, now);
    }

    reference.gain.linearRampToValueAtTime(0, now + fadeSeconds);
    await context.resume();
    const result = await rendered;
    const actualSamples = result.getChannelData(0);
    const referenceSamples = result.getChannelData(1);
    let maxDifference = 0;

    for (let index = 0; index < actualSamples.length; index++) {
      maxDifference = Math.max(maxDifference, Math.abs(actualSamples[index]! - referenceSamples[index]!));
    }

    return {
      now,
      frame,
      readGain,
      expectedGain,
      maxDifference,
      maxStep: largestStep(actualSamples, frame),
      referenceStep: largestStep(referenceSamples, frame),
      actualBoundary: Array.from(actualSamples.subarray(frame - 2, frame + 3)),
      referenceBoundary: Array.from(referenceSamples.subarray(frame - 2, frame + 3)),
      finalSample: actualSamples.at(-1)!,
    };
  } finally {
    if (context.state === 'suspended') {
      await context.resume();
    }

    await rendered;
    source.disconnect();
    actual.disconnect();
    reference.disconnect();
    merger.disconnect();
  }
};

describe.each([44100, 48000])('native gain replacement at %i Hz', sampleRate => {
  test.each([1, 2, 4, 6])('retains the rendered automation value when interrupted after %i quanta', async block => {
    const observed = await observeReplacement(sampleRate, block, 'active');
    console.info('Native gain replacement', { sampleRate, ...observed });

    expect(observed.frame).toBe(block * QUANTUM);
    expect(observed.referenceStep).toBeLessThan(0.001);
    expect(observed.maxStep).toBeLessThan(0.001);
    expect(observed.maxDifference).toBeLessThan(1e-6);
    expect(observed.finalSample).toBe(0);
  });

  test('starts a replacement from an idle gain at the requested time', async () => {
    const observed = await observeReplacement(sampleRate, 16, 'idle');
    console.info('Native gain replacement', { sampleRate, ...observed });

    expect(observed.frame).toBe(16 * QUANTUM);
    expect(observed.maxStep).toBeLessThan(0.001);
    expect(observed.maxDifference).toBeLessThan(1e-6);
    expect(observed.finalSample).toBe(0);
  });

  test('starts a replacement from a completed ramp at the requested time', async () => {
    const observed = await observeReplacement(sampleRate, 16, 'settled');
    console.info('Native gain replacement', { sampleRate, ...observed });

    expect(observed.frame).toBe(16 * QUANTUM);
    expect(observed.maxStep).toBeLessThan(0.001);
    expect(observed.maxDifference).toBeLessThan(1e-6);
    expect(observed.finalSample).toBe(0);
  });
});
