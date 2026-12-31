/**
 * Acoustic contract for the PitchShift worklet, rendered through a REAL
 * OfflineAudioContext + AudioWorklet in headless Chromium. This is the
 * integration counterpart to the fast jsdom eval test: it proves the worklet
 * loads via addModule and shifts pitch correctly in the genuine Web Audio
 * runtime (input 440 Hz, pitch=2 -> 880 Hz), which the jsdom mock cannot do.
 */

import pitchShiftWorkletSource from '../../../../src/audio/dsp/worklets/pitch-shift.worklet.ts?worklet';
import { dominantFreq, renderWorklet, rms, SAMPLE_RATE, tail } from './_audio-harness';

describe('PitchShift worklet — real Web Audio', () => {
  const INPUT = 440;

  const shiftedFreq = async (pitch: number): Promise<number> => {
    const out = await renderWorklet({
      source: pitchShiftWorkletSource,
      processorName: 'exojs-pitch-shift',
      processorOptions: { grainSize: 1024 },
      params: { pitch },
      inputFreq: INPUT,
      durationSeconds: 2,
    });

    return dominantFreq(tail(out, 1));
  };

  it('pitch=1.0 keeps the input frequency', async () => {
    const f = await shiftedFreq(1);
    expect(f).toBeGreaterThan(INPUT * 0.97);
    expect(f).toBeLessThan(INPUT * 1.03);
  });

  it('pitch=1.5 shifts the frequency by 1.5x', async () => {
    const f = await shiftedFreq(1.5);
    expect(f).toBeGreaterThan(660 * 0.97);
    expect(f).toBeLessThan(660 * 1.03);
  });

  it('pitch=0.5 shifts down one octave', async () => {
    const f = await shiftedFreq(0.5);
    expect(f).toBeGreaterThan(220 * 0.97);
    expect(f).toBeLessThan(220 * 1.03);
  });

  it('pitch=2.0 shifts up one octave', async () => {
    const f = await shiftedFreq(2);
    expect(f).toBeGreaterThan(880 * 0.97);
    expect(f).toBeLessThan(880 * 1.03);
  });

  it('wet=0.5 with dry-latency compensation keeps the tone level (no comb cancellation)', async () => {
    const freq = 440;
    const grain = 1024;
    const seconds = 1.5;
    const n = Math.floor(seconds * SAMPLE_RATE);

    // Known input sine so we control phase exactly.
    const input = new Float32Array(n);

    for (let i = 0; i < n; i++) {
      input[i] = 0.5 * Math.sin((2 * Math.PI * freq * i) / SAMPLE_RATE);
    }

    // Pure wet from the worklet at pitch=1.0 (output is the input delayed by the
    // SOLA latency). After cleanup the worklet has no `wet` param; passing extra
    // params is harmless.
    const wet = await renderWorklet({
      source: pitchShiftWorkletSource,
      processorName: 'exojs-pitch-shift',
      processorOptions: { grainSize: grain },
      params: { pitch: 1 },
      inputBuffer: input,
      durationSeconds: seconds,
    });

    const L = grain + (grain >> 2); // the effect's dry-latency in samples

    const combine = (delaySamples: number): Float32Array => {
      const out = new Float32Array(n);

      for (let i = 0; i < n; i++) {
        const dry = i - delaySamples >= 0 ? input[i - delaySamples] : 0;
        out[i] = 0.5 * dry + 0.5 * wet[i];
      }

      return out;
    };

    // Sweep a window around L to find the empirical best delay (tunes the constant).
    const candidates: Array<{ delay: number; level: number }> = [];

    for (let d = Math.max(0, L - 256); d <= L + 256; d += 32) {
      candidates.push({ delay: d, level: rms(tail(combine(d), 0.5)) });
    }

    const best = candidates.reduce((a, b) => (b.level > a.level ? b : a));
    // The empirical best delay must land within ±64 samples of the tuned constant.
    expect(best.delay).toBeGreaterThanOrEqual(L - 64);
    expect(best.delay).toBeLessThanOrEqual(L + 64);

    const fromS = 0.5; // skip warmup
    const levelComp = rms(tail(combine(L), fromS));
    const levelNoComp = rms(tail(combine(0), fromS));

    // The compensated mix must be clearly louder at 440 Hz than the naive mix,
    // and close to the dry tone's own level (0.5 amplitude → rms ≈ 0.5/√2 ≈ 0.354,
    // halved by the 0.5 mix weight on each path when aligned ≈ 0.354).
    expect(levelComp).toBeGreaterThan(levelNoComp * 1.15);
    expect(levelComp).toBeGreaterThan(0.2);
  });
});
