import { finite } from '#audio/finite';

import { positive } from './musicalTime';

const NAMES: readonly string[] = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

/** Continuous equal-tempered MIDI pitch, relative to the supplied A4 frequency. */
export const frequencyToMidi = (frequencyHz: number, referenceHz = 440): number => 69 + centsBetween(frequencyHz, referenceHz) / 100;

/** Frequency of a continuous MIDI pitch. Throws for an unrepresentable result. */
export const midiToFrequency = (midi: number, referenceHz = 440): number => {
  finite(midi, 'MIDI pitch');
  positive(referenceHz, 'A4 frequency');
  const octaves = (midi - 69) / 12;
  // Outside the normal exponent range a standalone ratio can lose fractional octaves or overflow,
  // even when combining it with the reference first leaves a representable frequency.
  const frequency = octaves < -1022 || octaves >= 1024 ? 2 ** (Math.log2(referenceHz) + octaves) : referenceHz * 2 ** octaves;

  return positive(frequency, 'Result frequency');
};

/** Signed interval from targetHz to frequencyHz, in cents (1200 per octave). */
export const centsBetween = (frequencyHz: number, targetHz: number): number =>
  1200 * (Math.log2(positive(frequencyHz, 'Frequency')) - Math.log2(positive(targetHz, 'Target frequency')));

const namedMidi = (midi: number): number => {
  if (!Number.isFinite(midi) || midi < 0 || midi > 127) {
    throw new RangeError('A named MIDI pitch must be in [0, 127].');
  }

  return midi;
};

/** Nearest note in MIDI 0..127, spelled with sharps; MIDI 60 is C4. Half steps round up. */
export const midiToNoteName = (midi: number): string => {
  const note = Math.round(namedMidi(midi));

  return `${NAMES[note % 12]!}${Math.floor(note / 12) - 1}`;
};

/** MIDI 0..127 from scientific pitch notation, with an optional ASCII sharp or flat. */
export const noteNameToMidi = (name: string): number => {
  const match = /^([A-Ga-g])([#b]?)(-?\d+)$/u.exec(name);

  if (match?.[0] !== name) {
    throw new RangeError('Expected a note name such as C4, F#3 or Bb5.');
  }

  const [, letter, accidental, octave] = match;
  let pitchClass = NAMES.indexOf(letter!.toUpperCase());

  if (accidental === '#') {
    pitchClass++;
  }

  if (accidental === 'b') {
    pitchClass--;
  }

  return namedMidi(12 * (Number(octave) + 1) + pitchClass);
};
