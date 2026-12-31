import { Time } from '@codexo/exojs';
import { AudioInstrument, AudioInstrumentBank, AudioRegion, Sound } from '@codexo/exojs/audio';
import { describe, expect, it } from 'vitest';

import { MidiFile, midiFileType } from '../../../src/audio/music/MidiFile';
import { MidiFileError } from '../../../src/audio/music/MidiFileError';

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

  it('partitions changed programs while preserving bank identity and compiling per-channel pedal gates', () => {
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
    expect(midi.sequence.tracks.map(track => track.notes.map(note => [note.beat, note.duration]))).toEqual([[[0, 1]], [[0.5, 0.5]]]);
    expect(midi.sequence.tracks.every(track => (track.sustain ?? []).length === 0)).toBe(true);
    expect(midi.tracks[0]!.controls.filter(control => control.number === 64)).toEqual([
      { beat: 0.25, type: 'controller', number: 64, value: 1 },
      { beat: 1, type: 'controller', number: 64, value: 0 },
    ]);
    expect(midi.tracks[0]!.controls).toBe(midi.tracks[1]!.controls);
  });

  it.each([
    ['pedal before note-off', [96, 0xb0, 64, 127, 0, 0x80, 60, 0], 2],
    ['note-off before pedal', [96, 0x80, 60, 0, 0, 0xb0, 64, 127], 1],
  ] as const)('preserves same-tick order: %s', (_name, events, duration) => {
    const midi = MidiFile.parse(file([[0, 0x90, 60, 100, ...events, 96, 0xb0, 64, 0, ...end]]));
    expect(midi.sequence.tracks[0]!.notes).toEqual([{ beat: 0, duration, note: 60, velocity: 100 / 127 }]);
    expect(midi.sequence.tracks[0]!.sustain ?? []).toEqual([]);
    expect(midi.tracks[0]!.controls).toEqual([
      { beat: 1, type: 'controller', number: 64, value: 1 },
      { beat: 2, type: 'controller', number: 64, value: 0 },
    ]);
  });

  it('retains repeated-key FIFO pairing, held neighboring keys and independent channel pedals', () => {
    const midi = MidiFile.parse(
      file([
        [
          0,
          0x90,
          60,
          100,
          0,
          0x91,
          60,
          90,
          24,
          0x90,
          60,
          80,
          0,
          0xb0,
          64,
          127,
          24,
          0x80,
          60,
          0,
          0,
          0x81,
          60,
          0,
          24,
          0x80,
          60,
          0,
          0,
          0x90,
          62,
          70,
          24,
          0xb0,
          64,
          0,
          24,
          0x80,
          62,
          0,
          ...end,
        ],
      ]),
    );
    expect(midi.sequence.tracks[0]!.notes.map(note => [note.beat, note.duration, note.note, note.velocity])).toEqual([
      [0, 1, 60, 100 / 127],
      [0.25, 0.75, 60, 80 / 127],
      [0.75, 0.5, 62, 70 / 127],
    ]);
    expect(midi.sequence.tracks[1]!.notes.map(note => [note.beat, note.duration])).toEqual([[0, 0.5]]);
    expect(midi.diagnostics).toEqual([]);
  });

  it.each([false, true])('makes All Notes Off respect pedal state %s', pedal => {
    const midi = MidiFile.parse(
      file([
        [0, 0x90, 60, 100, 0, 0xb0, 64, pedal ? 127 : 0, 24, 0x80, 60, 0, 0, 0x90, 62, 100, 24, 0xb0, 123, 0, 48, 0xb0, 64, 0, ...end],
      ]),
    );
    expect(midi.sequence.tracks[0]!.notes.map(note => [note.note, note.beat + note.duration])).toEqual([
      [60, pedal ? 1 : 0.25],
      [62, pedal ? 1 : 0.5],
    ]);
    expect(midi.sequence.tracks[0]!.sustain ?? []).toEqual([]);
    expect(midi.diagnostics).toEqual([]);
  });

  it('makes Reset All Controllers release only pedal-held notes and reset subsequent pedal use', () => {
    const midi = MidiFile.parse(
      file([
        [
          0,
          0x90,
          60,
          100,
          0,
          0x90,
          62,
          100,
          0,
          0xb0,
          64,
          127,
          24,
          0x80,
          60,
          0,
          24,
          0xb0,
          121,
          0,
          24,
          0x80,
          62,
          0,
          0,
          0x90,
          64,
          100,
          24,
          0x80,
          64,
          0,
          ...end,
        ],
      ]),
    );
    expect(midi.sequence.tracks[0]!.notes.map(note => [note.note, note.beat + note.duration])).toEqual([
      [60, 0.5],
      [62, 0.75],
      [64, 1],
    ]);
    expect(midi.diagnostics).toEqual([]);
  });

  it('makes All Sound Off release all native gates without resetting the pedal controller', () => {
    const midi = MidiFile.parse(
      file([
        [
          0,
          0x90,
          60,
          100,
          0,
          0x90,
          62,
          100,
          0,
          0xb0,
          64,
          127,
          24,
          0x80,
          60,
          0,
          24,
          0xb0,
          120,
          0,
          0,
          0x90,
          64,
          100,
          24,
          0x80,
          64,
          0,
          24,
          0xb0,
          64,
          0,
          ...end,
        ],
      ]),
    );
    expect(midi.sequence.tracks[0]!.notes.map(note => [note.note, note.beat + note.duration]).sort((a, b) => a[0]! - b[0]!)).toEqual([
      [60, 0.5],
      [62, 0.5],
      [64, 1],
    ]);
    expect(midi.diagnostics).toEqual([
      {
        code: 'all-sound-off',
        message: 'All Sound Off releases native envelopes; immediate sample truncation is not inferred.',
        track: 0,
        tick: 48,
        offset: 38,
      },
    ]);
  });

  it('closes pedal-held gates at the file end', () => {
    const midi = MidiFile.parse(file([[0, 0x90, 60, 100, 0, 0xb0, 64, 127, 24, 0x80, 60, 0, 72, 0xff, 0x2f, 0]]));
    expect(midi.sequence.tracks[0]!.notes[0]!.duration).toBe(1);
    expect(midi.sequence.tracks[0]!.sustain ?? []).toEqual([]);
    expect(midi.diagnostics).toEqual([]);
  });

  it.each([false, true])('uses stable file-track order for coincident channel events, pedal track first %s', pedalFirst => {
    const pedal = [96, 0xb0, 64, 127, 96, 0xb0, 64, 0, ...end];
    const notes = [0, 0x90, 60, 100, 96, 0x80, 60, 0, ...end];
    const midi = MidiFile.parse(file(pedalFirst ? [pedal, notes] : [notes, pedal]));
    expect(midi.sequence.tracks[0]!.notes[0]!.duration).toBe(pedalFirst ? 2 : 1);
    expect(midi.sequence.tracks[0]!.sustain ?? []).toEqual([]);
  });

  it('converts an effective pedal gate across conductor tempo changes', () => {
    const midi = MidiFile.parse(
      file([
        [0, 0xff, 0x51, 3, 0x07, 0xa1, 0x20, 96, 0xff, 0x51, 3, 0x0f, 0x42, 0x40, ...end],
        [0, 0x90, 60, 100, 48, 0xb0, 64, 127, 24, 0x80, 60, 0, 120, 0xb0, 64, 0, ...end],
      ]),
    );
    const note = midi.sequence.tracks[0]!.notes[0]!;
    expect(note.duration).toBe(2);
    expect(midi.sequence.tempo.beatToTime(note.beat + note.duration)).toBe(1.5);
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

  it.each([0, 4, 16, 255])('rejects unsupported notation with %i thirty-second notes per MIDI quarter at its event offset', notation => {
    const input = file([[0, 0x90, 60, 100, 0, 0xff, 0x58, 4, 4, 2, 24, notation, 96, 0x80, 60, 0, ...end]]);
    let failure: unknown;

    try {
      MidiFile.parse(input);
    } catch (error) {
      failure = error;
    }

    expect(failure).toBeInstanceOf(MidiFileError);
    expect(failure).toMatchObject({ offset: 26, message: expect.stringContaining('eight notated 32nd notes') });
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

  it.each([3, 80])('deselects registered sensitivity when either NRPN selector arrives before Data Entry %i', value => {
    for (const selector of [98, 99]) {
      const midi = MidiFile.parse(
        file([
          [
            0,
            0x90,
            60,
            100,
            0,
            0xb0,
            101,
            0,
            0,
            100,
            0,
            0,
            6,
            12,
            0,
            0xe0,
            127,
            127,
            24,
            0xb0,
            selector,
            1,
            0,
            6,
            value,
            96,
            0x80,
            60,
            0,
            ...end,
          ],
        ]),
      );
      expect(midi.sequence.tracks[0]!.controls!.map(control => control.pitchBend)).toEqual([0, 12]);
      expect(midi.diagnostics.map(item => item.code)).toContain('nrpn');
      expect(midi.tracks[0]!.controls.some(control => control.number === 6 && control.value === value / 127)).toBe(true);
    }
  });

  it.each([
    ['positive wheel', [0, 0xb0, 6, 80, 0, 0xe0, 127, 127], 38],
    ['negative wheel', [0, 0xb0, 6, 80, 0, 0xe0, 0, 0], 38],
    ['sensitivity MSB while bent', [0, 0xe0, 127, 127, 0, 0xb0, 6, 80], 38],
    ['sensitivity cents while bent', [0, 0xb0, 6, 48, 0, 0xe0, 127, 127, 0, 0xb0, 38, 1], 42],
  ] as const)('rejects an unsupported effective bend at the offending %s event', (_name, events, offset) => {
    const input = file([[0, 0x90, 60, 100, 0, 0xb0, 101, 0, 0, 0xb0, 100, 0, ...events, 96, 0x80, 60, 0, ...end]]);
    let failure: unknown;

    try {
      MidiFile.parse(input);
    } catch (error) {
      failure = error;
    }

    expect(failure).toBeInstanceOf(MidiFileError);
    expect(failure).toMatchObject({ offset, message: expect.stringContaining('native [-48, 48] semitone range') });
  });

  it('retains large bend sensitivity metadata when the effective bend stays supported', () => {
    const midi = MidiFile.parse(
      file([
        [
          0,
          0x90,
          60,
          100,
          0,
          0xb0,
          101,
          0,
          0,
          0xb0,
          100,
          0,
          0,
          0xb0,
          6,
          80,
          24,
          0xe0,
          0,
          32,
          24,
          0xe0,
          0,
          64,
          24,
          0xe0,
          127,
          95,
          24,
          0x80,
          60,
          0,
          ...end,
        ],
      ]),
    );
    expect(midi.sequence.tracks[0]!.controls!.map(control => control.pitchBend)).toEqual([0, -40, 0, (4095 / 8191) * 80]);
    expect(midi.tracks[0]!.controls[2]).toEqual({ beat: 0, type: 'controller', number: 6, value: 80 / 127 });
    expect(midi.diagnostics).toEqual([]);
  });

  it('accepts both inclusive native pitch-bend limits without clamping', () => {
    const midi = MidiFile.parse(
      file([
        [0, 0x90, 60, 100, 0, 0xb0, 101, 0, 0, 0xb0, 100, 0, 0, 0xb0, 6, 48, 24, 0xe0, 0, 0, 24, 0xe0, 127, 127, 48, 0x80, 60, 0, ...end],
      ]),
    );
    expect(midi.sequence.tracks[0]!.controls!.map(control => control.pitchBend)).toEqual([0, -48, 48]);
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
