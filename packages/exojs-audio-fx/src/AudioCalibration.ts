import type { Seconds } from '@codexo/exojs';

import { finite } from './musicalTime';

/** Two times in seconds for the same identified event, in the chosen observation and reference clocks. */
export interface AudioCalibrationPair {
  readonly referenceTime: number;
  readonly observedTime: number;
}

const median = (values: number[]): number => {
  values.sort((a, b) => a - b);
  const middle = Math.floor(values.length / 2);
  const hi = values[middle]!;

  if (values.length % 2 !== 0) {
    return hi;
  }

  const lo = values[middle - 1]!;

  // Avoid overflowing the sum for large finite same-sign offsets.
  return Math.sign(lo) === Math.sign(hi) ? lo + (hi - lo) / 2 : (lo + hi) / 2;
};

/** Immutable estimate for a particular pair of clocks, device path and observation method. */
export class AudioCalibration {
  private constructor(
    /** Median observed minus reference time. Positive means observed late. */
    public readonly offsetSeconds: Seconds,
    /** Median absolute offset deviation, or null with only one sample. Includes any drift. */
    public readonly jitterSeconds: Seconds | null,
    /** Offset trend in microseconds per reference second, or null with fewer than four distinct events. */
    public readonly driftPpm: number | null,
    public readonly sampleCount: number,
    /** Caller-supplied description of the measurement path, source and clock domains. */
    public readonly provenance: string,
  ) {
    Object.freeze(this);
  }

  /** Estimates a fixed offset, spread and optional drift from distinct reference events in any order. */
  public static estimate(pairs: readonly AudioCalibrationPair[], provenance: string): AudioCalibration {
    if (pairs.length === 0 || !provenance.trim()) {
      throw new RangeError('Calibration needs at least one pair and a description of its provenance.');
    }

    const samples = Array.from(pairs, ({ referenceTime, observedTime }) => ({
      time: finite(referenceTime, 'Reference time'),
      offset: finite(finite(observedTime, 'Observed time') - referenceTime, 'Event offset'),
    })).sort((a, b) => a.time - b.time);

    for (let i = 1; i < samples.length; i++) {
      if (samples[i]!.time === samples[i - 1]!.time) {
        throw new RangeError('Each calibration pair must identify a distinct reference time.');
      }
    }

    const offset = median(samples.map(sample => sample.offset)) as Seconds;
    const jitter =
      samples.length > 1 ? (median(samples.map(sample => finite(Math.abs(sample.offset - offset), 'Offset deviation'))) as Seconds) : null;
    let drift: number | null = null;

    if (samples.length >= 4) {
      const half = Math.floor(samples.length / 2);
      const slopes: number[] = [];

      for (let i = 0; i < half; i++) {
        const early = samples[i]!;
        const late = samples[samples.length - half + i]!;
        const span = late.time - early.time;
        const change = late.offset - early.offset;
        // Scaling before subtraction retains a finite ratio for opposite-sign endpoints near Number.MAX_VALUE.
        const slope =
          Number.isFinite(span) && Number.isFinite(change)
            ? change / span
            : (late.offset / 2 - early.offset / 2) / (late.time / 2 - early.time / 2);
        slopes.push(finite(slope * 1e6, 'Offset drift'));
      }

      drift = median(slopes);
    }

    return new AudioCalibration(offset, jitter, drift, samples.length, provenance);
  }

  /** Applies just the measured fixed offset to an observation. Drift is diagnostic. */
  public toReferenceTime(observedTime: number): Seconds {
    return finite(finite(observedTime, 'Observed time') - this.offsetSeconds, 'Mapped reference time') as Seconds;
  }
}
