import { getAudioContext } from '#audio/audioContext';
import { AudioSystem } from '#audio/AudioSystem';
import { NoopVoice } from '#audio/NoopVoice';
import { Sound, type SoundPlayOptions, SoundPoolStrategy } from '#audio/Sound';
import type { SoundVoice } from '#audio/SoundVoice';

const systems: AudioSystem[] = [];
const sounds: Sound[] = [];
const sources: AudioBufferSourceNode[] = [];

const at = (seconds: number): void => {
  (getAudioContext() as unknown as { currentTime: number }).currentTime = seconds;
};

const fixture = (duration = 10) => {
  const system = new AudioSystem();
  const sound = new Sound({ duration } as AudioBuffer);
  systems.push(system);
  sounds.push(sound);

  return { system, sound, play: (options: SoundPlayOptions = {}): SoundVoice => system.play(sound, options) as SoundVoice };
};

beforeEach(() => {
  const context = getAudioContext();
  (context as unknown as { sampleRate: number }).sampleRate = 48000;
  (context as unknown as { state: AudioContextState }).state = 'running';
  at(0);
  const create = context.createBufferSource.bind(context);

  vi.spyOn(context, 'createBufferSource').mockImplementation(() => {
    const source = create();
    vi.spyOn(source, 'start');
    vi.spyOn(source, 'stop');
    sources.push(source);

    return source;
  });
});

afterEach(() => {
  for (const sound of sounds.splice(0)) {
    sound.destroy();
  }

  for (const system of systems.splice(0)) {
    system.destroy();
  }

  sources.length = 0;
  vi.restoreAllMocks();
  at(0);
  (getAudioContext() as unknown as { sampleRate: number }).sampleRate = 44100;
  (getAudioContext() as unknown as { state: AudioContextState }).state = 'running';
});

describe('decoded Sound audio-clock scheduling', () => {
  test('keeps omitted deadlines immediate and source-relative', () => {
    at(3);
    const { play } = fixture();
    const voice = play({ time: 0.25 });
    expect(sources[0]!.start).toHaveBeenCalledWith(0, 0.25, 9.75);
    at(3.125);
    expect(voice.time).toBeCloseTo(0.375, 12);
  });

  test('starts at the absolute deadline without counting the wait as source playback', () => {
    at(1);
    const { play } = fixture();
    const voice = play({ startAt: 5, time: 0.25 });
    expect(sources[0]!.start).toHaveBeenCalledWith(5, 0.25, 9.75);
    at(4.9);
    expect(voice.time).toBe(0.25);
    expect(voice.ended).toBe(false);
    at(5);
    expect(voice.time).toBe(0.25);
    at(5.125);
    expect(voice.time).toBeCloseTo(0.375, 12);
  });

  test('keeps a sprite offset and clip window separate from its context deadline', () => {
    const { system, sound } = fixture();
    sound.setSprites({ hit: { start: 2, end: 3 } });
    const voice = system.play(sound.sprite('hit'), { startAt: 5, time: 0.25 }) as SoundVoice;
    expect(sources[0]!.start).toHaveBeenCalledWith(5, 2.25, 0.75);
    expect(sources[0]!.loopStart).toBe(2);
    expect(sources[0]!.loopEnd).toBe(3);
    at(4);
    expect(voice.time).toBe(0.25);
    at(5.2);
    expect(voice.time).toBeCloseTo(0.45, 12);
  });

  test('starts a late request at its requested offset without seeking ahead', () => {
    at(3);
    const { play } = fixture();
    const voice = play({ startAt: 2, time: 0.5 });
    expect(voice.ended).toBe(false);
    expect(voice.time).toBe(0.5);
    expect(vi.mocked(sources[0]!.start).mock.calls[0]![0]).toBeLessThanOrEqual(3);
    at(3.125);
    expect(voice.time).toBeCloseTo(0.625, 12);
  });

  test.each([false, true])('skips a late request without evicting a live pool member (replace=%s)', replace => {
    const { system, sound, play } = fixture();
    sound.poolSize = 1;
    const existing = play();
    at(3);
    const skipped = system.play(sound, { startAt: 2, late: 'skip', replace });
    expect(skipped).toBeInstanceOf(NoopVoice);
    expect(skipped.ended).toBe(true);
    expect(existing.ended).toBe(false);
    expect(sources).toHaveLength(1);
  });

  test('allows a deadline equal to currentTime under the skip policy', () => {
    at(5);
    const { play } = fixture();
    expect(play({ startAt: 5, late: 'skip' }).ended).toBe(false);
    expect(sources[0]!.start).toHaveBeenCalledWith(5, 0, 10);
  });

  test.each([false, true])('rechecks lateness after an eviction callback advances the clock (replace=%s)', replace => {
    const { sound, system, play } = fixture();
    sound.poolSize = 1;
    const existing = play();
    existing.onEnd.add(() => at(6));
    at(1);
    const skipped = system.play(sound, { startAt: 5, late: 'skip', replace });
    expect(skipped.ended).toBe(true);
    expect(existing.ended).toBe(true);
    expect(sources).toHaveLength(1);
  });

  test('does not make the skip policy invent a deadline when none was supplied', () => {
    at(5);
    const { play } = fixture();
    expect(play({ late: 'skip' }).ended).toBe(false);
    expect(sources[0]!.start).toHaveBeenCalledWith(0, 0, 10);
  });

  test.each([-1, NaN, Infinity, -Infinity])('rejects deadline %s before replacing or allocating a voice', startAt => {
    const { play } = fixture();
    const existing = play();
    expect(() => play({ startAt, replace: true })).toThrow(RangeError);
    expect(existing.ended).toBe(false);
    expect(sources).toHaveLength(1);
  });

  test.each(['pause', 'hold'] as const)('freezes the remaining delay on pre-onset %s', operation => {
    at(1);
    const { play } = fixture();
    const voice = play({ startAt: 5, time: 0.25 });
    at(2);

    if (operation === 'pause') {
      voice.pause();
    } else {
      voice._setHeld(true);
    }

    expect(voice.ended).toBe(false);
    expect(voice.time).toBe(0.25);
    at(10);
    expect(voice.time).toBe(0.25);

    if (operation === 'pause') {
      voice.resume();
    } else {
      voice._setHeld(false);
    }

    expect(sources).toHaveLength(2);
    expect(sources[1]!.start).toHaveBeenCalledWith(13, 0.25, 9.75);
    at(12.9);
    expect(voice.time).toBe(0.25);
    at(13.125);
    expect(voice.time).toBeCloseTo(0.375, 12);
  });

  test('keeps one frozen delay across caller pause and owner hold', () => {
    const { play } = fixture();
    const voice = play({ startAt: 5 });
    at(2);
    voice._setHeld(true);
    at(4);
    voice.pause();
    at(10);
    voice.resume();
    expect(voice.paused).toBe(false);
    expect(sources).toHaveLength(1);
    at(14);
    voice._setHeld(false);
    expect(sources[1]!.start).toHaveBeenCalledWith(17, 0, 10);
  });

  test.each(['seek', 'time', 'loop'] as const)('retains the absolute deadline when %s replaces a waiting source', mutation => {
    const { play } = fixture();
    const voice = play({ startAt: 5, time: 0.25 });
    at(2);

    if (mutation === 'seek') {
      voice.seek(0.5);
    } else if (mutation === 'time') {
      voice.time = 0.5;
    } else {
      voice.loop = true;
    }

    const offset = mutation === 'loop' ? 0.25 : 0.5;
    expect(sources).toHaveLength(2);
    const args = vi.mocked(sources[1]!.start).mock.calls[0]!;
    expect(args[0]).toBe(5);
    expect(args[1]).toBe(offset);
    at(4.9);
    expect(voice.time).toBe(offset);
    expect(voice.ended).toBe(false);
  });

  test.each(['pause', 'hold'] as const)('buffers seek and loop edits during pre-onset %s without starting a source', operation => {
    const { play } = fixture();
    const voice = play({ startAt: 5 });
    at(2);

    if (operation === 'pause') {
      voice.pause();
    } else {
      voice._setHeld(true);
    }

    at(8);
    voice.seek(1);
    voice.time = 2;
    voice.loop = true;
    expect(sources).toHaveLength(1);
    expect(voice.time).toBe(2);
    expect(voice.paused).toBe(operation === 'pause');
    at(10);

    if (operation === 'pause') {
      voice.resume();
    } else {
      voice._setHeld(false);
    }

    expect(sources[1]!.start).toHaveBeenCalledWith(13, 2);
  });

  test('keeps an empty clip-end seek waiting until onset instead of treating it as already played', () => {
    const { play } = fixture(1);
    const voice = play({ startAt: 5 });
    at(2);
    voice.seek(1);
    voice.pause();
    expect(voice.ended).toBe(false);
    expect(voice.paused).toBe(true);
    at(10);
    voice.resume();
    expect(sources[2]!.start).toHaveBeenCalledWith(13, 1, 0);
  });

  test('keeps source replacement immediate once the original deadline has begun', () => {
    const { play } = fixture();
    const voice = play({ startAt: 5 });
    at(5.5);
    voice.seek(2);
    expect(sources[1]!.start).toHaveBeenCalledWith(0, 2, 8);
    at(5.625);
    expect(voice.time).toBeCloseTo(2.125, 12);
  });

  test('ignores an obsolete onended callback after pre-onset replacement', () => {
    const { play } = fixture();
    const voice = play({ startAt: 5 });
    const retired = sources[0]!;
    const staleEnd = retired.onended!;
    const ended = vi.fn();
    voice.onEnd.add(ended);
    at(2);
    voice.seek(1);
    staleEnd.call(retired, new Event('ended'));
    expect(voice.ended).toBe(false);
    expect(ended).not.toHaveBeenCalled();
    at(5.125);
    expect(voice.time).toBeCloseTo(1.125, 12);
  });

  test('stops a future voice terminally before onset', () => {
    const { play } = fixture();
    const voice = play({ startAt: 5 });
    const source = sources[0]!;
    const staleEnd = source.onended!;
    const ended = vi.fn();
    voice.onEnd.add(ended);
    at(2);
    voice.stop();
    voice.resume();
    voice._setHeld(false);
    staleEnd.call(source, new Event('ended'));
    expect(voice.ended).toBe(true);
    expect(ended).toHaveBeenCalledTimes(1);
    expect(sources).toHaveLength(1);
    expect(source.stop).toHaveBeenCalled();
  });

  test('destroying the sound cancels every scheduled native source', () => {
    const { sound, play } = fixture();
    const first = play({ startAt: 5 });
    const second = play({ startAt: 6 });
    sound.destroy();
    at(10);
    first.resume();
    second.resume();
    expect(first.ended).toBe(true);
    expect(second.ended).toBe(true);
    expect(sources).toHaveLength(2);
    expect(sources[0]!.stop).toHaveBeenCalledTimes(1);
    expect(sources[1]!.stop).toHaveBeenCalledTimes(1);
  });

  test('keeps all pre-onset source replacements in one pool slot', () => {
    const { sound, play } = fixture();
    sound.poolSize = 2;
    const first = play({ startAt: 5 });
    first.seek(1);
    first.loop = true;
    first.loop = false;
    const second = play({ startAt: 6 });
    expect(first.ended).toBe(false);
    expect(second.ended).toBe(false);
    play({ startAt: 7 });
    expect(first.ended).toBe(true);
    expect(second.ended).toBe(false);
  });

  test('includes scheduled silence when choosing the voice nearest its natural end', () => {
    const { sound, play } = fixture(2);
    sound.poolSize = 2;
    sound.poolStrategy = SoundPoolStrategy.LeastRecentlyUsed;
    const future = play({ startAt: 10 });
    at(1);
    const immediate = play();
    play({ startAt: 20 });
    expect(future.ended).toBe(false);
    expect(immediate.ended).toBe(true);
  });

  test('begins rate and detune smoothing with the first source render quantum', () => {
    const { play } = fixture();
    const voice = play({ startAt: 0.8 });
    at(0.1);
    voice.playbackRate = 4;
    at(0.2);
    voice.detune = 1200;
    at(0.7);
    expect(voice.time).toBe(0);
    at(0.9);
    expect(voice.time).toBeCloseTo(0.7000226903638443, 10);
    expect(sources[0]!.playbackRate.setTargetAtTime).toHaveBeenLastCalledWith(4, expect.closeTo(0.8, 14), 0.01);
    expect(sources[0]!.detune.setTargetAtTime).toHaveBeenLastCalledWith(1200, expect.closeTo(0.8, 14), 0.01);
  });

  test('begins native Doppler smoothing with the first source render quantum', () => {
    const { system, play } = fixture();
    const voice = play({ startAt: 0.8 });
    system.spatial.dopplerFactor = 1;
    system.spatial.speedOfSound = 100;
    voice.position = { x: 100, y: 0 };
    voice.velocity = { x: -100, y: 0 };
    at(0.1);
    voice._tickSpatial();
    at(0.7);
    expect(voice.time).toBe(0);
    at(0.9);
    expect(voice.time).toBeCloseTo(0.1886079993247986, 10);
    expect(sources[0]!.playbackRate.setTargetAtTime).toHaveBeenLastCalledWith(2, expect.closeTo(0.8, 14), 0.01);
    expect(voice.playbackRate).toBe(1);
  });

  test('replaces pre-onset rate targets without evolving a silent source', () => {
    const { play } = fixture();
    const voice = play({ startAt: 4096 / 48000, time: 0.25 });
    at(1024 / 48000);
    voice.playbackRate = 4;
    at(2048 / 48000);
    voice.playbackRate = 2;
    at(3072 / 48000);
    expect(voice.time).toBe(0.25);
    at(5120 / 48000);
    // Eight k-rate blocks of the final 1 -> 2 curve, beginning at frame 4096.
    expect(voice.time).toBeCloseTo(0.2826234951019287, 10);
    expect(sources[0]!.playbackRate.setTargetAtTime).toHaveBeenLastCalledWith(2, 4096 / 48000, 0.01);
  });

  test('samples a pre-onset target at the beginning of a partially audible quantum', () => {
    const { play } = fixture();
    const voice = play({ startAt: 0.125 });
    at(1024 / 48000);
    voice.playbackRate = 2;
    at(0.124);
    expect(voice.time).toBe(0);
    at(0.125 + (8 * 128) / 48000);
    expect(voice.time).toBeCloseTo(0.03468046418825787, 10);
    expect(sources[0]!.playbackRate.setTargetAtTime).toHaveBeenLastCalledWith(2, 5888 / 48000, 0.01);
  });

  test('includes frozen delay when predicting a paused future source end', () => {
    const { play } = fixture(2);
    const voice = play({ startAt: 5, playbackRate: 2, time: 0.5 });
    at(2);
    expect(voice._remainingTime).toBeCloseTo(3.75, 12);
    voice.pause();
    at(10);
    expect(voice._remainingTime).toBeCloseTo(3.75, 12);
    voice.playbackRate = 1;
    expect(voice._remainingTime).toBeCloseTo(4.5, 12);
    voice.resume();
    expect(voice._remainingTime).toBeCloseTo(4.5, 12);
  });

  test('retains the unsampled rate ramp when predicting a far-future source end', () => {
    const { play } = fixture(1);
    const voice = play({ startAt: 10 });
    voice.playbackRate = 20;

    expect(voice._remainingTime).toBeCloseTo(10.06079797733298, 10);
    at(5);
    expect(voice.time).toBe(0);
    expect(voice._remainingTime).toBeCloseTo(5.06079797733298, 10);
    at(10);
    expect(voice._remainingTime).toBeCloseTo(0.06079797733298, 10);
  });
});
