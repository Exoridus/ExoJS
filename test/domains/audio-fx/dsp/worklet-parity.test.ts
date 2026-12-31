/**
 * Behavioural equivalence of the worklet's real-time tempogram path and the canonical one.
 *
 * The worklet imports `src/dsp/tempogram.ts`, so the scoring arithmetic is shared and needs
 * no guarding. What is NOT shared is the orchestration around it: the audio thread cannot
 * allocate, so the worklet linearises its flux ring into a scratch buffer and drives the
 * out-parameter primitives (`computeAcfInto`, `acfAtLag`, `tempoPrior`) itself instead of
 * calling the allocating `computeTempoCandidates` wrapper. That hand-rolled pipeline is
 * what this spec pins: several fixtures are driven through the REAL worklet, and the
 * candidates it derives from its internal flux window must be numerically identical to
 * running `computeTempoCandidates(...)` over the same window.
 *
 * A ring-buffer indexing slip, a wrong lag bound, or a scratch buffer consumed out of order
 * shows up here and nowhere else.
 */

import { computeTempoCandidates } from '../../../../src/audio/dsp/processors/tempogram';
import { clicktrack, doubleTime, halfTime, swing } from '../fixtures/beat-fixtures';
import { buildBeatProcessor, SAMPLE_RATE } from '../harness/beat-sandbox';

// Internal shape of the eval'd processor we reach into for parity checking.
interface ParityProc {
  port: { postMessage: (m: unknown) => void };
  process(inputs: Float32Array[][], outputs: Float32Array[][], parameters: Record<string, Float32Array>): boolean;
  _computeACFAndCandidates(): void;
  _fluxWindow: Float32Array;
  _fluxWritePos: number;
  _fluxCount: number;
  _minLag: number;
  _maxLag: number;
  _minBpm: number;
  _maxBpm: number;
  _hopSize: number;
  _sampleRate: number;
  _candidates: Array<{ bpm: number; score: number; lag: number }>;
  _candidateCount: number;
}

/** Reconstruct the worklet's flux ring buffer as a linear oldest-first array. */
const linearizeFlux = (proc: ParityProc): Float32Array => {
  const buf = proc._fluxWindow;
  const wp = proc._fluxWritePos;
  const n = proc._fluxCount;
  const len = buf.length;
  const lin = new Float32Array(n);

  for (let t = 0; t < n; t++) {
    lin[t] = buf[(((wp - 1 - (n - 1 - t)) % len) + len) % len]!;
  }

  return lin;
};

const driveAndCompare = (samples: Float32Array): void => {
  const Ctor = buildBeatProcessor();
  const g = globalThis as Record<string, unknown>;
  const prevSR = g['sampleRate'];
  const prevCF = g['currentFrame'];
  g['sampleRate'] = SAMPLE_RATE;
  g['currentFrame'] = 0;

  const proc = new Ctor({ processorOptions: {} }) as unknown as ParityProc;
  proc.port.postMessage = () => {};

  const blockSize = 128;

  for (let off = 0; off < samples.length; off += blockSize) {
    const end = Math.min(off + blockSize, samples.length);
    proc.process([[samples.subarray(off, end)]], [], {});
  }

  g['sampleRate'] = prevSR;
  g['currentFrame'] = prevCF;

  // Recompute candidates from the CURRENT flux window so the worklet's `_candidates`
  // correspond to exactly the window we linearize below.
  proc._computeACFAndCandidates();
  const worklet = proc._candidates;

  const lin = linearizeFlux(proc);
  const expected = computeTempoCandidates(lin, proc._minLag, proc._maxLag, proc._hopSize, proc._sampleRate, {
    minBpm: proc._minBpm,
    maxBpm: proc._maxBpm,
  });

  expect(proc._candidateCount).toBe(expected.length);

  for (let i = 0; i < expected.length; i++) {
    expect(worklet[i]!.lag).toBe(expected[i]!.lag);
    expect(worklet[i]!.bpm).toBeCloseTo(expected[i]!.bpm, 6);
    expect(worklet[i]!.score).toBeCloseTo(expected[i]!.score, 6);
  }
};

describe('worklet real-time tempogram path ↔ canonical computeTempoCandidates', () => {
  it('clicktrack_120 candidates match computeTempoCandidates', () => {
    driveAndCompare(clicktrack(120).samples);
  });

  it('clicktrack_180 candidates match computeTempoCandidates', () => {
    driveAndCompare(clicktrack(180).samples);
  });

  it('halfTime_64 candidates match computeTempoCandidates', () => {
    driveAndCompare(halfTime(128).samples);
  });

  it('doubleTime_128 candidates match computeTempoCandidates', () => {
    driveAndCompare(doubleTime(64).samples);
  });

  it('swing_120 candidates match computeTempoCandidates', () => {
    driveAndCompare(swing(120).samples);
  });
});
