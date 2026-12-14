import { AudioInstrument, AudioInstrumentBank, AudioRegion, Sound, Time } from '@codexo/exojs';
import { describe, expect, it } from 'vitest';

import { MidiFile, midiFileType } from '../src/MidiFile';
import { MidiFileError } from '../src/MidiFileError';

const hex = (value: string): Uint8Array =>
  Uint8Array.from(
    value
      .trim()
      .split(/\s+/)
      .map(item => Number.parseInt(item, 16)),
  );
const header = (format: number, tracks: number, division = 96): number[] => [
  0x4d,
  0x54,
  0x68,
  0x64,
  0,
  0,
  0,
  6,
  0,
  format,
  tracks >> 8,
  tracks & 255,
  division >> 8,
  division & 255,
];
const chunk = (bytes: readonly number[]): number[] => [
  0x4d,
  0x54,
  0x72,
  0x6b,
  bytes.length >>> 24,
  (bytes.length >>> 16) & 255,
  (bytes.length >>> 8) & 255,
  bytes.length & 255,
  ...bytes,
];
const file = (tracks: readonly number[][], format = tracks.length === 1 ? 0 : 1, division = 96): Uint8Array =>
  Uint8Array.from([...header(format, tracks.length, division), ...tracks.flatMap(chunk)]);
const end = [0, 0xff, 0x2f, 0];

describe('Standard MIDI File import', () => {
  it('reads an independently specified byte fixture with running status and quarter-note timing', () => {
    const midi = MidiFile.parse(
      hex(`
      4d 54 68 64 00 00 00 06 00 00 00 01 00 60
      4d 54 72 6b 00 00 00 1d
      00 ff 51 03 07 a1 20
      00 ff 58 04 04 02 18 08
      00 c0 00
      00 90 3c 64
      60 3c 00
      00 ff 2f 00
    `),
    );
    expect(midi.format).toBe(0);
    expect(midi.ticksPerQuarter).toBe(96);
    expect(midi.sequence.length).toBe(1);
    expect(midi.sequence.duration).toBe(0.5);
    expect(midi.sequence.tracks[0]!.notes).toEqual([{ beat: 0, duration: 1, note: 60, velocity: 100 / 127 }]);
    expect(midi.timeSignatures).toEqual([{ beat: 0, numerator: 4, denominator: 4, clocksPerClick: 24, thirtySecondsPerQuarter: 8 }]);
    expect(midi.diagnostics).toEqual([]);
  });

  it('merges conductor tempo changes and retains release timing across a change', () => {
    const midi = MidiFile.parse(
      file([
        [0, 0xff, 0x51, 3, 0x07, 0xa1, 0x20, 96, 0xff, 0x51, 3, 0x0f, 0x42, 0x40, ...end],
        [48, 0x90, 60, 127, 0x81, 0x10, 0x80, 60, 0, ...end],
      ]),
    );
    const note = midi.sequence.tracks[0]!.notes[0]!;
    expect(note.beat).toBe(0.5);
    expect(note.duration).toBe(1.5);
    expect(midi.sequence.tempo.beatToTime(note.beat)).toBe(0.25);
    expect(midi.sequence.tempo.beatToTime(note.beat + note.duration)).toBe(1.5);
    expect(midi.sequence.tempo.timeToBeat(Time.seconds(1.5))).toBe(2);
  });

  it('pairs overlapping same-key notes FIFO within channels and accepts note-on zero as note-off', () => {
    const midi = MidiFile.parse(
      file([[0, 0x90, 60, 100, 24, 60, 80, 0, 0x91, 60, 64, 24, 0x90, 60, 0, 24, 0x81, 60, 0, 24, 0x80, 60, 0, ...end]]),
    );
    expect(midi.sequence.tracks[0]!.notes.map(note => [note.beat, note.duration])).toEqual([
      [0, 0.5],
      [0.25, 0.75],
    ]);
    expect(midi.sequence.tracks[1]!.notes.map(note => [note.beat, note.duration])).toEqual([[0.25, 0.5]]);
    expect(midi.tracks.map(track => track.channel)).toEqual([0, 1]);
  });

  it('partitions changed programs while preserving bank identity and per-channel pedal automation', () => {
    const midi = MidiFile.parse(
      file([
        [
          0,
          0xb0,
          0,
          2,
          0,
          32,
          3,
          0,
          0xc0,
          8,
          0,
          0x90,
          60,
          100,
          24,
          0xb0,
          64,
          127,
          24,
          0x80,
          60,
          0,
          0,
          0xc0,
          9,
          0,
          0x90,
          62,
          100,
          48,
          0x80,
          62,
          0,
          0,
          0xb0,
          64,
          0,
          ...end,
        ],
      ]),
    );
    expect(midi.tracks.map(track => [track.bankMsb, track.bankLsb, track.program])).toEqual([
      [2, 3, 8],
      [2, 3, 9],
    ]);
    expect(
      midi.sequence.tracks.every(
        track =>
          JSON.stringify(track.sustain) ===
          JSON.stringify([
            { beat: 0.25, down: true },
            { beat: 1, down: false },
          ]),
      ),
    ).toBe(true);
    expect(midi.tracks[0]!.controls).toBe(midi.tracks[1]!.controls);
  });

  it('preserves pitch bend, controller, pressure and text metadata without interpreting it as a new clock', () => {
    const midi = MidiFile.parse(
      file([
        [
          0,
          0xff,
          3,
          4,
          76,
          101,
          97,
          100,
          0,
          0x90,
          60,
          127,
          0,
          0xe0,
          0,
          0,
          12,
          0xe0,
          0,
          64,
          12,
          0xe0,
          127,
          127,
          0,
          0xb0,
          11,
          64,
          0,
          0xd0,
          32,
          0,
          0xa0,
          60,
          90,
          72,
          0x80,
          60,
          0,
          ...end,
        ],
      ]),
    );
    expect(midi.tracks[0]!.name).toBe('Lead');
    expect(midi.tracks[0]!.controls.slice(0, 3).map(event => event.value)).toEqual([-1, 0, 1]);
    expect(midi.tracks[0]!.controls[3]).toMatchObject({ type: 'controller', number: 11, value: 64 / 127 });
    expect(midi.diagnostics.some(item => item.code === 'pressure')).toBe(true);
    expect(midi.text[0]).toMatchObject({ kind: 'name', text: 'Lead', track: 0, beat: 0 });
  });

  it('keeps seven-pulse and compound time signatures as exact authored metadata', () => {
    const midi = MidiFile.parse(file([[0, 0xff, 0x58, 4, 6, 3, 36, 8, 96, 0xff, 0x58, 4, 7, 3, 12, 8, ...end]]));
    expect(midi.timeSignatures.map(item => [item.beat, item.numerator, item.denominator, item.clocksPerClick])).toEqual([
      [0, 6, 8, 36],
      [1, 7, 8, 12],
    ]);
    expect(midi.sequence.tracks).toEqual([]);
    expect(midi.sequence.timeSignatures.positionToBeat({ bar: 1, beat: 2 })).toBe(2);
  });

  it('converts channel expression, pan, bend sensitivity and reset into native score automation', () => {
    const midi = MidiFile.parse(
      file([
        [
          0,
          0x90,
          60,
          127,
          0,
          0xb0,
          7,
          64,
          0,
          11,
          64,
          0,
          10,
          0,
          24,
          101,
          0,
          0,
          100,
          0,
          0,
          6,
          12,
          0,
          38,
          50,
          0,
          0xe0,
          127,
          127,
          24,
          0xb0,
          121,
          0,
          48,
          0x80,
          60,
          0,
          ...end,
        ],
      ]),
    );
    const controls = midi.sequence.tracks[0]!.controls!;
    expect(controls[0]).toEqual({ beat: 0, expression: 64 / 127 });
    expect(controls[1]).toEqual({ beat: 0, expression: (64 / 127) ** 2 });
    expect(controls[2]).toEqual({ beat: 0, pan: -1 });
    expect(controls[5]).toEqual({ beat: 0.25, pitchBend: 12.5 });
    expect(controls[6]).toEqual({ beat: 0.5, expression: 64 / 127, pitchBend: 0 });
  });

  it('binds bank identities explicitly and never guesses a percussion instrument', () => {
    const midi = MidiFile.parse(file([[0, 0x90, 60, 100, 0, 0x99, 36, 100, 96, 0x80, 60, 0, 0, 0x89, 36, 0, ...end]]));
    const sample = new Sound({ numberOfChannels: 1, length: 480, sampleRate: 48000, duration: 0.01 } as AudioBuffer);
    const instrument = new AudioInstrument({ regions: [new AudioRegion({ sound: sample })] });
    const bank = new AudioInstrumentBank([[0, instrument]]);
    expect(() => midi.createTimeline(bank)).toThrow(/percussion:0:0:0/);
    bank.set('percussion:0:0:0', instrument);
    const timeline = midi.createTimeline(bank, { loop: true, seed: 77 });
    expect(timeline.tracks.map(track => track.source)).toEqual([instrument, instrument]);
    expect(timeline.toSequence().tracks.map(track => track.notes[0]!.note)).toEqual([60, 36]);
    expect(timeline.loop).toBe(true);
    timeline.destroy();
    expect(instrument.destroyed).toBe(false);
    instrument.destroy();
    bank.destroy();
    sample.destroy();
  });

  it('closes hanging notes at end, ignores unmatched offs, and diagnoses skipped SysEx', () => {
    const midi = MidiFile.parse(file([[0, 0x80, 60, 0, 0, 0xf0, 3, 1, 2, 0xf7, 0, 0x90, 64, 100, 96, 0xff, 0x2f, 0]]));
    expect(midi.sequence.tracks[0]!.notes[0]!.duration).toBe(1);
    expect(midi.diagnostics.map(item => item.code)).toEqual(['sysex', 'unmatched-note-off', 'unclosed-note']);
  });

  it('does not let meta or SysEx events leave stale running status', () => {
    expect(() => MidiFile.parse(file([[0, 0x90, 60, 100, 0, 0xff, 1, 0, 96, 60, 0, ...end]]))).toThrow(/running status/);
    expect(() => MidiFile.parse(file([[0, 0x90, 60, 100, 0, 0xf7, 0, 96, 60, 0, ...end]]))).toThrow(/running status/);
  });

  it.each([
    ['format 2', file([end], 2), /format 2/],
    ['SMPTE', file([end], 0, 0xe728), /SMPTE/],
    ['zero division', file([end], 0, 0), /quarter note/],
    ['zero tempo', file([[0, 0xff, 0x51, 3, 0, 0, 0, ...end]]), /positive/],
    ['long VLQ', file([[0x81, 0x80, 0x80, 0x80, 0, 0x90, 60, 100]]), /four bytes/],
    ['channel data', file([[0, 0x90, 60, 0xff]]), /status bit/],
    ['truncated payload', file([[0, 0xff, 1, 20, 65]]), /truncated/],
  ])('rejects %s with an offset', (_name, input, pattern) => {
    expect(() => MidiFile.parse(input)).toThrow(pattern);
    expect(() => MidiFile.parse(input)).toThrow(MidiFileError);
  });

  it('honors byte, event, track and cancellation budgets', () => {
    const input = file([[0, 0x90, 60, 127, 96, 0x80, 60, 0, ...end]]);
    expect(() => MidiFile.parse(input, { maxBytes: 16 })).toThrow(/exceeds/);
    expect(() => MidiFile.parse(input, { maxEvents: 1 })).toThrow(/event count/);
    expect(() => MidiFile.parse(file([end, end]), { maxTracks: 1 })).toThrow(/track count/);
    const cancellation = new AbortController();
    cancellation.abort(new Error('cancel import'));
    expect(() => MidiFile.parse(input, { signal: cancellation.signal })).toThrow('cancel import');
  });

  it('reads nonzero byte offsets and keeps immutable imported data', () => {
    const input = file([[0, 0x90, 60, 127, 96, 0x80, 60, 0, ...end]]);
    const padded = new Uint8Array(input.length + 20);
    padded.set(input, 7);
    const midi = MidiFile.parse(padded.subarray(7, 7 + input.length));
    expect(midi.sequence.duration).toBe(0.5);
    expect(Object.isFrozen(midi)).toBe(true);
    expect(Object.isFrozen(midi.sequence.tracks[0]!.notes[0])).toBe(true);
    expect(MidiFile.assetType).toBe(midiFileType);
    expect(midiFileType.id).toBe('midi');
  });
});
