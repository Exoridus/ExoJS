import { PitchEstimator } from '../../../../src/audio/dsp/processors/PitchEstimator';

type Shape = 'sine' | 'triangle' | 'saw' | 'square' | 'missing' | 'weak' | 'stack';

const wave = (shape: Shape, phase: number, partials: number, seed: number): number => {
  switch (shape) {
    case 'sine':
      return Math.sin(phase);
    case 'weak':
      return 0.03 * Math.sin(phase) + 0.85 * Math.sin(2 * phase);
    case 'missing':
      return 0.4 * Math.sin(2 * phase) + 0.32 * Math.sin(3 * phase);
  }

  let sum = 0;

  for (let h = 1; h <= partials; h++) {
    if (shape === 'saw') {
      sum += Math.sin(phase * h) / h;
    } else if (shape === 'stack') {
      sum += Math.cos(phase * h + Math.sin(seed * 0.1 + h) ** 2) / Math.sqrt(h);
    } else if (h % 2 === 1) {
      sum += Math.cos(phase * h) / (shape === 'square' ? h : h * h);
    }
  }

  return sum;
};

describe('pitch range and spectral stress', () => {
  it('sweeps 61 pitches and six sample rates with bounded, Nyquist-limited harmonic spectra', () => {
    const rows = [];

    for (const shape of ['sine', 'triangle', 'saw', 'square', 'missing', 'weak', 'stack'] as const) {
      let total = 0;
      let voiced = 0;
      let gross = 0;
      let octave = 0;
      const errors: number[] = [];

      for (const rate of [8000, 16000, 22050, 44100, 48000, 96000]) {
        const d = new PitchEstimator(rate);

        for (let k = 0; k <= 60; k++) {
          const hz = 55 * (1600 / 55) ** (k / 60);
          const partials = Math.max(1, Math.floor(Math.min(19, rate / (2 * hz) - 0.1)));

          if (shape === 'missing' && 3 * hz >= rate / 2) {
            continue;
          }

          const data = Float32Array.from({ length: d.windowSize }, (_, i) =>
            wave(shape, (2 * Math.PI * hz * i) / rate + 0.07 * k, partials, k),
          );
          d.reset();
          d.push(data, frame => {
            total++;

            if (frame.frequencyHz !== null) {
              voiced++;
              const error = Math.abs(1200 * Math.log2(frame.frequencyHz / hz));
              errors.push(error);

              if (error > 50) {
                gross++;
              }

              if (Math.abs(error - 1200) <= 50) {
                octave++;
              }
            }
          });
        }
      }

      errors.sort((a, b) => a - b);
      rows.push({ shape, total, voiced, gross, octave, p95Cents: errors[Math.floor(0.95 * (errors.length - 1))]!.toFixed(2) });

      if (shape === 'sine' || shape === 'triangle' || shape === 'square') {
        expect(voiced).toBe(total);
        expect(gross).toBe(0);
      } else if (shape === 'weak') {
        expect(gross + total - voiced).toBeLessThan(40);
      }
    }

    console.table(rows);
  }, 30_000);
});
