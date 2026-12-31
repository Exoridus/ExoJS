import { describe, expect, it } from 'vitest';

import { MusicalSequence } from '../../../src/audio/music/MusicalSequence';
import { TempoMap } from '../../../src/audio/music/TempoMap';
import { TimeSignatureMap } from '../../../src/audio/music/TimeSignatureMap';

describe('authoritative musical time', () => {
  it('keeps quarter-note authoring distinct from notated beats in 6/8 and 7/8', () => {
    const signatures = new TimeSignatureMap([
      { beat: 0, numerator: 6, denominator: 8 },
      { beat: 6, numerator: 7, denominator: 8 },
    ]);
    expect(signatures.positionToBeat({ bar: 0, beat: 3 })).toBe(1.5);
    expect(signatures.positionToBeat({ bar: 2, beat: 6 })).toBe(9);
    expect(signatures.beatToPosition(8.5)).toEqual({ bar: 2, beat: 5, barStart: 6, numerator: 7, denominator: 8, phase: 5 / 7 });
    expect(signatures.nextBar(8.5)).toBe(9.5);
    expect(signatures.nextBar(9.5)).toBe(9.5);
    expect(signatures.nextBar(9.5, true)).toBe(13);
  });

  it('counts an explicit partial-bar change and bounds notated positions', () => {
    const signatures = new TimeSignatureMap([
      { beat: 0, numerator: 4, denominator: 4 },
      { beat: 3, numerator: 3, denominator: 4 },
    ]);
    expect(signatures.beatToPosition(3).bar).toBe(1);
    expect(signatures.nextBar(2.5)).toBe(3);
    expect(() => signatures.positionToBeat({ bar: 0, beat: 3 })).toThrow(RangeError);
    expect(() => new TimeSignatureMap([{ beat: 0, numerator: 6, denominator: 6 }])).toThrow(RangeError);
    expect(() => signatures.positionToBeat({ bar: -1, beat: 0 })).toThrow(RangeError);
  });

  it('preserves metadata and controls through versioned immutable data', () => {
    const tempo = new TempoMap([
      { beat: 0, bpm: 120 },
      { beat: 2, bpm: 60 },
    ]);
    const sequence = new MusicalSequence({
      tempo,
      length: 4,
      tracks: [
        {
          id: 'lead',
          notes: [{ beat: 1, duration: 2, note: 60 }],
          controls: [{ beat: 2, pitchBend: 2, transition: 1 }],
          triggers: [{ beat: 0, offset: 0.1 }],
          sustain: [
            { beat: 1, down: true },
            { beat: 3, down: false },
          ],
        },
      ],
    });
    const restored = MusicalSequence.fromJSON(JSON.parse(JSON.stringify(sequence.toJSON())));
    expect(restored.duration).toBe(3);
    expect(restored.toJSON()).toEqual(sequence.toJSON());
    expect(restored.tempo.tempoAt(1)).toBe(120);
    expect(restored.tempo.tempoAt(2)).toBe(60);
    expect(Object.isFrozen(restored.tracks[0]!.controls![0])).toBe(true);
    expect(Object.isFrozen(restored.tempo.changes)).toBe(true);
  });

  it('rejects invalid triggers and expression before playback', () => {
    const tempo = new TempoMap([{ beat: 0, bpm: 120 }]);
    expect(() => new MusicalSequence({ tempo, length: 4, tracks: [{ notes: [], triggers: [{ beat: 4 }] }] })).toThrow(RangeError);
    expect(() => new MusicalSequence({ tempo, length: 4, tracks: [{ notes: [], controls: [{ beat: 2, expression: 2 }] }] })).toThrow(
      RangeError,
    );
    expect(() => new MusicalSequence({ tempo, length: 4, tracks: [{ notes: [], controls: [{ beat: 3, transition: 2 }] }] })).toThrow(
      RangeError,
    );
  });
});
