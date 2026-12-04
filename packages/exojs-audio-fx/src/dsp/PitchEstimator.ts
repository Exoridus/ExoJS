import { transformComplex } from './fft';

/** Fixed analysis parameters. Sample counts refer to the unresampled mono input. */
export interface PitchEstimatorOptions {
  readonly minHz?: number;
  readonly maxHz?: number;
  readonly windowSize?: number;
  readonly hopSize?: number;
  readonly referenceHz?: number;
  readonly silenceRms?: number;
  readonly minPeriodicity?: number;
}

/** One window of mono PCM. Frame coordinates belong to the supplied sample clock. */
export interface PitchObservation {
  readonly epoch: number;
  readonly sequence: number;
  readonly centerFrame: number;
  readonly endFrame: number;
  /** Window midpoint, in seconds. */
  readonly audioTime: number;
  /** Exclusive window end, in seconds. */
  readonly endAudioTime: number;
  readonly voiced: boolean;
  readonly frequencyHz: number | null;
  /** Continuous equal-tempered note number, relative to referenceHz at MIDI 69. */
  readonly midi: number | null;
  /** Signed deviation from the nearest equal-tempered semitone. */
  readonly cents: number | null;
  /** Normalized periodic similarity, 0..1. No probabilistic interpretation. */
  readonly periodicity: number;
  readonly rms: number;
  readonly peak: number;
  /** Number of input samples with absolute amplitude >= 1. */
  readonly clippedSamples: number;
  /** DC-removed RMS exceeds the configured energy floor. */
  readonly active: boolean;
}

const checkRange = (value: number, min: number, max: number, name: string): void => {
  if (!Number.isFinite(value) || value < min || value > max) {
    throw new RangeError(`${name} must be finite and between ${min} and ${max}.`);
  }
};

/** @internal Resolve once on the control thread before constructing a live processor. */
export const resolvePitchOptions = (sampleRate: number, options: PitchEstimatorOptions): Required<PitchEstimatorOptions> => {
  checkRange(sampleRate, 8000, 192000, 'sampleRate');
  const minHz = options.minHz ?? 55;
  const maxHz = options.maxHz ?? 1600;
  checkRange(minHz, 20, sampleRate / 4, 'minHz');
  checkRange(maxHz, minHz, sampleRate / 4, 'maxHz');

  if (minHz === maxHz) {
    throw new RangeError('maxHz must exceed minHz.');
  }

  const windowSize = options.windowSize ?? Math.ceil(Math.max(sampleRate * 0.046, (2.5 * sampleRate) / minHz));
  const hopSize = options.hopSize ?? Math.min(windowSize, Math.max(Math.ceil(windowSize / 16), Math.round(sampleRate * 0.012)));
  checkRange(windowSize, Math.max(64, Math.ceil((2 * sampleRate) / minHz) + 2), 32768, 'windowSize');
  checkRange(hopSize, Math.ceil(windowSize / 16), windowSize, 'hopSize');

  if (!Number.isInteger(windowSize) || !Number.isInteger(hopSize)) {
    throw new RangeError('Pitch window and hop sizes must be integer sample counts.');
  }

  const referenceHz = options.referenceHz ?? 440;
  const silenceRms = options.silenceRms ?? 0.001;
  const minPeriodicity = options.minPeriodicity ?? 0.85;
  checkRange(referenceHz, 1, 20000, 'referenceHz');
  checkRange(silenceRms, 0, 1, 'silenceRms');
  checkRange(minPeriodicity, 0.01, 1, 'minPeriodicity');

  return { minHz, maxHz, windowSize, hopSize, referenceHz, silenceRms, minPeriodicity };
};

/** Stateful monophonic period estimator for contiguous or frame-stamped Float32 PCM. */
export class PitchEstimator {
  public readonly sampleRate: number;
  public readonly windowSize: number;
  public readonly hopSize: number;
  private readonly _options: Required<PitchEstimatorOptions>;
  private readonly _ring: Float32Array;
  private readonly _real: Float32Array;
  private readonly _imag: Float32Array;
  private readonly _sines: Float32Array;
  private readonly _energy: Float64Array;
  private readonly _similarity: Float32Array;
  private readonly _peaks: Uint16Array;
  private _write = 0;
  private _remaining: number;
  private _nextFrame: number | null = null;
  private _epoch = 0;
  private _sequence = 0;
  private _previousHz = 0;
  private _notifying = false;
  private readonly _frame: { -readonly [K in keyof PitchObservation]: PitchObservation[K] } = {
    epoch: 0,
    sequence: 0,
    centerFrame: 0,
    endFrame: 0,
    audioTime: 0,
    endAudioTime: 0,
    voiced: false,
    frequencyHz: null,
    midi: null,
    cents: null,
    periodicity: 0,
    rms: 0,
    peak: 0,
    clippedSamples: 0,
    active: false,
  };

  public constructor(sampleRate: number, options: PitchEstimatorOptions = {}) {
    this._options = resolvePitchOptions(sampleRate, options);
    this.sampleRate = sampleRate;
    this.windowSize = this._options.windowSize;
    this.hopSize = this._options.hopSize;
    this._remaining = this.windowSize;
    this._ring = new Float32Array(this.windowSize);
    const lags = Math.ceil(sampleRate / this._options.minHz) + 2;
    // Only the first lags of the linear autocorrelation are needed.
    const size = 2 ** Math.ceil(Math.log2(this.windowSize + lags));
    this._real = new Float32Array(size);
    this._imag = new Float32Array(size);
    this._sines = Float32Array.from({ length: size }, (_, i) => Math.sin((2 * Math.PI * i) / size));
    this._energy = new Float64Array(this.windowSize + 1);
    this._similarity = new Float32Array(lags);
    this._peaks = new Uint16Array(Math.ceil(lags / 2));
  }

  public get epoch(): number {
    return this._epoch;
  }

  /** Discard overlap, note smoothing and sequence. A new unstamped stream starts at frame zero. */
  public reset(): void {
    this._epoch++;
    this._sequence = 0;
    this._remaining = this.windowSize;
    this._write = 0;
    this._previousHz = 0;
    this._nextFrame = null;
  }

  /** The synchronous callback borrows one reused observation. Copy it before retaining it. */
  public push(samples: Float32Array, observe: (observation: PitchObservation) => void, startFrame = this._nextFrame ?? 0): void {
    if (this._notifying) {
      throw new Error('PitchEstimator.push cannot consume more PCM inside its observation callback.');
    }

    if (!Number.isSafeInteger(startFrame) || startFrame < 0 || !Number.isSafeInteger(startFrame + samples.length)) {
      throw new RangeError('Pitch frame coordinates must be nonnegative safe integers.');
    }

    if (samples.length === 0) {
      return;
    }

    if (this._nextFrame !== null && startFrame !== this._nextFrame) {
      this.reset();
    }

    for (let i = 0; i < samples.length; i++) {
      const value = samples[i]!;

      if (!Number.isFinite(value)) {
        if (this._remaining !== this.windowSize || this._sequence > 0) {
          this.reset();
        }
      } else {
        this._ring[this._write++] = value;

        if (this._write === this.windowSize) {
          this._write = 0;
        }

        this._remaining--;
      }

      this._nextFrame = startFrame + i + 1;

      if (this._remaining === 0) {
        this._remaining = this.hopSize;
        this._analyse(this._nextFrame);
        const epoch = this._epoch;
        this._notifying = true;

        try {
          observe(this._frame);
        } finally {
          this._notifying = false;
        }

        if (epoch !== this._epoch) {
          return;
        }
      }
    }
  }

  private _analyse(end: number): void {
    const frame = this._frame;
    const window = this.windowSize;
    let sum = 0;
    let rawEnergy = 0;
    let peak = 0;
    let clipped = 0;
    let read = this._write;

    for (let i = 0; i < window; i++) {
      const sample = this._ring[read++]!;

      if (read === window) {
        read = 0;
      }

      this._real[i] = sample;
      sum += sample;
      rawEnergy += sample * sample;
      peak = Math.max(peak, Math.abs(sample));

      if (Math.abs(sample) >= 1) {
        clipped++;
      }
    }

    const mean = sum / window;
    // Scale before squaring in the FFT to handle even full-range Float32 inputs.
    const scale = peak > 0 ? 1 / peak : 1;
    let acEnergy = 0;

    for (let i = 0; i < window; i++) {
      const centered = (this._real[i]! - mean) * scale;
      this._real[i] = centered;
      acEnergy += centered * centered;
      this._energy[i + 1] = acEnergy;
    }

    frame.epoch = this._epoch;
    frame.sequence = this._sequence++;
    frame.endFrame = end;
    frame.centerFrame = end - window / 2;
    frame.audioTime = frame.centerFrame / this.sampleRate;
    frame.endAudioTime = end / this.sampleRate;
    frame.rms = Math.sqrt(rawEnergy / window);
    frame.peak = peak;
    frame.clippedSamples = clipped;
    frame.active = Math.sqrt(acEnergy / window) / scale > this._options.silenceRms;
    frame.periodicity = 0;
    let hz = frame.active ? this._estimate(mean) : 0;

    if (hz > 0 && this._previousHz > 0 && Math.abs(1200 * Math.log2(hz / this._previousHz)) < 30) {
      hz = Math.exp(0.8 * Math.log(hz) + 0.2 * Math.log(this._previousHz));
    }

    this._previousHz = hz;
    const midi = hz > 0 ? 69 + 12 * Math.log2(hz / this._options.referenceHz) : null;
    frame.voiced = hz > 0;
    frame.frequencyHz = hz || null;
    frame.midi = midi;
    frame.cents = midi === null ? null : 100 * (midi - Math.round(midi));
  }

  private _estimate(mean: number): number {
    const real = this._real;
    const imag = this._imag;
    real.fill(0, this.windowSize);
    imag.fill(0);
    transformComplex(real, imag, this._sines);

    for (let i = 0; i < real.length; i++) {
      real[i] = real[i]! * real[i]! + imag[i]! * imag[i]!;
    }

    imag.fill(0);
    // Power is real and even, so the real forward and inverse sums coincide.
    transformComplex(real, imag, this._sines);
    const similarity = this._similarity;
    const energy = this._energy;

    for (let lag = 0; lag < similarity.length; lag++) {
      const norm = energy[this.windowSize - lag]! + energy[this.windowSize]! - energy[lag]!;
      similarity[lag] = norm > 0 ? (2 * real[lag]!) / (real.length * norm) : 0;
    }

    // Ignore lag zero's positive lobe. Keep only the strongest local maximum in each subsequent positive lobe.
    let crossed = false;
    let count = 0;
    let lobe = 0;

    for (let lag = 1; lag < similarity.length - 1; lag++) {
      const y = similarity[lag]!;

      if (y <= 0) {
        crossed = true;

        if (lobe > 0) {
          this._peaks[count++] = lobe;
          lobe = 0;
        }
      } else if (crossed && y >= similarity[lag - 1]! && y > similarity[lag + 1]! && (lobe === 0 || y > similarity[lobe]!)) {
        lobe = lag;
      }
    }

    if (lobe > 0) {
      this._peaks[count++] = lobe;
    }

    let best = 0;

    for (let i = 0; i < count; i++) {
      const lag = this._peaks[i]!;
      const y = similarity[lag]!;
      const left = similarity[lag - 1]!;
      const right = similarity[lag + 1]!;
      const offset = (left - right) / (2 * (left - 2 * y + right));
      const height = Math.min(1, y - 0.25 * (left - right) * offset);
      // The FFT scratch is free now. Keep interpolated candidates so fractional periods compete fairly.
      real[i] = height;
      imag[i] = lag + offset;
      best = Math.max(best, real[i]!);
    }

    const threshold = Math.max(this._options.minPeriodicity, 0.93 * best);
    this._frame.periodicity = best;

    for (let i = 0; i < count; i++) {
      if (real[i]! < threshold) {
        continue;
      }

      let selected = i;

      // A faint fundamental beneath a dominant second harmonic can satisfy the early-peak rule an octave high.
      // Consider the double period only when its stronger recurrence is corroborated by energy at the lower pitch.
      for (let j = i + 1; j < count && imag[j]! < 2.03 * imag[i]!; j++) {
        if (imag[j]! > 1.97 * imag[i]! && real[j]! > Math.max(0.995, real[i]! + 0.001) && this._hasFundamental(imag[j]!, mean)) {
          selected = j;
          break;
        }
      }

      const hz = this.sampleRate / imag[selected]!;
      this._frame.periodicity = real[selected]!;

      // Allow sub-sample interpolation error on an exact boundary (0.5%).
      return hz >= this._options.minHz * 0.995 && hz <= this._options.maxHz * 1.005
        ? Math.max(this._options.minHz, Math.min(this._options.maxHz, hz))
        : 0;
    }

    return 0;
  }

  private _hasFundamental(period: number, mean: number): boolean {
    // An integer number of candidate cycles and a Hann taper suppress leakage from the much louder octave.
    const cycles = Math.floor(this.windowSize / period);

    if (cycles < 2) {
      return false;
    }

    const length = Math.round(cycles * period);
    const step = (2 * Math.PI * cycles) / length;
    let read = this._write;
    let re = 0;
    let im = 0;
    let power = 0;

    for (let i = 0; i < length; i++) {
      const weight = 1 - Math.cos((2 * Math.PI * i) / length);
      const sample = this._ring[read++]! - mean;

      if (read === this.windowSize) {
        read = 0;
      }

      const weighted = weight * sample;
      re += weighted * Math.cos(step * i);
      im -= weighted * Math.sin(step * i);
      power += weighted * sample;
    }

    return 4 * (re * re + im * im) > 0.02 ** 2 * length * power;
  }
}
