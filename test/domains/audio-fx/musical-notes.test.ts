import { centsBetween, frequencyToMidi, midiToFrequency, midiToNoteName, noteNameToMidi } from '../../../src/audio/music/musicalNotes';

describe('equal-tempered musical notes', () => {
  it('uses the supplied A4 tuning and retains fractional pitch', () => {
    expect(frequencyToMidi(432 * Math.SQRT2, 432)).toBeCloseTo(75, 12);
    expect(midiToFrequency(57, 442)).toBeCloseTo(221, 12);
    expect(midiToFrequency(69.5)).toBeCloseTo(452.892984, 5);
    expect(centsBetween(330, 440)).toBeCloseTo(-498.044999, 5);
    expect(frequencyToMidi(1)).toBeLessThan(0);
  });

  it('preserves fractional octaves when an extreme tuning rescales a subnormal pitch ratio', () => {
    const midi = 69 - 1074.4 * 12;
    const frequency = midiToFrequency(midi, 2 ** 1000);
    expect(frequency / 2 ** -74.4).toBeCloseTo(1, 10);
    expect(frequencyToMidi(frequency, 2 ** 1000)).toBeCloseTo(midi, 8);
  });

  it('spells the nearest chromatic note and accepts enharmonic accidentals', () => {
    expect(midiToNoteName(0)).toBe('C-1');
    expect(midiToNoteName(60.5)).toBe('C#4');
    expect(midiToNoteName(127)).toBe('G9');
    expect(noteNameToMidi('Db4')).toBe(61);
    expect(noteNameToMidi('B#3')).toBe(60);

    for (let midi = 0; midi < 128; midi++) {
      expect(noteNameToMidi(midiToNoteName(midi))).toBe(midi);
    }
  });

  it('rejects numeric strings supplied by untyped callers', () => {
    expect(() => midiToNoteName('69' as unknown as number)).toThrow(RangeError);
  });

  it('rejects invalid numbers, names and unrepresentable frequencies', () => {
    for (const invalid of [0, -1, NaN, Infinity]) {
      expect(() => frequencyToMidi(invalid)).toThrow(RangeError);
      expect(() => centsBetween(440, invalid)).toThrow(RangeError);
      expect(() => midiToFrequency(69, invalid)).toThrow(RangeError);
    }

    for (const value of [-1, 128, NaN]) {
      expect(() => midiToNoteName(value)).toThrow(RangeError);
    }

    for (const name of ['C', 'H4', 'G#9', 'C4.5', 'C4\n']) {
      expect(() => noteNameToMidi(name)).toThrow(RangeError);
    }

    for (const midi of [Infinity, 13000, -13000]) {
      expect(() => midiToFrequency(midi)).toThrow(RangeError);
    }

    expect(centsBetween(Number.MIN_VALUE, Number.MAX_VALUE)).toBeCloseTo(-2517600, 3);
  });
});
