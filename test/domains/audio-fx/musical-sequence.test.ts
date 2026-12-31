import type { AudioInstrument, AudioSystem } from '@codexo/exojs/audio';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MusicalSequence, type MusicalSequenceTrack } from '../../../src/audio/music/MusicalSequence';
import { MusicalSequencePlayer, type MusicalSequencePlayerOptions } from '../../../src/audio/music/MusicalSequencePlayer';
import { TempoMap } from '../../../src/audio/music/TempoMap';

const clock = vi.hoisted(() => ({ currentTime: 10 }));

vi.mock('#audio/audioContext', () => ({ getAudioContext: () => clock }));

const tempo = new TempoMap([
  { beat: 0, bpm: 120 },
  { beat: 2, bpm: 60 },
]);
const instrument = {} as AudioInstrument;

const createPlayer = (tracks: readonly MusicalSequenceTrack[], options?: MusicalSequencePlayerOptions) => {
  const mock = {
    locked: false,
    play: vi.fn((_instrument: AudioInstrument, playback: { note: number; startAt: number; volume: number }) => {
      const voice = {
        ended: false,
        setExpression: vi.fn(),
        noteOff: vi.fn(),
        pause: vi.fn(),
        resume: vi.fn(),
        stop: vi.fn(),
        volume: playback.volume,
      };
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

  it('pauses and resumes owned release tails after score end without another arrangement attack', () => {
    const { player, mock } = createPlayer([{ notes: [{ beat: 0, duration: 4, note: 60 }] }]);
    player.play();
    const voice = mock.play.mock.results[0]!.value;
    advance(3.1);
    expect(player.state).toBe('ended');
    expect(player.activeVoiceCount).toBe(1);
    player.pause();
    expect(player.state).toBe('paused');
    expect(voice.pause).toHaveBeenCalledOnce();
    advance(1);
    player.resume();
    player.play();
    expect(player.state).toBe('ended');
    expect(voice.resume).toHaveBeenCalledOnce();
    expect(voice.stop).not.toHaveBeenCalled();
    expect(mock.play).toHaveBeenCalledOnce();
    expect(player.beat).toBe(4);
    player.destroy();
  });

  it('releases every owned note before propagating a failed note-end callback', () => {
    const { player, mock } = createPlayer([
      {
        notes: [
          { beat: 0, duration: 4, note: 60 },
          { beat: 0, duration: 4, note: 64 },
        ],
      },
    ]);
    player.play();
    const [first, second] = mock.play.mock.results.map(result => result.value);
    const error = new Error('Application note-end callback failed.');
    first!.stop.mockImplementation(() => {
      first!.ended = true;

      throw error;
    });
    expect(() => player.destroy()).toThrow(error);
    expect(second!.stop).toHaveBeenCalledOnce();
    expect(player.activeVoiceCount).toBe(0);
    expect(player.state).toBe('destroyed');
    expect(vi.getTimerCount()).toBe(0);
    expect(() => player.destroy()).not.toThrow();
  });

  it('keeps an ended score stationary when an owner resumes an independently routed cue tail', () => {
    const finished = vi.fn();
    const { player } = createPlayer([{ notes: [] }], { _onEnd: finished });
    player.play();
    advance(3.1);
    expect(player.state).toBe('ended');
    expect(finished).toHaveBeenCalledOnce();
    player.pause();
    expect(player.state).toBe('paused');
    advance(1);
    player.resume();
    player.play();
    expect(player.state).toBe('ended');
    expect(player.beat).toBe(4);
    expect(finished).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
    player.destroy();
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

describe('native timeline scheduling evolution', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    clock.currentTime = 10;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('schedules a dense 512-note window and reports capacity exhaustion instead of omitting attacks', () => {
    const notes = Array.from({ length: 512 }, (_, index) => ({ beat: 0, duration: 1, note: index % 128 }));
    const full = createPlayer([{ notes }]);
    full.player.play();
    expect(full.mock.play).toHaveBeenCalledTimes(512);
    full.player.destroy();
    const bounded = createPlayer([{ notes }], { maxEventsPerRefill: 32 });
    expect(() => bounded.player.play()).toThrow('maxEventsPerRefill');
    expect(bounded.mock.play.mock.results.every(({ value }) => value.ended)).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('offers explicit retrigger seeking without pretending to reconstruct an old sample envelope', () => {
    const { player, mock } = createPlayer([
      {
        notes: [
          { beat: 0, duration: 3, note: 60 },
          { beat: 2, duration: 1, note: 67 },
        ],
      },
    ]);
    player.seek(1, 'retrigger');
    player.play();
    expect(mock.play.mock.calls.map(([, options]) => options.note)).toEqual([60]);
    expect(mock.play.mock.calls[0]![1].startAt).toBeCloseTo(10.02);
    expect(mock.play.mock.results[0]!.value.noteOff.mock.calls[0]![0]).toBeCloseTo(11.52);
    player.destroy();
  });

  it('preserves sounding notes while replacing only future attacks', () => {
    const { player, mock } = createPlayer([
      {
        notes: [
          { beat: 0, duration: 4, note: 60 },
          { beat: 0.1, duration: 1, note: 62 },
        ],
      },
    ]);
    player.play();
    const [sounding, queued] = mock.play.mock.results.map(({ value }) => value);
    clock.currentTime = 10.03;
    player.update(
      new MusicalSequence({
        tempo,
        length: 4,
        tracks: [
          {
            notes: [
              { beat: 0, duration: 4, note: 60 },
              { beat: 0.12, duration: 1, note: 64 },
            ],
          },
        ],
      }),
      [{ instrument }],
    );
    expect(sounding.stop).not.toHaveBeenCalled();
    expect(queued.stop).toHaveBeenCalledOnce();
    expect(mock.play.mock.calls.map(([, options]) => options.note)).toEqual([60, 62, 64]);
    expect(mock.play.mock.calls[2]![1].startAt).toBeCloseTo(10.08);
    player.destroy();
  });

  it('keeps pitch separate from playback rate and replaces a still-future release deadline', () => {
    const { player, mock } = createPlayer([
      {
        notes: [
          { beat: 0, duration: 4, note: 60 },
          { beat: 2, duration: 1, note: 67 },
        ],
      },
    ]);
    player.play();
    clock.currentTime = 10.52;
    const before = player.beat;
    const sounding = mock.play.mock.results[0]!.value;
    player.playbackRate = 2;
    expect(player.beat).toBeCloseTo(before);
    expect(sounding.stop).not.toHaveBeenCalled();
    expect(sounding.noteOff.mock.calls.at(-1)![0]).toBeCloseTo(11.77);
    advance(0.25);
    expect(mock.play.mock.calls[1]![1].startAt).toBeCloseTo(10.77);
    expect(mock.play.mock.calls[1]![1]).not.toHaveProperty('playbackRate');
    player.destroy();
  });

  it('preserves beat and output mapping across a tempo replacement', () => {
    const { player, mock } = createPlayer([{ notes: [{ beat: 0, duration: 4, note: 60 }] }]);
    player.play();
    clock.currentTime = 10.52;
    const old = player.quantize({ division: 'beat' });
    player.setTempo(new TempoMap([{ beat: 0, bpm: 60 }]));
    expect(player.beat).toBeCloseTo(1);
    expect(mock.play.mock.results[0]!.value.noteOff.mock.calls.at(-1)![0]).toBeCloseTo(13.52);
    expect(player.isCurrent(old)).toBe(false);
    const next = player.quantize({ division: 'beat' });
    expect(next.contextTime).toBeCloseTo(11.52);
    expect(next.beat).toBe(2);
    player.destroy();
  });

  it('retains the pause delay of queued voices when the resumed transport changes rate', () => {
    const { player, mock } = createPlayer([
      {
        notes: [
          { beat: 0, duration: 4, note: 60 },
          { beat: 0.1, duration: 1, note: 62 },
        ],
      },
    ]);
    player.play();
    clock.currentTime = 10.03;
    player.pause();
    clock.currentTime = 12.03;
    player.resume();
    const queued = mock.play.mock.results[1]!.value;
    player.playbackRate = 2;
    expect(queued.stop).toHaveBeenCalledOnce();
    expect(mock.play.mock.calls.filter(([, options]) => options.note === 62)).toHaveLength(2);
    expect(mock.play.mock.calls.at(-1)![1].startAt).toBeCloseTo(12.05);
    player.destroy();
  });

  it('rejects boundaries after a non-looping arrangement while allowing its exact endpoint', () => {
    const { player } = createPlayer([{ notes: [{ beat: 0, duration: 4, note: 60 }] }]);
    player.play();
    const endpoint = player.quantize({ division: 'beat', after: 13, lead: 0 });
    expect(endpoint.beat).toBe(4);
    expect(endpoint.contextTime).toBeCloseTo(13.02);
    expect(player.quantize({ division: 'beat', after: endpoint.contextTime, lead: 0 })).toEqual(endpoint);
    expect(() => player.quantize({ division: 'beat', after: endpoint.contextTime + 0.001, lead: 0 })).toThrow('No requested boundary');
    expect(() => player.quantize({ division: 'bar', after: 20 })).toThrow('No requested boundary');
    player.destroy();
  });

  it('quantizes a fractional loop without labelling the loop start as a bar', () => {
    const { player } = createPlayer([{ notes: [] }], { loop: { start: 0.6, end: 2.2 } });
    player.play();
    clock.currentTime = 11.19;
    const boundary = player.quantize({ division: 1, lead: 0 });
    expect(boundary.beat).toBe(1);
    expect(boundary.absoluteBeat).toBe(2.6);
    expect(boundary.contextTime).toBeCloseTo(11.42);
    expect(() => player.quantize({ division: 'bar' })).toThrow('no boundary');
    player.destroy();
  });

  it('produces allocation-free authoritative snapshots and expires boundaries on pause', () => {
    const { player } = createPlayer([{ notes: [] }], { loop: { start: 0, end: 4 } });
    player.play();
    const result = player.read();
    expect(player.read(result, 10.27)).toBe(result);
    expect(result.authority).toBe('authored');
    expect(result.beatPhase).toBeCloseTo(0.5);
    const boundary = player.quantize({ division: 0.5 });
    expect(player.isCurrent(boundary)).toBe(true);
    player.pause();
    expect(player.isCurrent(boundary)).toBe(false);
    player.destroy();
  });

  it('schedules quantized native gain ramps across tempo changes and preserves pause timing', () => {
    const applyMix = vi.fn();
    const { player } = createPlayer([{ notes: [] }, { notes: [] }], { loop: { start: 0, end: 4 }, _applyMix: applyMix });
    player.play();
    const boundary = player.setTrackVolume(1, 0, { division: 'beat', fadeBeats: 2 });
    expect(boundary!.contextTime).toBeCloseTo(10.02);
    const points = applyMix.mock.calls.filter(([track]) => track === 1).at(-1)![1];
    expect(points.at(-1)).toMatchObject({ value: 0, linear: true });
    expect(points.at(-1).time).toBeCloseTo(11.02);
    clock.currentTime = 10.27;
    player.pause();
    const frozen = applyMix.mock.calls.filter(([track]) => track === 1).at(-1)![1];
    expect(frozen).toHaveLength(1);
    expect(frozen[0].value).toBeCloseTo(0.75);
    clock.currentTime = 12.27;
    player.resume();
    const shifted = applyMix.mock.calls.filter(([track]) => track === 1).at(-1)![1];
    expect(shifted.at(-1).time).toBeCloseTo(13.02);
    player.destroy();
  });

  it('retimes a paused gate and removes queued attacks even after a long wall-clock pause', () => {
    const { player, mock } = createPlayer([
      {
        notes: [
          { beat: 0, duration: 4, note: 60 },
          { beat: 0.1, duration: 1, note: 64 },
        ],
      },
    ]);
    player.play();
    clock.currentTime = 10.03;
    player.pause();
    clock.currentTime = 13.03;
    player.setTempo(new TempoMap([{ beat: 0, bpm: 60 }]));
    expect(player.beat).toBeCloseTo(0.02);
    expect(mock.play.mock.results[1]!.value.stop).toHaveBeenCalledOnce();
    const held = mock.play.mock.results[0]!.value;
    expect(held.noteOff.mock.calls.at(-1)![0]).toBeCloseTo(17.01);
    clock.currentTime = 14.03;
    player.resume();
    expect(mock.play.mock.calls.at(-1)![1].startAt).toBeCloseTo(14.11);
    player.playbackRate = 2;
    expect(held.noteOff.mock.calls.at(-1)![0]).toBeCloseTo(16.02);
    player.destroy();
  });

  it('validates future edits before canceling pending native attacks and can disable looping', () => {
    const { player, mock } = createPlayer(
      [
        {
          notes: [
            { beat: 0, duration: 4, note: 60 },
            { beat: 0.1, duration: 1, note: 64 },
          ],
        },
      ],
      { loop: { start: 0, end: 4 } },
    );
    player.play();
    clock.currentTime = 10.03;
    const pending = mock.play.mock.results[1]!.value;
    const invalid = new MusicalSequence({ tempo, length: 1, tracks: [{ notes: [] }] });
    expect(() => player.update(invalid, [{ instrument }])).toThrow('Loop bounds');
    expect(pending.stop).not.toHaveBeenCalled();
    expect(player.state).toBe('playing');
    player.update(player.sequence, [{ instrument }], null);
    advance(4);
    expect(player.state).toBe('ended');
    player.destroy();
  });

  it('interpolates control state in audio seconds at attacks inside overlapping ramps', () => {
    const { player, mock } = createPlayer([
      {
        notes: [{ beat: 1.5, duration: 1, note: 60 }],
        controls: [
          { beat: 0, expression: 0, transition: 4 },
          { beat: 1, expression: 1, transition: 1 },
        ],
      },
    ]);
    player.seek(1.5);
    player.play();
    const expression = mock.play.mock.results[0]!.value.setExpression;
    expect(expression.mock.calls[0]![0].expression).toBeCloseTo(11 / 12);
    expect(expression.mock.calls[0]!.slice(1)).toEqual([10.02, 0]);
    expect(expression.mock.calls[1]![0]).toEqual({ expression: 1 });
    expect(expression.mock.calls[1]![2]).toBeCloseTo(0.25);
    player.destroy();
  });

  it('matches native ratio interpolation for pitch bend and restarts its remaining ramp after a tempo edit', () => {
    const { player, mock } = createPlayer([
      { notes: [{ beat: 1, duration: 3, note: 60 }], controls: [{ beat: 0, pitchBend: 12, transition: 2 }] },
    ]);
    player.seek(1);
    player.play();
    const expression = mock.play.mock.results[0]!.value.setExpression;
    expect(expression.mock.calls[0]![0].pitchBend).toBeCloseTo(12 * Math.log2(1.5));
    expect(expression.mock.calls[1]![2]).toBeCloseTo(0.5);
    clock.currentTime = 10.27;
    player.setTempo(new TempoMap([{ beat: 0, bpm: 60 }]));
    expect(expression.mock.calls.at(-2)![0].pitchBend).toBeCloseTo(12 * Math.log2(1.75));
    expect(expression.mock.calls.at(-1)![2]).toBeCloseTo(0.5);
    player.destroy();
  });

  it('keeps ordinary notes free of unused expression automation and bounds dense control delivery', () => {
    const plain = createPlayer([{ notes: [{ beat: 0, duration: 4, note: 60 }] }]);
    plain.player.play();
    expect(plain.mock.play.mock.results[0]!.value.setExpression).not.toHaveBeenCalled();
    plain.player.destroy();
    const dense = createPlayer(
      [
        {
          notes: [{ beat: 0, duration: 4, note: 60 }],
          controls: Array.from({ length: 40 }, (_, index) => ({ beat: 0.01 + index * 0.001, expression: index % 2 })),
        },
      ],
      { maxEventsPerRefill: 32 },
    );
    expect(() => dense.player.play()).toThrow('expression automation');
    expect(dense.mock.play.mock.results[0]!.value.ended).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('applies immediate mix edits during a fade and prunes superseded transitions', () => {
    const applyMix = vi.fn();
    const { player } = createPlayer([{ notes: [] }], { loop: { start: 0, end: 4 }, _applyMix: applyMix });
    player.play();
    player.setTrackVolume(0, 0, { fadeBeats: 4 });
    clock.currentTime = 10.27;
    player.setTrackVolume(0, 0.4);
    expect(applyMix.mock.calls.at(-1)![1][0].value).toBeCloseTo(0.4);

    for (let index = 0; index < 300; index++) {
      clock.currentTime += 0.0001;
      player.setTrackVolume(0, index % 2, { fadeBeats: 1 });
    }

    player.pause();
    player.setTrackVolume(0, 0.25);
    expect(applyMix.mock.calls.at(-1)![1][0].value).toBeCloseTo(0.25);
    player.destroy();
  });

  it('preserves a pending start boundary when changing tempo or pausing before the first attack', () => {
    const { player, mock } = createPlayer([{ notes: [{ beat: 0, duration: 4, note: 60 }] }], { startAt: 11 });
    player.play();
    player.setTempo(new TempoMap([{ beat: 0, bpm: 60 }]));
    expect(mock.play.mock.calls.at(-1)![1].startAt).toBe(11);
    expect(mock.play.mock.results[0]!.value.ended).toBe(true);
    clock.currentTime = 10.25;
    player.pause();
    clock.currentTime = 12.25;
    player.resume();
    const beatZero = player.quantize({ division: 1, lead: 0 });
    expect(beatZero.beat).toBe(0);
    expect(beatZero.contextTime).toBe(13);
    player.playbackRate = 2;
    expect(mock.play.mock.calls.at(-1)![1].startAt).toBe(13);
    player.destroy();
  });

  it('keeps runtime mute, volume and quantized transitions when authored note events change', () => {
    const applyMix = vi.fn();
    const { player } = createPlayer(
      [
        { id: 'lead', notes: [] },
        { id: 'bed', notes: [] },
      ],
      { loop: { start: 0, end: 4 }, _applyMix: applyMix },
    );
    player.play();
    clock.currentTime = 10.03;
    player.setTrackMute(0, true);
    player.setTrackVolume(1, 0.25);
    player.setTrackMute(0, false, { division: 1, fadeBeats: 1 });
    const edited = new MusicalSequence({
      tempo,
      length: 4,
      tracks: [
        { id: 'lead', notes: [{ beat: 3, duration: 0.5, note: 60 }] },
        { id: 'bed', notes: [] },
      ],
    });
    player.update(edited, [{ instrument }, { instrument }]);
    const first = applyMix.mock.calls.filter(([track]) => track === 0).at(-1)![1];
    expect(first[0].value).toBe(0);
    expect(first.at(-1)).toMatchObject({ time: 11.02, value: 1, linear: true });
    expect(applyMix.mock.calls.filter(([track]) => track === 1).at(-1)![1][0].value).toBe(0.25);
    clock.currentTime = 10.62;
    player.update(edited, [{ instrument }, { instrument }]);
    expect(applyMix.mock.calls.filter(([track]) => track === 0).at(-1)![1][0].value).toBeCloseTo(0.2);
    player.update(new MusicalSequence({ tempo, length: 4, tracks: [{ id: 'bed', notes: [] }] }), [{ instrument }]);
    expect(applyMix.mock.calls.at(-1)![1][0].value).toBe(0.25);
    player.destroy();
  });

  it('keeps runtime tempo through note edits and adopts an explicit authored tempo replacement', () => {
    const { player } = createPlayer([{ notes: [{ beat: 0, duration: 4, note: 60 }] }]);
    player.play();
    clock.currentTime = 10.52;
    player.setTempo(new TempoMap([{ beat: 0, bpm: 90 }]));
    const edited = new MusicalSequence({ tempo, length: 4, tracks: [{ notes: [{ beat: 3, duration: 0.5, note: 64 }] }] });
    player.update(edited, [{ instrument }]);
    expect(player.read().bpm).toBe(90);
    expect(player.beat).toBeCloseTo(1);
    player.update(new MusicalSequence({ tempo: new TempoMap([{ beat: 0, bpm: 60 }]), length: 4, tracks: edited.tracks }), [{ instrument }]);
    expect(player.read().bpm).toBe(60);
    expect(player.beat).toBeCloseTo(1);
    player.destroy();
  });

  it('keeps adaptive gain continuous when future tempo changes halfway through a fade', () => {
    const applyMix = vi.fn();
    const { player } = createPlayer([{ notes: [] }], { _applyMix: applyMix });
    player.play();
    player.setTrackVolume(0, 0, { fadeBeats: 4 });
    clock.currentTime = 10.52;
    player.setTempo(
      new TempoMap([
        { beat: 0, bpm: 120 },
        { beat: 1, bpm: 60 },
      ]),
    );
    expect(applyMix.mock.calls.at(-1)![1][0].value).toBeCloseTo(5 / 6);
    expect(applyMix.mock.calls.at(-1)![1].at(-1).time).toBeCloseTo(13.52);
    clock.currentTime = 11.52;
    player.setTempo(
      new TempoMap([
        { beat: 0, bpm: 120 },
        { beat: 1, bpm: 60 },
        { beat: 2, bpm: 90 },
      ]),
    );
    expect(applyMix.mock.calls.at(-1)![1][0].value).toBeCloseTo(5 / 9);
    expect(applyMix.mock.calls.at(-1)![1].at(-1).time).toBeCloseTo(11.52 + 4 / 3);
    player.destroy();
  });

  it('keeps channel expression continuous through repeated future-only tempo edits', () => {
    const { player, mock } = createPlayer([
      { notes: [{ beat: 0, duration: 4, note: 60 }], controls: [{ beat: 0, expression: 0, transition: 4 }] },
    ]);
    player.play();
    const expression = mock.play.mock.results[0]!.value.setExpression;
    clock.currentTime = 10.52;
    player.setTempo(
      new TempoMap([
        { beat: 0, bpm: 120 },
        { beat: 1, bpm: 60 },
      ]),
    );
    expect(expression.mock.calls.at(-2)![0].expression).toBeCloseTo(5 / 6);
    expect(expression.mock.calls.at(-1)![2]).toBeCloseTo(3);
    clock.currentTime = 11.52;
    player.setTempo(
      new TempoMap([
        { beat: 0, bpm: 120 },
        { beat: 1, bpm: 60 },
        { beat: 2, bpm: 90 },
      ]),
    );
    expect(expression.mock.calls.at(-2)![0].expression).toBeCloseTo(5 / 9);
    expect(expression.mock.calls.at(-1)![2]).toBeCloseTo(4 / 3);
    player.destroy();
  });

  it('lets newly entering notes share the anchored expression of notes already held during a tempo edit', () => {
    const { player, mock } = createPlayer([
      {
        notes: [
          { beat: 0, duration: 4, note: 60 },
          { beat: 2, duration: 1, note: 64 },
        ],
        controls: [{ beat: 0, expression: 0, transition: 4 }],
      },
    ]);
    player.play();
    clock.currentTime = 10.52;
    player.setTempo(
      new TempoMap([
        { beat: 0, bpm: 120 },
        { beat: 1, bpm: 60 },
      ]),
    );
    advance(0.95);
    const entering = mock.play.mock.results.at(-1)!.value;
    expect(mock.play.mock.calls.at(-1)![1].note).toBe(64);
    expect(entering.setExpression.mock.calls[0]![0].expression).toBeCloseTo(5 / 9);
    player.destroy();
  });

  it('preserves independent track fades during unrelated immediate mix edits', () => {
    const applyMix = vi.fn();
    const { player } = createPlayer([{ notes: [] }, { notes: [] }], { _applyMix: applyMix });
    player.play();
    player.setTrackVolume(0, 0, { fadeBeats: 4 });
    clock.currentTime = 10.52;
    player.setTrackVolume(1, 0.5);
    const fade = applyMix.mock.calls.filter(([track]) => track === 0).at(-1)![1];
    expect(fade[0].value).toBeCloseTo(5 / 6);
    expect(fade.at(-1)).toMatchObject({ time: 13.02, value: 0, linear: true });

    for (let index = 0; index < 300; index++) {
      clock.currentTime += 0.0001;
      player.setTrackVolume(1, index % 2, { fadeBeats: 0.1 });
    }

    expect(
      applyMix.mock.calls
        .filter(([track]) => track === 0)
        .at(-1)![1]
        .at(-1),
    ).toMatchObject({ time: 13.02, value: 0, linear: true });
    player.destroy();
  });
});
