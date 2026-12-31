import { PitchEstimator, type PitchObservation } from '../../../../src/audio/dsp/processors/PitchEstimator';

const sine = (sampleRate: number, hz: number, length: number, offset = 0): Float32Array =>
  Float32Array.from({ length }, (_, i) => 0.6 * Math.sin((2 * Math.PI * hz * (i + offset)) / sampleRate));

describe('PitchEstimator', () => {
  it.each([8_000, 16_000, 44_100, 48_000, 96_000, 192_000])('tracks clean tones including range boundaries at %d Hz', rate => {
    for (const hz of [55, 82.4, 223.45, 440, 997.7, 1600]) {
      const estimator = new PitchEstimator(rate);
      const frames: PitchObservation[] = [];
      estimator.push(sine(rate, hz, estimator.windowSize + 2 * estimator.hopSize), frame => frames.push({ ...frame }));
      expect(frames).toHaveLength(3);

      for (const frame of frames) {
        expect(frame.voiced).toBe(true);
        expect(Math.abs(1200 * Math.log2(frame.frequencyHz! / hz))).toBeLessThan(12);
      }
    }
  });

  it('uses the supplied sample clock, resets across missing and invalid samples, and tunes note results', () => {
    const estimator = new PitchEstimator(48000, { referenceHz: 442 });
    const data = sine(48000, 442, estimator.windowSize);
    const frames: PitchObservation[] = [];

    const read = (frame: PitchObservation): void => {
      frames.push({ ...frame });
    };

    estimator.push(data.subarray(0, 100), read, 700);
    estimator.push(data.subarray(100), read);
    expect(frames[0]).toMatchObject({ epoch: 0, sequence: 0, endFrame: 700 + data.length, centerFrame: 700 + data.length / 2 });
    expect(frames[0]!.midi).toBeCloseTo(69, 2);
    expect(frames[0]!.cents).toBeCloseTo(0, 0);
    estimator.push(data, read, 10000);
    expect(frames[1]).toMatchObject({ epoch: 1, sequence: 0, endFrame: 10000 + data.length });
    estimator.push(new Float32Array([NaN, Infinity]), read);
    const nextEpoch = estimator.epoch;
    estimator.push(data, read);
    expect(frames[2]).toMatchObject({ epoch: nextEpoch, sequence: 0, endFrame: 10002 + 2 * data.length });
  });

  it('distinguishes raw level, AC activity, clipping and periodic pitch', () => {
    const estimator = new PitchEstimator(48000);
    const frames: PitchObservation[] = [];

    for (const level of [0, 1, 0.00001]) {
      estimator.reset();
      estimator.push(new Float32Array(estimator.windowSize).fill(level), frame => frames.push({ ...frame }));
    }

    expect(frames[1]).toMatchObject({ rms: 1, peak: 1, clippedSamples: estimator.windowSize });

    for (const frame of frames) {
      expect(frame).toMatchObject({ active: false, voiced: false, frequencyHz: null, midi: null, cents: null });
    }
  });

  it('tracks an abrupt semitone after one full new window and clears pitch during a silent interval', () => {
    const rate = 48000;
    const d = new PitchEstimator(rate);
    const frames: PitchObservation[] = [];

    const read = (frame: PitchObservation): void => {
      frames.push({ ...frame });
    };

    d.push(sine(rate, 220, d.windowSize * 2), read);
    const second = 220 * 2 ** (1 / 12);
    d.push(sine(rate, second, d.windowSize * 2), read);
    const stable = frames.filter(f => f.endFrame >= 3 * d.windowSize);
    expect(stable.length).toBeGreaterThan(0);
    expect(stable.every(f => Math.abs(1200 * Math.log2(f.frequencyHz! / second)) < 5)).toBe(true);
    d.push(new Float32Array(d.windowSize + d.hopSize), read);
    expect(frames.at(-1)).toMatchObject({ voiced: false, frequencyHz: null, active: false, epoch: 0 });
  });

  it('honors custom low and high ranges and rejects an out-of-range pure oscillator', () => {
    for (const [minHz, maxHz, hz] of [
      [20, 400, 29.3],
      [300, 3900, 3000],
      [150, 260, 442],
    ] as const) {
      const rate = 48000;
      const estimator = new PitchEstimator(rate, { minHz, maxHz });
      estimator.push(sine(rate, hz, estimator.windowSize), frame => {
        if (hz > maxHz) {
          expect(frame.voiced).toBe(false);
        } else {
          expect(Math.abs(1200 * Math.log2(frame.frequencyHz! / hz))).toBeLessThan(3);
        }
      });
    }
  });

  it('preserves stream position when callbacks fail or attempt nested consumption', () => {
    const estimator = new PitchEstimator(48000);
    const tone = sine(48000, 330, estimator.windowSize);
    const read = (): void => estimator.push(tone, () => {});
    expect(() => estimator.push(tone, read)).toThrow('inside its observation callback');
    const end = estimator.windowSize + estimator.hopSize;
    const take = vi.fn();
    estimator.push(tone.subarray(0, estimator.hopSize), take);
    expect(take).toHaveBeenCalledWith(expect.objectContaining({ epoch: 0, sequence: 1, endFrame: end }));
    estimator.push(tone, () => estimator.reset());
    expect(estimator.epoch).toBe(1);
  });

  it('rejects unsupported configurations and invalid frame coordinates', () => {
    expect(() => new PitchEstimator(0)).toThrow();
    expect(() => new PitchEstimator(48000, { minHz: 55, windowSize: 128 })).toThrow();
    expect(() => new PitchEstimator(48000, { hopSize: 1 })).toThrow();
    expect(() => new PitchEstimator(48000).push(new Float32Array(2), () => {}, Number.MAX_SAFE_INTEGER)).toThrow();
  });
});
