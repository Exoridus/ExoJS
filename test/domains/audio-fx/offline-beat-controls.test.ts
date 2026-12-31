import { writeFileSync } from 'node:fs';

import { OfflineBeatAnalyser } from '../../../src/audio/music/OfflineBeatAnalyser';
import { matchMirEvents } from './harness/beat-metrics';

const observations: unknown[] = [];

const impulses = (sampleRate: number, cycle: number, count: number) => {
  const times = Array.from({ length: count }, (_, index) => 0.2 + index * 0.5);
  const pcm = new Float32Array(Math.ceil((times.at(-1)! + 0.4) * sampleRate));

  for (let index = 0; index < count; index++) {
    const start = Math.round(times[index]! * sampleRate);
    const amplitude = cycle > 0 && index % cycle === 0 ? 0.8 : 0.12;

    for (let offset = 0; offset < sampleRate * 0.02; offset++) {
      const time = offset / sampleRate;
      pcm[start + offset] = amplitude * Math.cos(2 * Math.PI * 1200 * time) * Math.exp(-time / 0.005);
    }
  }

  return { pcm, times };
};

describe('offline independent musical controls', () => {
  for (const sampleRate of [44_100, 48_000, 96_000]) {
    it(`preserves seconds and phase at ${sampleRate} Hz`, async () => {
      const fixture = impulses(sampleRate, 4, 24);
      const analyser = new OfflineBeatAnalyser();
      const map = await analyser.analyze({ channels: [fixture.pcm], sampleRate, sourceId: `rate-${sampleRate}` });
      const matched = matchMirEvents(
        map.beats.map(beat => ({ audioTime: beat.time })),
        fixture.times,
        0.07,
        0,
      );
      expect(matched.length).toBe(fixture.times.length);
      expect(map.beats.length).toBe(fixture.times.length);
      observations.push({ sampleRate, map: map.toJSON(), metrics: analyser.lastMetrics });
    });
  }

  for (const cycle of [3, 4, 5, 6, 7]) {
    it(`separates a ${cycle}-pulse accent cycle from its notated denominator`, async () => {
      const fixture = impulses(48_000, cycle, 64);
      const map = await new OfflineBeatAnalyser().analyze({ channels: [fixture.pcm], sampleRate: 48_000, sourceId: `cycle-${cycle}` });
      const selected = map.meterSegments.filter(segment => segment.cyclePulses !== null);
      const reference = fixture.times.filter((_time, index) => index % cycle === 0);
      const matched = matchMirEvents(
        map.downbeats.map(beat => ({ audioTime: beat.time })),
        reference,
        0.07,
        0,
      );
      expect(selected.length).toBeGreaterThan(0);
      expect(selected.every(segment => segment.cyclePulses === cycle && segment.denominator === null)).toBe(true);
      expect(matched.length).toBe(map.downbeats.length);
      observations.push({ cycle, referenceDownbeats: reference, matched: matched.length, map: map.toJSON() });
    });
  }

  it('keeps equal accents metrically uncertain', async () => {
    const fixture = impulses(48_000, 0, 40);
    const map = await new OfflineBeatAnalyser().analyze({ channels: [fixture.pcm], sampleRate: 48_000, sourceId: 'equal-accents' });
    expect(map.meterSegments.every(segment => segment.cyclePulses === null && segment.phasePulses === null)).toBe(true);
    expect(map.downbeats).toHaveLength(0);
  });

  it('can cancel while a high-resolution tempo window is being correlated', async () => {
    const fixture = impulses(48_000, 4, 24);
    const analyser = new OfflineBeatAnalyser({ fftSize: 256, hopSize: 64, minBpm: 20, tempoWindow: 30 });
    const cancellation = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let reachedTracking = false;

    try {
      await expect(
        analyser.analyze(
          { channels: [fixture.pcm], sampleRate: 48_000, sourceId: 'sliced-tempo' },
          {
            signal: cancellation.signal,
            onProgress: ({ stage }) => {
              if (stage === 'tempo' && timer === undefined) {
                timer = setTimeout(() => cancellation.abort(), 5);
              }

              reachedTracking ||= stage === 'beats';
            },
          },
        ),
      ).rejects.toMatchObject({ name: 'AbortError' });
      expect(reachedTracking).toBe(false);
      expect(analyser.lastMetrics).toBeNull();
    } finally {
      clearTimeout(timer);
    }
  });

  it('records frequency-maximum behavior on an actual sustained vibrato signal', async () => {
    const sampleRate = 48_000;
    const pcm = new Float32Array(sampleRate * 8);
    let phase = 0;

    for (let frame = 0; frame < pcm.length; frame++) {
      const time = frame / sampleRate;
      phase += (2 * Math.PI * (220 + 18 * Math.sin(2 * Math.PI * 5.8 * time))) / sampleRate;
      let sample = 0;

      for (let harmonic = 1; harmonic <= 6; harmonic++) {
        sample += Math.sin(phase * harmonic) / harmonic;
      }

      pcm[frame] = sample * Math.min(1, time / 0.1) * 0.2;
    }

    const maps = [];

    for (const radius of [0, 1]) {
      const map = await new OfflineBeatAnalyser({ frequencyMaxRadius: radius }).analyze({
        channels: [pcm],
        sampleRate,
        sourceId: 'harmonic-vibrato',
      });
      maps.push(map);
      observations.push({ vibratoHz: 5.8, frequencyMaxRadius: radius, map: map.toJSON() });
    }

    expect(maps.every(map => map.duration === 8)).toBe(true);
    expect(maps[0]!.beats.length).toBeGreaterThan(0);
    expect(maps[1]!.beats).toHaveLength(0);
  });
});

afterAll(() => {
  if (process.env.MIR_OFFLINE_CONTROLS_PATH) {
    writeFileSync(
      process.env.MIR_OFFLINE_CONTROLS_PATH,
      `${JSON.stringify({ algorithm: OfflineBeatAnalyser.algorithm, version: OfflineBeatAnalyser.version, observations }, null, 2)}\n`,
    );
  }
});
