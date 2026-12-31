import { Time } from '@codexo/exojs';

import { MelodyMatcher } from '../../../src/audio/music/MelodyMatcher';
import { MelodyReference } from '../../../src/audio/music/MelodyReference';

const s = Time.seconds;
const tone = (audioTime: number, midi: number | null) => ({ audioTime, midi, voiced: midi !== null });
const reference = new MelodyReference([
  { start: s(0), end: s(0.5), midi: 60 },
  { start: s(0.5), end: s(0.75), midi: null },
  { start: s(1), end: s(2), midi: 72 },
]);

describe('time-aligned melody comparison', () => {
  it('splits bracketed durations at note, rest and unauthored boundaries', () => {
    const matcher = new MelodyMatcher(reference, { maxGapSeconds: s(1) });

    for (const [t, pitch] of [
      [-0.25, 60.25],
      [0.25, 61],
      [0.625, null],
      [1.125, 72],
      [1.5, null],
    ] as const) {
      matcher.observe(tone(t, pitch));
    }

    expect(matcher.result(0)).toMatchObject({
      observedSeconds: 0.5,
      correctSeconds: 0.25,
      voicedSeconds: 0.5,
      meanAbsoluteErrorCents: 62.5,
    });
    expect(matcher.result(1)).toMatchObject({
      observedSeconds: 0.25,
      correctSeconds: 0.125,
      voicedSeconds: 0.125,
      meanAbsoluteErrorCents: null,
      onsetErrorSeconds: null,
      releaseErrorSeconds: null,
    });
    expect(matcher.result(2)).toMatchObject({
      observedSeconds: 0.5,
      correctSeconds: 0.375,
      voicedSeconds: 0.375,
      meanAbsoluteErrorCents: 0,
    });
  });

  it('only credits continuous observations, ignores repeats and stale packets, and never holds the last sample', () => {
    const matcher = new MelodyMatcher(reference, { maxGapSeconds: s(0.125) });
    const packet = (time: number, seq: number, midi: number | null, epoch = 0) => ({ ...tone(time, midi), sequence: seq, epoch });
    matcher.observe(packet(0, 0, 60));
    expect(matcher.result(0).observedSeconds).toBe(0);
    matcher.observe(packet(0.0625, 1, 60));
    matcher.observe(packet(0.0625, 1, 90));
    matcher.observe(packet(0.5, 1, 90)); // Same sequence with a different timestamp.
    matcher.observe(packet(0.125, 3, 60)); // Missing sequence 2.
    matcher.observe(packet(0.375, 4, 60)); // Large time gap.
    matcher.observe(packet(0.40625, 0, 60, 1)); // New epoch.
    matcher.observe(packet(0.45, 5, 90)); // Late prior epoch.
    matcher.observe(packet(0.4375, 1, 60, 1));
    expect(matcher.result(0)).toMatchObject({
      observedSeconds: 0.09375,
      correctSeconds: 0.09375,
      onsetErrorSeconds: null,
      releaseErrorSeconds: null,
    });
    matcher.reset();
    expect(matcher.result(0)).toMatchObject({ observedSeconds: 0, correctSeconds: 0, voicedSeconds: 0, meanAbsoluteErrorCents: null });
    matcher.observe(tone(0, 60));
    matcher.observe(tone(0.125, 60));
    expect(matcher.result(0).correctSeconds).toBe(0.125);
  });

  it('includes intervals at the maximum gap under decimal clock rounding', () => {
    const matcher = new MelodyMatcher(reference, { maxGapSeconds: s(0.1) });

    for (let tick = 0; tick <= 5; tick++) {
      matcher.observe(tone(tick * 0.1, 60));
    }

    expect(matcher.result(0).correctSeconds).toBeCloseTo(0.5, 14);
  });

  it('does not convert an old reading into a transition after a gap', () => {
    const matcher = new MelodyMatcher(reference, { maxGapSeconds: s(0.125) });
    matcher.observe(tone(-0.25, null));
    matcher.observe(tone(0, 60));
    matcher.observe(tone(0.0625, 60));
    const snapshot = matcher.result(0);
    matcher.observe(tone(0.125, 60));
    expect(snapshot.observedSeconds).toBe(0.0625);
    expect(matcher.result(0)).toMatchObject({ observedSeconds: 0.125, onsetErrorSeconds: null });
  });

  it('ignores a delayed untagged observation without breaking the current tagged segment', () => {
    const matcher = new MelodyMatcher(reference);
    matcher.observe({ ...tone(0, 60), epoch: 5, sequence: 0 });
    matcher.observe({ ...tone(0.04, 60), epoch: 5, sequence: 1 });
    matcher.observe(tone(0.01, 72));
    matcher.observe({ ...tone(0.05, 72), epoch: 4, sequence: 0 });
    matcher.observe({ ...tone(0.09, 72), epoch: 4, sequence: 1 });
    expect(matcher.result(0)).toMatchObject({ observedSeconds: 0.04, correctSeconds: 0.04, meanAbsoluteErrorCents: 0 });
    matcher.observe({ ...tone(0.08, 60), epoch: 5, sequence: 2 });
    expect(matcher.result(0).correctSeconds).toBe(0.08);
  });

  it('retains the highest epoch across accepted untagged segments without bridging the tag changes', () => {
    const matcher = new MelodyMatcher(reference);
    matcher.observe({ ...tone(0, 60), epoch: 5 });
    matcher.observe({ ...tone(0.03125, 60), epoch: 5 });
    matcher.observe(tone(0.0625, 60));
    matcher.observe(tone(0.09375, 60));
    matcher.observe({ ...tone(0.125, 72), epoch: 4 });
    matcher.observe({ ...tone(0.15625, 72), epoch: 4 });
    matcher.observe({ ...tone(0.1875, 60), epoch: 5 });
    matcher.observe({ ...tone(0.21875, 60), epoch: 5 });
    expect(matcher.result(0)).toMatchObject({ observedSeconds: 0.09375, correctSeconds: 0.09375, meanAbsoluteErrorCents: 0 });
  });

  it('retains the last accepted tagged sequence across an untagged segment', () => {
    const matcher = new MelodyMatcher(reference);
    matcher.observe({ ...tone(0, 60), epoch: 5, sequence: 10 });
    matcher.observe({ ...tone(0.03125, 60), epoch: 5, sequence: 11 });
    matcher.observe(tone(0.0625, 60));
    matcher.observe(tone(0.09375, 60));
    matcher.observe({ ...tone(0.125, 72), epoch: 5, sequence: 9 });
    matcher.observe({ ...tone(0.15625, 72), epoch: 5, sequence: 10 });
    expect(matcher.result(0)).toMatchObject({ observedSeconds: 0.0625, correctSeconds: 0.0625 });
    matcher.observe({ ...tone(0.1875, 60), epoch: 5, sequence: 12 });
    matcher.observe({ ...tone(0.21875, 60), epoch: 5, sequence: 13 });
    expect(matcher.result(0).correctSeconds).toBe(0.09375);
  });

  it('an epoch rewind cannot double-count previously observed chart time', () => {
    const matcher = new MelodyMatcher(reference, { maxGapSeconds: s(1) });

    for (const [epoch, audioTime] of [
      [0, 0],
      [0, 0.25],
      [1, 0],
      [1, 0.125],
      [1, 0.3125],
      [1, 0.375],
    ] as const) {
      matcher.observe({ ...tone(audioTime, 60), epoch });
    }

    expect(matcher.result(0).observedSeconds).toBe(0.3125);
  });

  it('keeps timing of genuine pitch transitions on either side of authored boundaries', () => {
    const matcher = new MelodyMatcher(reference, { maxGapSeconds: s(1), timingWindowSeconds: s(0.125) });

    for (const [t, midi] of [
      [-0.125, null],
      [-0.0625, 60],
      [0.25, 60],
      [0.5625, null],
      [0.75, null],
      [1.0625, 72],
      [1.5, 72],
      [1.9375, null],
    ] as const) {
      matcher.observe(tone(t, midi));
    }

    expect(matcher.result(0)).toMatchObject({ onsetErrorSeconds: -0.0625, releaseErrorSeconds: 0.0625 });
    expect(matcher.result(2)).toMatchObject({ onsetErrorSeconds: 0.0625, releaseErrorSeconds: -0.0625 });
  });

  it('attributes one attack to only the nearest repeated note and leaves legato rearticulation unknown', () => {
    const notes = new MelodyReference([
      { start: s(0), end: s(0.125), midi: 60 },
      { start: s(0.125), end: s(0.25), midi: 60 },
    ]);
    const matcher = new MelodyMatcher(notes, { maxGapSeconds: s(1), timingWindowSeconds: s(0.25) });
    matcher.observe(tone(0, null));
    matcher.observe(tone(0.09375, 60));
    matcher.observe(tone(0.25, 60));
    expect(matcher.result(0).onsetErrorSeconds).toBeNull();
    expect(matcher.result(1).onsetErrorSeconds).toBe(-0.03125);
    expect(matcher.result(0).releaseErrorSeconds).toBeNull();
  });

  it('applies chart origin, signed latency, transposition, cents tolerance and optional octave wrapping independently', () => {
    const opts = { referenceStartAudioTime: 8, offsetSeconds: s(0.125), maxGapSeconds: s(1), transposeSemitones: 2, toleranceCents: 25 };

    for (const octaveTolerant of [false, true]) {
      const matcher = new MelodyMatcher(reference, { ...opts, octaveTolerant });
      matcher.observe(tone(8.125, 74.25));
      matcher.observe(tone(8.375, 62.5));
      matcher.observe(tone(8.625, null));
      expect(matcher.result(0)).toMatchObject({
        observedSeconds: 0.5,
        correctSeconds: octaveTolerant ? 0.25 : 0,
        meanAbsoluteErrorCents: octaveTolerant ? 37.5 : 637.5,
      });
    }
  });

  it('uses the same inclusive decimal pitch boundary for duration and timing edges', () => {
    const chart = new MelodyReference([{ start: s(0), end: s(0.125), midi: 40 }]);
    const matcher = new MelodyMatcher(chart, { toleranceCents: 20 });
    matcher.observe(tone(0, null));
    matcher.observe(tone(0.0625, 40.2));
    matcher.observe(tone(0.125, 40.2000001));
    expect(matcher.result(0)).toMatchObject({ correctSeconds: 0.0625, onsetErrorSeconds: 0.0625, releaseErrorSeconds: 0 });
  });

  it('rejects a serialized timestamp or a non-boolean octave flag', () => {
    const matcher = new MelodyMatcher(reference);
    expect(() => matcher.observe(tone('0' as unknown as number, 60))).toThrow(RangeError);
    expect(() => new MelodyMatcher(reference, { octaveTolerant: 'false' as unknown as boolean })).toThrow(TypeError);
  });

  it('validates options and observations without poisoning valid evidence', () => {
    for (const opts of [
      { offsetSeconds: s(NaN) },
      { maxGapSeconds: s(0) },
      { timingWindowSeconds: s(-1) },
      { transposeSemitones: Infinity },
      { toleranceCents: -1 },
      { referenceStartAudioTime: Infinity },
    ]) {
      expect(() => new MelodyMatcher(reference, opts)).toThrow(RangeError);
    }

    const matcher = new MelodyMatcher(reference, { maxGapSeconds: s(1) });
    matcher.observe(tone(0, 60));

    for (const bad of [
      { ...tone(0.25, 60), midi: null },
      { ...tone(0.25, 60), voiced: false },
      tone(0.25, NaN),
      tone(Infinity, 60),
      { ...tone(0.25, 60), sequence: -1 },
    ]) {
      expect(() => matcher.observe(bad)).toThrow(RangeError);
    }

    matcher.observe(tone(0.5, 60));
    expect(matcher.result(0).correctSeconds).toBe(0.5);

    for (const i of [-1, 0.5, 3]) {
      expect(() => matcher.result(i)).toThrow(RangeError);
    }
  });
});
