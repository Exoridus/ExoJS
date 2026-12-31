import { Time } from '@codexo/exojs';

import { AudioCalibration } from '../../../src/audio/dsp/AudioCalibration';
import { MelodyReference } from '../../../src/audio/music/MelodyReference';
import { TempoMap } from '../../../src/audio/music/TempoMap';

const s = Time.seconds;

describe('authored melody', () => {
  it('snapshots half-open notes and distinguishes explicit rests from gaps', () => {
    const source = [{ start: s(0), end: s(1), midi: 60, phraseId: 'verse' }];
    const reference = new MelodyReference([...source, { start: s(1), end: s(2), midi: null }, { start: s(3), end: s(4), midi: 72 }]);
    source[0]!.midi = 40;
    expect(reference.noteAt(s(0))).toEqual({ start: 0, end: 1, midi: 60, phraseId: 'verse' });
    expect(reference.noteAt(s(1))?.midi).toBeNull();
    expect(reference.noteAt(s(2))).toBeNull();
    expect(reference.noteAt(s(-1))).toBeNull();
    expect(reference.noteAt(s(4))).toBeNull();
    expect(Object.isFrozen(reference.notes)).toBe(true);
    expect(Object.isFrozen(reference.notes[0])).toBe(true);
    expect(() => reference.noteAt(s(NaN))).toThrow(RangeError);
  });

  it('rejects reversed, empty, overlapping, unordered and malformed notes', () => {
    const note = { start: s(0), end: s(1), midi: 60 };

    for (const bad of [{ start: s(-1) }, { end: s(0) }, { end: s(Infinity) }, { midi: NaN }, { midi: 128 }]) {
      expect(() => new MelodyReference([{ ...note, ...bad }])).toThrow(RangeError);
    }

    expect(() => new MelodyReference([note, { ...note, start: s(0.9), end: s(2) }])).toThrow(RangeError);
    expect(() => new MelodyReference([{ ...note, start: s(2), end: s(3) }, note])).toThrow(RangeError);
  });
});

describe('authored tempo map', () => {
  it('converts on either side of changes, extrapolates count-in and quantizes beat subdivisions', () => {
    const changes = [
      { beat: 0, bpm: 120 },
      { beat: 3, bpm: 60 },
      { beat: 5, bpm: 180 },
    ];
    const map = new TempoMap(changes);
    changes[0]!.bpm = 20;

    for (const [beat, time] of [
      [-2, -1],
      [1, 0.5],
      [3, 1.5],
      [4, 2.5],
      [5, 3.5],
      [8, 4.5],
    ] as const) {
      expect(map.beatToTime(beat)).toBeCloseTo(time);
      expect(map.timeToBeat(s(time))).toBeCloseTo(beat);
    }

    expect(map.quantizeBeat(1.25, 0.5)).toBe(1.5);
    expect(map.quantizeBeat(-1.5)).toBe(-1);
    expect(map.quantizeBeat(0.49)).toBe(0);
  });

  it('rounds decimal grid midpoints forward while preserving neighboring beats and large exact grid values', () => {
    const map = new TempoMap([{ beat: 0, bpm: 120 }]);

    for (const [beat, expected] of [
      [0.15, 0.2],
      [0.35, 0.4],
      [-0.15, -0.1],
      [0.15 - 1e-10, 0.1],
      [-0.15 - 1e-10, -0.2],
    ] as const) {
      expect(map.quantizeBeat(beat, 0.1)).toBeCloseTo(expected, 14);
    }

    expect(map.quantizeBeat(2 ** 52, 1)).toBe(2 ** 52);
  });

  it('rejects a missing origin, invalid tempo, repeated changes and nonfinite queries', () => {
    for (const changes of [
      [],
      [{ beat: 2, bpm: 90 }],
      [{ beat: 0, bpm: 0 }],
      [
        { beat: 0, bpm: 1 },
        { beat: 0, bpm: 2 },
      ],
      [{ beat: 0, bpm: NaN }],
      [{ beat: 0, bpm: Number.MIN_VALUE }],
    ]) {
      expect(() => new TempoMap(changes)).toThrow(RangeError);
    }

    const map = new TempoMap([{ beat: 0, bpm: 2 }]);
    expect(() => map.beatToTime(Number.MAX_VALUE)).toThrow(RangeError);
    expect(() => map.timeToBeat(s(NaN))).toThrow(RangeError);
    expect(() => map.quantizeBeat(1, 0)).toThrow(RangeError);
    expect(() => map.quantizeBeat(Infinity)).toThrow(RangeError);
  });
});

describe('paired event calibration', () => {
  it('estimates signed offset and median absolute deviation despite an outlier', () => {
    const observed = [4.1, 1.09, 3.11, 6, 2.1];
    const references = [4, 1, 3, 5, 2];
    const estimate = AudioCalibration.estimate(
      observed.map((observedTime, i) => ({ observedTime, referenceTime: references[i]! })),
      'loopback',
    );
    expect(estimate.offsetSeconds).toBeCloseTo(0.1);
    expect(estimate.jitterSeconds).toBeCloseTo(0.01);
    expect(estimate.toReferenceTime(42.4)).toBeCloseTo(42.3);
    expect(estimate.sampleCount).toBe(5);
    expect(estimate.provenance).toBe('loopback');
    expect(Object.isFrozen(estimate)).toBe(true);
    expect(() => estimate.toReferenceTime(Infinity)).toThrow(RangeError);
  });

  it('reports drift in observed seconds per million reference seconds, including its sign', () => {
    for (const ppm of [-200, 300]) {
      const pairs = [0, 10, 20, 30, 40, 50, 60, 70].map(referenceTime => ({
        referenceTime,
        observedTime: referenceTime + 0.12 + (referenceTime * ppm) / 1e6,
      }));
      pairs[1]!.observedTime += 0.7;
      expect(AudioCalibration.estimate(pairs, 'synthetic').driftPpm).toBeCloseTo(ppm, 6);
    }
  });

  it('keeps a finite drift ratio when a paired span exceeds the number range', () => {
    const times = [-1.4e308, -1.2e308, 1.2e308, 1.4e308];

    for (const scale of [1, 0, 0.999]) {
      const pairs = times.map(referenceTime => ({ referenceTime, observedTime: referenceTime * scale }));
      expect(AudioCalibration.estimate(pairs, 'synthetic clocks').driftPpm).toBeCloseTo((scale - 1) * 1e6, 6);
    }
  });

  it('rejects numeric strings from a serialized calibration before any subtraction', () => {
    const invalid = '0.5' as unknown as number;
    expect(() => AudioCalibration.estimate([{ referenceTime: 0, observedTime: invalid }], 'test')).toThrow(RangeError);
    expect(() => AudioCalibration.estimate([{ referenceTime: 0, observedTime: 1 }], 'test').toReferenceTime(invalid)).toThrow(RangeError);
  });

  it('leaves sparse drift unknown and rejects missing provenance or repeated and invalid pairs', () => {
    const pair = { referenceTime: 1, observedTime: 0.75 };
    const estimate = AudioCalibration.estimate([pair], 'manual tap');
    expect(estimate.driftPpm).toBeNull();
    expect(estimate.jitterSeconds).toBeNull();
    expect(estimate.offsetSeconds).toBe(-0.25);
    expect(() => AudioCalibration.estimate([], 'test')).toThrow(RangeError);
    expect(() => AudioCalibration.estimate([pair], ' ')).toThrow(RangeError);
    expect(() => AudioCalibration.estimate([pair, pair], 'test')).toThrow(RangeError);
    expect(() => AudioCalibration.estimate([{ referenceTime: 1, observedTime: NaN }], 'test')).toThrow(RangeError);
  });
});
