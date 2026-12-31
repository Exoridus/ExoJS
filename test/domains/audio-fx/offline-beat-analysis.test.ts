import { writeFileSync } from 'node:fs';

import { BeatMap } from '../../../src/audio/music/BeatMap';
import { spectralFlux } from '../../../src/audio/dsp/processors/spectralFlux';
import { OfflineBeatAnalyser } from '../../../src/audio/music/OfflineBeatAnalyser';
import { adversarialFixtures, clicktrack, djMix, softOnset, swing, tempoRamp } from './fixtures/beat-fixtures';
import { matchMirEvents } from './harness/beat-metrics';
import { loadRecordedMusic } from './harness/recorded-music';

const evaluate = (map: BeatMap, reference: readonly number[]) => {
  const beats = map.beats.map(beat => ({ audioTime: beat.time }));
  const matches = matchMirEvents(beats, [...reference], 0.07, 0);
  const errors = matches.map(match => Math.abs(match.beat.audioTime - match.time) * 1000).sort((a, b) => a - b);

  return {
    toleranceMs: 70,
    referenceCount: reference.length,
    estimatedCount: beats.length,
    matchedCount: matches.length,
    falsePositives: beats.length - matches.length,
    precision: beats.length ? matches.length / beats.length : null,
    recall: reference.length ? matches.length / reference.length : null,
    f1: beats.length + reference.length ? (2 * matches.length) / (beats.length + reference.length) : null,
    meanAbsoluteErrorMs: errors.length ? errors.reduce((sum, error) => sum + error, 0) / errors.length : null,
    p95AbsoluteErrorMs: errors.length ? errors[Math.min(errors.length - 1, Math.floor(errors.length * 0.95))] : null,
  };
};

const measurements: unknown[] = [];

describe('offline musical analysis', () => {
  it('suppresses spectral movement with a frequency maximum without suppressing a new attack', () => {
    const previous = [new Float32Array([0, 4, 0, 0])];
    expect(spectralFlux(new Float32Array([0, 0, 4, 0]), previous)).toBe(4);
    expect(spectralFlux(new Float32Array([0, 0, 4, 0]), previous, 1)).toBe(0);
    expect(spectralFlux(new Float32Array([0, 0, 8, 0]), previous, 1)).toBe(4);
  });

  for (const fixture of [
    clicktrack(120, 12),
    djMix(180, 12),
    tempoRamp(120, 150, 12),
    softOnset(90, 12),
    swing(120, 0.67, 12),
    ...adversarialFixtures(),
  ]) {
    it(`analyzes ${fixture.label} without a context, live state or fake delivery latency`, async () => {
      const analyser = new OfflineBeatAnalyser();
      const map = await analyser.analyze({ channels: [fixture.samples], sampleRate: 48_000, sourceId: fixture.label });
      const quality = evaluate(map, fixture.beatTimesSec);
      measurements.push({ kind: 'synthetic', label: fixture.label, quality, metrics: analyser.lastMetrics, map: map.toJSON() });
      expect(map.beats.every(beat => Number.isFinite(beat.time))).toBe(true);
      expect(map.beats.every((beat, index) => index === 0 || beat.time > map.beats[index - 1]!.time)).toBe(true);
      expect(BeatMap.fromJSON(JSON.parse(JSON.stringify(map))).toJSON()).toEqual(map.toJSON());
      expect(analyser.cacheKey(map.source)).toBe(map.analysisKey);

      if (fixture.label === 'silence' || fixture.label === 'sustained-tone') {
        expect(map.beats).toHaveLength(0);
      }

      if (fixture.label === 'clicktrack_120bpm') {
        expect(quality.f1).toBeGreaterThan(0.9);
      }
    });
  }

  it('supports cancellation at a progress boundary and can be reused after cancellation', async () => {
    const analyser = new OfflineBeatAnalyser();
    const abort = new AbortController();
    const fixture = clicktrack(120, 2);
    let turns = 0;
    const timer = setInterval(() => turns++, 0);

    try {
      await expect(
        analyser.analyze(
          { channels: [fixture.samples], sampleRate: 48_000, sourceId: 'cancel' },
          {
            signal: abort.signal,
            onProgress: ({ completed }) => {
              if (completed > 0) {
                abort.abort();
              }
            },
          },
        ),
      ).rejects.toMatchObject({ name: 'AbortError' });
      expect(analyser.lastMetrics).toBeNull();
      const map = await analyser.analyze({ channels: [fixture.samples], sampleRate: 48_000, sourceId: 'retry' });
      expect(map.source.id).toBe('retry');
      expect(turns).toBeGreaterThan(1);
    } finally {
      clearInterval(timer);
    }
  });

  it('rejects non-finite PCM and oversized input before expensive processing', async () => {
    const analyser = new OfflineBeatAnalyser({ maxDuration: 1 });
    await expect(analyser.analyze({ channels: [new Float32Array(48_001)], sampleRate: 48_000, sourceId: 'too-long' })).rejects.toThrow(
      'duration limit',
    );
    await expect(analyser.analyze({ channels: [new Float32Array([NaN])], sampleRate: 48_000, sourceId: 'invalid' })).rejects.toThrow(
      'non-finite',
    );
  });

  it('preserves rhythmic evidence in phase-inverted stereo channels', async () => {
    const fixture = clicktrack(120, 6);
    const inverse = fixture.samples.map(value => -value);
    const analyser = new OfflineBeatAnalyser();
    const map = await analyser.analyze({ channels: [fixture.samples, inverse], sampleRate: 48_000, sourceId: 'stereo-phase' });
    expect(evaluate(map, fixture.beatTimesSec).f1).toBeGreaterThan(0.9);
    expect(map.source.channels).toBe(2);
  });

  for (const stage of ['features', 'tempo', 'beats', 'meter'] as const) {
    it(`cancels the ${stage} stage without retaining an active operation`, async () => {
      const analyser = new OfflineBeatAnalyser();
      const fixture = clicktrack(120, 2);
      const request = { channels: [fixture.samples], sampleRate: 48_000, sourceId: stage };
      const abort = new AbortController();
      const active = analyser.analyze(request, {
        signal: abort.signal,
        onProgress: progress => {
          if (progress.stage === stage) {
            abort.abort();
          }
        },
      });
      await expect(analyser.analyze(request)).rejects.toMatchObject({ name: 'InvalidStateError' });
      await expect(active).rejects.toMatchObject({ name: 'AbortError' });
      expect(analyser.lastMetrics).toBeNull();
      expect((await analyser.analyze({ ...request, channels: [new Float32Array(0)] })).beats).toHaveLength(0);
    });
  }

  it('keeps content, sample layout and algorithm configuration in the cache identity', () => {
    const source = { id: 'sha256:pcm', sampleRate: 48_000, frames: 48_000, channels: 1 };
    const plain = new OfflineBeatAnalyser();
    expect(plain.cacheKey(source)).toBe(new OfflineBeatAnalyser().cacheKey(source));
    expect(plain.cacheKey(source)).not.toBe(plain.cacheKey({ ...source, id: 'sha256:replacement' }));
    expect(plain.cacheKey(source)).not.toBe(new OfflineBeatAnalyser({ frequencyMaxRadius: 0 }).cacheKey(source));
  });
});

describe('offline recorded-music evaluation', () => {
  for (const fixture of loadRecordedMusic()) {
    it(`retains independent annotation status for ${fixture.label}`, async () => {
      const analyser = new OfflineBeatAnalyser();
      const map = await analyser.analyze({ channels: [fixture.samples], sampleRate: 48_000, sourceId: fixture.label });
      const quality = fixture.annotation.status === 'reviewed' ? evaluate(map, fixture.annotation.beatTimesSec) : null;
      measurements.push({
        kind: 'recorded',
        label: fixture.label,
        annotationStatus: fixture.annotation.status,
        quality,
        metrics: analyser.lastMetrics,
        map: map.toJSON(),
      });
      expect(map.source.id).toBe(fixture.label);
      expect(analyser.lastMetrics!.totalMilliseconds).toBeGreaterThan(0);
    });
  }
});

afterAll(() => {
  if (process.env.MIR_OFFLINE_REPORT_PATH) {
    writeFileSync(
      process.env.MIR_OFFLINE_REPORT_PATH,
      `${JSON.stringify({ algorithm: OfflineBeatAnalyser.algorithm, version: OfflineBeatAnalyser.version, causal: false, measurements }, null, 2)}\n`,
    );
  }
});
