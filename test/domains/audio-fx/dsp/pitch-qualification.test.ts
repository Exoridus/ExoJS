import { PitchEstimator } from '../../../../src/audio/dsp/processors/PitchEstimator';

const rate = 24_000;
const tau = 2 * Math.PI;
type Kind =
  | 'tone'
  | 'harmonic'
  | 'missing'
  | 'weak-fundamental'
  | 'clipped'
  | 'vibrato'
  | 'glissando'
  | 'step'
  | 'snr20'
  | 'snr10'
  | 'snr0'
  | 'silence'
  | 'dc'
  | 'noise'
  | 'impulse';

const pitchAt = (kind: Kind, base: number, t: number): number => {
  if (kind === 'vibrato') {
    return base * 2 ** ((0.5 * Math.sin(tau * 5 * t)) / 12);
  }

  if (kind === 'glissando') {
    return base * 2 ** (1.2 * t);
  }

  if (kind === 'step' && t >= 0.24) {
    return base * 2;
  }

  return base;
};

const fixture = (kind: Kind, base: number, seed: number): Float32Array => {
  let phase = seed / 10;
  let state = seed;

  return Float32Array.from({ length: 0.48 * rate }, (_, i) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    const noise = (2 * state) / 2 ** 32 - 1;
    phase += (tau * pitchAt(kind, base, i / rate)) / rate;
    const sin = Math.sin(phase);

    switch (kind) {
      case 'silence':
        return 0;
      case 'dc':
        return 0.15;
      case 'noise':
        return noise;
      case 'impulse':
        return i % 3419 === 0 ? 1 : 0;
      case 'missing':
        return 0.4 * Math.sin(2 * phase) + 0.32 * Math.sin(3 * phase);
      case 'harmonic':
        return 0.33 * sin + 0.25 * Math.sin(2 * phase + 1.5) + 0.2 * Math.sin(3 * phase - 0.2);
      case 'weak-fundamental':
        return 0.03 * sin + 0.85 * Math.sin(2 * phase);
      case 'clipped':
        return Math.max(-1, Math.min(1, 3 * sin + 0.02));
      case 'snr20':
      case 'snr10':
      case 'snr0':
        return 0.5 * sin + (Math.sqrt(1.5) * 0.5 * noise) / 10 ** (Number(kind.slice(3)) / 20);
      default:
        return 0.5 * sin;
    }
  });
};

// Time-domain YIN reference: fixed support at all lags, CMNDF, first trough below 0.15,
// then parabolic interpolation. Shares the tested range, energy floor and input frames.
const directYin = (input: Float32Array, difference: Float64Array): number | null => {
  const support = input.length - difference.length;
  let mean = 0;
  let energy = 0;

  for (const x of input) {
    mean += x;
    energy += x * x;
  }

  if (energy / input.length - (mean / input.length) ** 2 <= 0.001 ** 2) {
    return null;
  }

  let sum = 0;
  difference[0] = 1;

  for (let lag = 1; lag < difference.length; lag++) {
    let d = 0;

    for (let i = 0; i < support; i++) {
      d += (input[i]! - input[i + lag]!) ** 2;
    }

    sum += d;
    difference[lag] = sum > 0 ? (d * lag) / sum : 1;

    if (
      lag > 2 &&
      difference[lag - 1]! <= 0.15 &&
      difference[lag - 1]! <= difference[lag - 2]! &&
      difference[lag - 1]! < difference[lag]!
    ) {
      const left = difference[lag - 2]!;
      const mid = difference[lag - 1]!;
      const right = difference[lag]!;
      const hz = rate / (lag - 1 + (left - right) / (2 * (left - 2 * mid + right)));

      return hz >= 55 * 0.995 && hz <= 1600 * 1.005 ? hz : null;
    }
  }

  return null;
};

const metrics = () => ({ windows: 0, voiced: 0, gross: 0, octave: 0, cents: [] as number[], costs: [] as number[] });

const score = (result: ReturnType<typeof metrics>, estimate: number | null, target: number): void => {
  result.windows++;

  if (estimate === null) {
    return;
  }

  result.voiced++;
  const error = Math.abs(1200 * Math.log2(estimate / target));
  result.cents.push(error);

  if (error > 50) {
    result.gross++;
  }

  if (Math.abs(error - 1200) <= 50) {
    result.octave++;
  }
};

const percentile = (values: number[], quantile: number): number => {
  const sorted = [...values].sort((a, b) => a - b);

  return Number((sorted[Math.floor((sorted.length - 1) * quantile)] ?? 0).toFixed(2));
};

describe('generated mono pitch qualification', () => {
  it('compares periodic estimators against the center-frame reference including rejected and octave-error windows', () => {
    const kinds: Kind[] = [
      'tone',
      'harmonic',
      'missing',
      'weak-fundamental',
      'clipped',
      'vibrato',
      'glissando',
      'step',
      'snr20',
      'snr10',
      'snr0',
      'silence',
      'dc',
      'noise',
      'impulse',
    ];
    const rows = [];

    for (const kind of kinds) {
      const actual = metrics();
      const baseline = metrics();

      for (const [seed, hz] of [82.4, 223.45, 616.3, 997.7].entries()) {
        const input = fixture(kind, hz, seed + 1);
        const estimator = new PitchEstimator(rate);
        const diff = new Float64Array(Math.ceil(rate / 55) + 2);
        let cursor = 0;

        for (let end = estimator.windowSize; end <= input.length; end += estimator.hopSize) {
          const target = pitchAt(kind, hz, (end - estimator.windowSize / 2) / rate);
          const interval = input.subarray(cursor, end);
          const start = performance.now();
          estimator.push(interval, frame => score(actual, frame.frequencyHz, target));
          actual.costs.push((performance.now() - start) * 1000);
          cursor = end;
          const frame = input.subarray(end - estimator.windowSize, end);
          const then = performance.now();
          const yin = directYin(frame, diff);
          baseline.costs.push((performance.now() - then) * 1000);
          score(baseline, yin, target);
        }
      }

      for (const [method, r] of [
        ['MPM', actual],
        ['YIN', baseline],
      ] as const) {
        rows.push({
          kind,
          method,
          windows: r.windows,
          voiced: r.voiced,
          gross: r.gross,
          octave: r.octave,
          medianCents: percentile(r.cents, 0.5),
          p95Cents: percentile(r.cents, 0.95),
          medianUs: percentile(r.costs, 0.5),
          p95Us: percentile(r.costs, 0.95),
        });
      }

      if (['tone', 'harmonic', 'missing', 'weak-fundamental', 'clipped', 'snr20', 'vibrato', 'glissando'].includes(kind)) {
        expect(actual.voiced).toBe(actual.windows);
        expect(actual.gross).toBe(0);
        expect(percentile(actual.cents, 0.95)).toBeLessThan(12);
      }

      if (['silence', 'dc', 'noise', 'impulse', 'snr0'].includes(kind)) {
        expect(actual.voiced).toBe(0);
      }
    }

    console.table(rows);
  });
});
