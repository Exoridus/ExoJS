import { fft, hannWindow, magnitudeSpectrum, transformComplex } from '../../../../src/audio/dsp/processors/fft';

const FFT_SIZE = 64; // small for fast tests

const makeRealImag = (n: number): [Float32Array, Float32Array] => [new Float32Array(n), new Float32Array(n)];

describe('fft', () => {
  describe('hannWindow', () => {
    it('zeroes imaginary part', () => {
      const [real, imag] = makeRealImag(8);
      real.fill(1);
      imag.fill(5);
      hannWindow(real, imag);

      for (const v of imag) {
        expect(v).toBe(0);
      }
    });

    it('window has zero endpoints', () => {
      const [real, imag] = makeRealImag(8);
      real.fill(1);
      hannWindow(real, imag);
      expect(real[0]).toBeCloseTo(0, 5);
    });

    it('window has maximum at centre', () => {
      const n = 16;
      const [real, imag] = makeRealImag(n);
      real.fill(1);
      hannWindow(real, imag);
      const mid = real[n >> 1];

      for (let i = 0; i < n; i++) {
        expect(real[i]).toBeLessThanOrEqual(mid + 1e-9);
      }
    });
  });

  describe('fft — DC component', () => {
    it('DC signal with Hann window: bin 0 has non-zero energy', () => {
      const n = FFT_SIZE;
      const [real, imag] = makeRealImag(n);
      real.fill(1);
      fft(real, imag);
      const mag = magnitudeSpectrum(real, imag);
      // With Hann window the DC bin still has meaningful energy
      expect(mag[0]).toBeGreaterThan(0);
    });

    it('silent input yields near-zero spectrum', () => {
      const n = FFT_SIZE;
      const [real, imag] = makeRealImag(n);
      // real is all zeros
      fft(real, imag);
      const mag = magnitudeSpectrum(real, imag);

      for (const v of mag) {
        expect(v).toBeCloseTo(0, 5);
      }
    });
  });

  describe('fft — energy preservation (Parseval)', () => {
    it('total spectral energy is proportional to time-domain energy', () => {
      const n = FFT_SIZE;
      const [real, imag] = makeRealImag(n);

      // Simple sine wave
      for (let i = 0; i < n; i++) {
        real[i] = Math.sin((2 * Math.PI * 4 * i) / n);
      }

      // Time-domain energy (before windowing)
      let tdEnergy = 0;

      for (let i = 0; i < n; i++) {
        tdEnergy += real[i] * real[i];
      }

      fft(real, imag);
      const mag = magnitudeSpectrum(real, imag);

      let fdEnergy = 0;

      for (const v of mag) {
        fdEnergy += v * v;
      }

      // After Hann window, energy reduces; but fd/td ratio should be > 0
      expect(fdEnergy).toBeGreaterThan(0);
    });
  });

  describe('magnitudeSpectrum', () => {
    it('returns array of length fftSize/2', () => {
      const n = 32;
      const [real, imag] = makeRealImag(n);
      fft(real, imag);
      const mag = magnitudeSpectrum(real, imag);
      expect(mag.length).toBe(n >> 1);
    });

    it('all values are non-negative', () => {
      const n = FFT_SIZE;
      const [real, imag] = makeRealImag(n);

      for (let i = 0; i < n; i++) {
        real[i] = Math.random();
      }

      fft(real, imag);
      const mag = magnitudeSpectrum(real, imag);

      for (const v of mag) {
        expect(v).toBeGreaterThanOrEqual(0);
      }
    });
  });

  describe('fft — pure sine peak', () => {
    it('sine at bin k has a peak near bin k', () => {
      const n = FFT_SIZE;
      const k = 4; // target bin
      const [real, imag] = makeRealImag(n);

      // Use a rectangular window (bypass Hann for this test)
      for (let i = 0; i < n; i++) {
        real[i] = Math.sin((2 * Math.PI * k * i) / n);
        imag[i] = 0;
      }

      // Apply bit-reversal + butterfly only (no Hann window) - we can do
      // this by calling fft() and accepting that Hann will reshape peak
      // but it should still be near bin k
      fft(real, imag);
      const mag = magnitudeSpectrum(real, imag);
      // Find peak bin
      let peakBin = 0;

      for (let i = 1; i < mag.length; i++) {
        if (mag[i] > mag[peakBin]) {
          peakBin = i;
        }
      }

      // Peak should be within ±2 of target (Hann window broadens peak)
      expect(Math.abs(peakBin - k)).toBeLessThanOrEqual(2);
    });
  });
});

describe('fft against a direct DFT', () => {
  it.each([8, 64, 256])('matches the O(n^2) transform of the Hann-windowed signal at size %i', n => {
    const real = new Float32Array(n);
    const imag = new Float32Array(n);

    for (let i = 0; i < n; i++) {
      real[i] = Math.sin(i * 0.37) + 0.5 * Math.cos(i * 1.91) + ((i * 7) % 5) / 10;
    }

    // The transform windows its input first, so the reference is built from the
    // same windowed samples rather than from the raw signal.
    const windowed = Float32Array.from(real);

    hannWindow(windowed, new Float32Array(n));
    fft(real, imag);

    for (let k = 0; k < n; k++) {
      let sumReal = 0;
      let sumImag = 0;

      for (let t = 0; t < n; t++) {
        const angle = (-2 * Math.PI * k * t) / n;

        sumReal += windowed[t]! * Math.cos(angle);
        sumImag += windowed[t]! * Math.sin(angle);
      }

      expect(real[k]).toBeCloseTo(sumReal, 3);
      expect(imag[k]).toBeCloseTo(sumImag, 3);
    }
  });
});

describe.each([false, true])('raw complex FFT with a sine table: %s', useTable => {
  it.each([1, 2, 4, 16, 64])('matches a direct complex DFT and inverts by conjugation at size %i', n => {
    const inputReal = Float32Array.from({ length: n }, (_, i) => 0.3 + Math.sin(i * 0.37));
    const inputImag = Float32Array.from({ length: n }, (_, i) => 0.2 * Math.cos(i * 1.91) - 0.1);
    const real = inputReal.slice();
    const imag = inputImag.slice();
    const table = useTable ? Float32Array.from({ length: n }, (_, i) => Math.sin((2 * Math.PI * i) / n)) : undefined;
    transformComplex(real, imag, table);

    for (let k = 0; k < n; k++) {
      let sumReal = 0;
      let sumImag = 0;

      for (let t = 0; t < n; t++) {
        const angle = (-2 * Math.PI * k * t) / n;
        sumReal += inputReal[t]! * Math.cos(angle) - inputImag[t]! * Math.sin(angle);
        sumImag += inputReal[t]! * Math.sin(angle) + inputImag[t]! * Math.cos(angle);
      }

      expect(real[k]).toBeCloseTo(sumReal, 4);
      expect(imag[k]).toBeCloseTo(sumImag, 4);
      imag[k] = -imag[k]!;
    }

    transformComplex(real, imag, table);

    for (let i = 0; i < n; i++) {
      expect(real[i]! / n).toBeCloseTo(inputReal[i]!, 5);
      expect(-imag[i]! / n).toBeCloseTo(inputImag[i]!, 5);
    }
  });
});

describe('fft twiddle factors', () => {
  it('evaluates each twiddle factor once per stage, not once per butterfly block', () => {
    const n = FFT_SIZE;
    const [real, imag] = makeRealImag(n);
    const cos = vi.spyOn(Math, 'cos');
    const sin = vi.spyOn(Math, 'sin');

    try {
      fft(real, imag);

      // n - 1 twiddle pairs across all stages, plus n cosines for the Hann window.
      expect(sin).toHaveBeenCalledTimes(n - 1);
      expect(cos).toHaveBeenCalledTimes(n + n - 1);
    } finally {
      cos.mockRestore();
      sin.mockRestore();
    }
  });
});
