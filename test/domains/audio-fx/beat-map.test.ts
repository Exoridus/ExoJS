import { BeatMap, type BeatMapData } from '../../../src/audio/music/BeatMap';

const authored = (): BeatMapData => ({
  format: 'exojs.beat-map',
  version: 1,
  origin: 'authored',
  source: { id: 'sha256:example', sampleRate: 48_000, frames: 480_000, channels: 1 },
  onsets: [{ time: 0.1, score: 1 }],
  beats: [0.1, 0.6, 1.1, 1.6].map((time, index) => ({ time, score: 1, origin: 'authored', downbeat: index === 0 })),
  tempoSegments: [{ time: 0, bpm: 120, score: 1, alternatives: [] }],
  meterSegments: [{ time: 0.1, cyclePulses: 4, phasePulses: 0, denominator: 4, score: 1 }],
});

describe('versioned beat-map resources', () => {
  it('snapshots data and round-trips origin, hypotheses, timestamps and source identity', () => {
    const data = authored();
    const map = new BeatMap(data);
    expect(BeatMap.fromJSON(JSON.parse(JSON.stringify(map))).toJSON()).toEqual(data);
    expect(map.duration).toBe(10);
    expect(map.downbeats).toEqual([map.beats[0]]);
    expect(Object.isFrozen(map.beats)).toBe(true);
    expect(Object.isFrozen(map.beats[0])).toBe(true);
    expect(map.analysisKey).toBeNull();
    expect(map.beatAt(0)).toBeNull();
    expect(map.beatAt(0.7)).toBe(map.beats[1]);
    expect(map.nextBeatAt(0.6)).toBe(map.beats[2]);
    expect(map.nextDownbeatAt(0)).toBe(map.beats[0]);
    expect(map.phaseAt(0.35)).toBeCloseTo(0.5);
    expect(map.phaseAt(1.7)).toBeNull();
  });

  it.each([
    { version: 2 },
    { origin: 'exact' },
    { beats: [{ time: 0, score: 2, origin: 'detected' }] },
    { beats: [{ time: 10, score: 1, origin: 'detected' }] },
    {
      beats: [
        { time: 0, score: 1, origin: 'detected' },
        { time: 0, score: 1, origin: 'detected' },
      ],
    },
    { meterSegments: [{ time: 0, score: 1, cyclePulses: null, phasePulses: 0, denominator: null }] },
    { meterSegments: [{ time: 0, score: 1, cyclePulses: 4, phasePulses: 0, denominator: 3 }] },
    { analysis: { algorithm: 'custom', version: '1', configuration: { callback: () => 1 } } },
  ])('rejects invalid serialized metadata: %j', patch => {
    expect(() => BeatMap.fromJSON({ ...authored(), ...patch })).toThrow();
  });

  it('canonicalizes configuration keys and retains ambiguity rather than inventing a meter', () => {
    const analysis = { algorithm: 'custom', version: '1', configuration: { z: [3, 4], a: 2 } };
    const first = new BeatMap({
      ...authored(),
      analysis,
      meterSegments: [{ time: 0, score: 0.2, cyclePulses: null, phasePulses: null, denominator: null }],
    });
    const second = new BeatMap({ ...first.toJSON(), analysis: { ...analysis, configuration: { a: 2, z: [3, 4] } } });
    expect(second.analysisKey).toBe(first.analysisKey);
    expect(first.meterSegments[0]!.cyclePulses).toBeNull();
  });
});
