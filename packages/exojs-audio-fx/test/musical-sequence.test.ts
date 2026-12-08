import type { AudioInstrument, AudioSystem } from '@codexo/exojs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MusicalSequence, type MusicalSequenceTrack } from '../src/MusicalSequence';
import { MusicalSequencePlayer, type MusicalSequencePlayerOptions } from '../src/MusicalSequencePlayer';
import { TempoMap } from '../src/TempoMap';

const clock = vi.hoisted(() => ({ currentTime: 10 }));

vi.mock('@codexo/exojs', () => ({ getAudioContext: () => clock }));

const tempo = new TempoMap([
  { beat: 0, bpm: 120 },
  { beat: 2, bpm: 60 },
]);
const instrument = {} as AudioInstrument;

const createPlayer = (tracks: readonly MusicalSequenceTrack[], options?: MusicalSequencePlayerOptions) => {
  const mock = {
    locked: false,
    play: vi.fn((_instrument: AudioInstrument, playback: { note: number; startAt: number; volume: number }) => {
      const voice = { ended: false, noteOff: vi.fn(), pause: vi.fn(), resume: vi.fn(), stop: vi.fn(), volume: playback.volume };
      voice.stop.mockImplementation(() => {
        voice.ended = true;
      });

      return voice;
    }),
  };
  const sequence = new MusicalSequence({ tempo, tracks, length: 4 });
  const player = new MusicalSequencePlayer(
    mock as unknown as AudioSystem,
    sequence,
    tracks.map(() => ({ instrument })),
    options,
  );

  return { player, mock };
};

const advance = (seconds: number): void => {
  clock.currentTime += seconds;
  vi.advanceTimersByTime(Math.ceil(seconds * 1000));
};

describe('MusicalSequencePlayer', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    clock.currentTime = 10;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('submits both attack and release to the context clock across a tempo change', () => {
    const { player, mock } = createPlayer([{ notes: [{ beat: 1.5, duration: 1, note: 60, velocity: 0.8 }] }]);

    expect(player.play()).toBe(true);
    expect(mock.play).not.toHaveBeenCalled();
    advance(0.7);
    expect(mock.play).toHaveBeenCalledOnce();
    expect(mock.play.mock.calls[0]![1]).toMatchObject({ note: 60, noteVelocity: 0.8, late: 'skip' });
    expect(mock.play.mock.calls[0]![1].startAt).toBeCloseTo(10.77);
    expect(mock.play.mock.results[0]!.value.noteOff.mock.calls[0]![0]).toBeCloseTo(11.52);
    player.destroy();
  });

  it('pauses future and already playing voices without rebuilding their scheduled releases', () => {
    const { player, mock } = createPlayer([
      {
        notes: [
          { beat: 0, duration: 2, note: 60 },
          { beat: 0.1, duration: 1, note: 64 },
        ],
      },
    ]);
    player.play();
    advance(0.03);
    expect(mock.play).toHaveBeenCalledTimes(2);
    player.pause();
    const voices = mock.play.mock.results.map(({ value }) => value);
    expect(voices.map(({ pause }) => pause.mock.calls.length)).toEqual([1, 1]);
    const beat = player.beat;
    advance(3);
    expect(player.beat).toBe(beat);
    expect(player.resume()).toBe(true);
    expect(voices.map(({ resume }) => resume.mock.calls.length)).toEqual([1, 1]);
    expect(voices.map(({ noteOff }) => noteOff.mock.calls.length)).toEqual([1, 1]);
    expect(mock.play).toHaveBeenCalledTimes(2);
    player.destroy();
    expect(voices.map(({ stop }) => stop.mock.calls.length)).toEqual([1, 1]);
  });

  it('uses a half-open loop and clips releases at the wrap', () => {
    const { player, mock } = createPlayer(
      [
        {
          notes: [
            { beat: 1, duration: 0.25, note: 60 },
            { beat: 1.9, duration: 0.5, note: 64 },
            { beat: 2, duration: 0.5, note: 67 },
          ],
        },
      ],
      { loop: { start: 1, end: 2 } },
    );
    player.play();
    advance(0.48);
    advance(0.46);
    expect(mock.play.mock.calls.map(([, options]) => options.note)).toEqual([60, 64, 60]);
    expect(mock.play.mock.results[1]!.value.noteOff.mock.calls[0]![0]).toBeCloseTo(11.02);
    expect(mock.play.mock.calls[2]![1].startAt).toBeCloseTo(11.02);
    advance(0.12);
    expect(player.beat).toBeCloseTo(1.08);
    player.destroy();
  });

  it('schedules per-track sustain through tempo changes, seeking, and loop releases', () => {
    const { player, mock } = createPlayer(
      [
        {
          notes: [
            { beat: 1, duration: 0.5, note: 60 },
            { beat: 1.1, duration: 0.8, note: 62 },
          ],
          sustain: [
            { beat: 3, down: false },
            { beat: 1.3, down: true },
            { beat: 1.8, down: true },
          ],
        },
        { notes: [{ beat: 1, duration: 0.5, note: 64 }] },
      ],
      { loop: { start: 1, end: 2.5 } },
    );
    player.seek(1);
    expect(player.play()).toBe(true);
    expect(mock.play.mock.calls.map(([, options]) => options.note)).toEqual([60, 64, 62]);
    const releases = mock.play.mock.results.map(({ value }) => value.noteOff.mock.calls[0]![0]);
    expect(releases[0]).toBeCloseTo(11.02);
    expect(releases[1]).toBeCloseTo(10.27);
    expect(releases[2]).toBeCloseTo(11.02);
    player.destroy();
  });

  it('releases at pedal-up and rejects out-of-range controller events', () => {
    const notes = [{ beat: 0.6, duration: 0.3, note: 60 }];
    const { player, mock } = createPlayer([
      {
        notes,
        sustain: [
          { beat: 0.9, down: true },
          { beat: 2.5, down: false },
        ],
      },
    ]);
    player.seek(0.6);
    player.play();
    expect(mock.play.mock.results[0]!.value.noteOff.mock.calls[0]![0]).toBeCloseTo(11.22);
    player.destroy();
    expect(() => createPlayer([{ notes, sustain: [{ beat: -1, down: true }] }])).toThrow(RangeError);
  });

  it('releases older notes when the pedal goes up and down on the same beat', () => {
    const { player, mock } = createPlayer([
      {
        notes: [
          { beat: 1, duration: 0.5, note: 60 },
          { beat: 1.1, duration: 0.9, note: 62 },
        ],
        sustain: [
          { beat: 0, down: true },
          { beat: 2, down: false },
          { beat: 2, down: true },
          { beat: 3, down: false },
        ],
      },
    ]);
    player.seek(1);
    player.play();
    const releases = mock.play.mock.results.map(({ value }) => value.noteOff.mock.calls[0]![0]);
    expect(releases[0]).toBeCloseTo(10.52);
    expect(releases[1]).toBeCloseTo(11.52);
    player.destroy();
  });

  it('seeks from a fractional loop endpoint to the exact first attack', () => {
    const { player, mock } = createPlayer(
      [
        {
          notes: [
            { beat: 0.6, duration: 0.25, note: 60 },
            { beat: 2.2, duration: 0.25, note: 64 },
          ],
        },
      ],
      { loop: { start: 0.6, end: 2.2 } },
    );
    player.seek(2.2);
    expect(player.play()).toBe(true);
    expect(mock.play.mock.calls.map(([, options]) => options.note)).toEqual([60]);
    expect(mock.play.mock.calls[0]![1].startAt).toBeCloseTo(10.02);
    player.destroy();
  });

  it('seeks without replaying old attacks and applies track mute, solo and volume to queued voices', () => {
    const { player, mock } = createPlayer([
      {
        notes: [
          { beat: 0, duration: 1, note: 60 },
          { beat: 3, duration: 0.5, note: 64 },
        ],
      },
      {
        notes: [
          { beat: 0, duration: 1, note: 67 },
          { beat: 3, duration: 0.5, note: 69 },
        ],
      },
    ]);
    player.play();
    const voices = mock.play.mock.results.map(({ value }) => value);
    player.setTrackMute(0, true);
    expect(voices.map(({ volume }) => volume)).toEqual([0, 1]);
    player.setTrackSolo(0, true);
    player.setTrackMute(0, false);
    player.setTrackVolume(0, 0.25);
    expect(voices.map(({ volume }) => volume)).toEqual([0.25, 0]);
    player.seek(3);
    expect(voices.map(({ stop }) => stop.mock.calls.length)).toEqual([1, 1]);
    expect(mock.play.mock.calls.map(([, { note, volume }]) => [note, volume])).toEqual([
      [60, 1],
      [67, 1],
      [64, 0.25],
      [69, 0],
    ]);
    expect(player.beat).toBe(3);
    player.stop();
    expect(player.state).toBe('idle');
    expect(player.beat).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    player.destroy();
  });

  it('stops already submitted notes if the next instrument start fails', () => {
    const { player, mock } = createPlayer([
      {
        notes: [
          { beat: 0, duration: 1, note: 60 },
          { beat: 0, duration: 1, note: 67 },
        ],
      },
    ]);
    mock.play.mockImplementationOnce(mock.play.getMockImplementation()!);
    mock.play.mockImplementationOnce(() => {
      throw new Error('Sample output failed');
    });

    expect(() => player.play()).toThrow('Sample output failed');
    expect(mock.play.mock.results[0]!.value.stop).toHaveBeenCalledOnce();
    expect(player.state).toBe('idle');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('skips expired attacks after a throttled refill and leaves unlocking to the caller', () => {
    const { player, mock } = createPlayer([
      {
        notes: [
          { beat: 0, duration: 0.5, note: 60 },
          { beat: 1, duration: 0.5, note: 64 },
          { beat: 1.6, duration: 0.5, note: 67 },
        ],
      },
    ]);
    mock.locked = true;
    expect(player.play()).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    mock.locked = false;
    player.play();
    advance(0.75);
    expect(mock.play.mock.calls.map(([, { note }]) => note)).toEqual([60, 67]);
    player.destroy();
  });
});
