import { getAudioContext, onAudioContextReady } from '#audio/audioContext';
import { AudioSystem } from '#audio/AudioSystem';
import type { Loopable, Pausable, Seekable, Voice } from '#audio/Playable';
import { Sound } from '#audio/Sound';
import type { Application } from '#core/Application';
import { SceneAudio } from '#core/scene/SceneAudio';
import { SceneAvailability } from '#core/scene/SceneAvailability';
import { SceneState } from '#core/scene/SceneState';
import { Time } from '#core/units';

const contexts: Array<{ audio: SceneAudio; system: AudioSystem; sound: Sound }> = [];
const sources: AudioBufferSourceNode[] = [];

const at = (seconds: number): void => {
  (getAudioContext() as unknown as { currentTime: number }).currentTime = seconds;
};

const lock = (state: AudioContextState): void => {
  (getAudioContext() as unknown as { state: AudioContextState }).state = state;
};

const capable = (voice: Voice): Voice & Seekable & Pausable & Loopable => {
  expect('seek' in voice).toBe(true);

  return voice as Voice & Seekable & Pausable & Loopable;
};

/** Native scene audio and playback; only the scope's state inputs are driven by the fixture. */
const fixture = (initial: SceneState = SceneState.Preparing) => {
  const system = new AudioSystem();
  const sound = new Sound({ duration: 10 } as AudioBuffer);
  let state = initial;
  let paused = false;
  const audio = new SceneAudio(
    { audio: system } as unknown as Application,
    () => state,
    () => paused,
  );
  contexts.push({ audio, system, sound });

  return {
    system,
    sound,
    audio,
    setState(next: SceneState): void {
      state = next;
      audio._sync();
    },
    setPaused(next: boolean): void {
      paused = next;
      audio._sync();
    },
    activate(): void {
      state = SceneState.Active;
      audio._flushPending();
      audio._sync();
    },
  };
};

beforeEach(() => {
  at(0);
  lock('running');
  const context = getAudioContext();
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
  for (const { audio, system, sound } of contexts.splice(0)) {
    audio.destroy();
    sound.destroy();
    system.destroy();
  }

  sources.length = 0;
  vi.restoreAllMocks();
  at(0);
  lock('running');
});

describe('scene-owned decoded-sound scheduling', () => {
  test('retains an absolute deadline while dormant and creates no source before activation', () => {
    const { audio, sound, activate } = fixture();
    const voice = capable(audio.play(sound, { startAt: 5, time: 0.25, when: SceneAvailability.Active }));
    at(2);
    expect(sources).toHaveLength(0);
    expect(voice.time).toBe(0.25);
    activate();
    expect(sources[0]!.start).toHaveBeenCalledWith(5, 0.25, 9.75);
    at(4);
    expect(voice.time).toBe(0.25);
    at(5.125);
    expect(voice.time).toBeCloseTo(0.375, 12);
  });

  test.each(['start-now', 'skip'] as const)('applies late=%s when a dormant Sound finally materializes', late => {
    const { audio, sound, activate } = fixture();
    const voice = capable(audio.play(sound, { startAt: 5, late, time: 0.25 }));
    const ended = vi.fn();
    voice.onEnd.add(ended);
    at(6);
    activate();
    expect(voice.ended).toBe(late === 'skip');

    if (late === 'skip') {
      expect(sources).toHaveLength(0);
      expect(ended).toHaveBeenCalledTimes(1);
    } else {
      expect(sources).toHaveLength(1);
      expect(voice.time).toBe(0.25);
      at(6.125);
      expect(voice.time).toBeCloseTo(0.375, 12);
    }
  });

  test.each([SceneState.Active, SceneState.Preparing])('preserves the locked-Sound skip contract from state %s', state => {
    const { audio, sound, activate, system } = fixture(state);
    lock('suspended');
    const voice = audio.play(sound, { startAt: 5 });
    const ended = vi.fn();
    voice.onEnd.add(ended);

    if (state === SceneState.Preparing) {
      activate();
    }

    expect(voice.ended).toBe(true);
    expect(sources).toHaveLength(0);
    lock('running');
    onAudioContextReady.dispatch(getAudioContext());
    system.preFrame(Time.seconds(1 / 60));
    activate();
    expect(sources).toHaveLength(0);
    expect(voice.ended).toBe(true);
    expect(ended).toHaveBeenCalledTimes(state === SceneState.Preparing ? 1 : 0);
  });

  test('buffers pending offset and loop changes without replacing its absolute deadline', () => {
    const { audio, sound, activate } = fixture();
    const voice = capable(audio.play(sound, { startAt: 5 }));
    at(1);
    voice.seek(0.25);
    voice.time = 0.5;
    voice.loop = true;
    expect(sources).toHaveLength(0);
    at(2);
    activate();
    expect(voice.time).toBe(0.5);
    expect(voice.loop).toBe(true);

    for (const source of sources) {
      expect(vi.mocked(source.start).mock.calls[0]![0]).toBe(5);
    }

    expect(sources.at(-1)!.start).toHaveBeenCalledWith(5, 0.5);
  });

  test('freezes the remaining delay only when the pending paused voice is created', () => {
    const { audio, sound, activate } = fixture();
    const voice = capable(audio.play(sound, { startAt: 5, time: 0.25 }));
    at(1);
    voice.pause();
    at(2);
    activate();
    expect(voice.paused).toBe(true);
    expect(voice.time).toBe(0.25);
    at(10);
    voice.resume();
    expect(sources.at(-1)!.start).toHaveBeenCalledWith(13, 0.25, 9.75);
    at(12);
    expect(voice.time).toBe(0.25);
  });

  test('applies an active-scene hold from creation without changing the caller pause', () => {
    const { audio, sound, setPaused } = fixture(SceneState.Active);
    setPaused(true);
    at(1);
    const voice = capable(audio.play(sound, { startAt: 5, time: 0.25, when: SceneAvailability.Active }));
    expect(voice.paused).toBe(false);
    at(10);
    expect(voice.time).toBe(0.25);
    setPaused(false);
    expect(sources.at(-1)!.start).toHaveBeenCalledWith(14, 0.25, 9.75);
  });

  test('carries a created future voice across retention with its remaining delay frozen', () => {
    const { audio, sound, setState } = fixture(SceneState.Active);
    const voice = capable(audio.play(sound, { startAt: 5, time: 0.25 }));
    at(2);
    setState(SceneState.Suspended);
    at(10);
    expect(voice.time).toBe(0.25);
    expect(voice.paused).toBe(false);
    setState(SceneState.Active);
    expect(sources.at(-1)!.start).toHaveBeenCalledWith(13, 0.25, 9.75);
  });

  test('cancels pending scheduling before materialization', () => {
    const { audio, sound, activate } = fixture();
    const voice = audio.play(sound, { startAt: 5 });
    const ended = vi.fn();
    voice.onEnd.add(ended);
    voice.stop();
    at(2);
    activate();
    expect(voice.ended).toBe(true);
    expect(ended).toHaveBeenCalledTimes(1);
    expect(sources).toHaveLength(0);
  });

  test('scene teardown stops a created future voice without permitting later resume', () => {
    const { audio, sound, setPaused } = fixture(SceneState.Active);
    const voice = capable(audio.play(sound, { startAt: 5 }));
    audio.destroy();
    at(10);
    voice.resume();
    setPaused(false);
    expect(voice.ended).toBe(true);
    expect(sources).toHaveLength(1);
    expect(sources[0]!.stop).toHaveBeenCalled();
  });

  test.each([-1, NaN, Infinity])('rejects invalid deadline %s while still dormant', startAt => {
    const { audio, sound, activate } = fixture();
    expect(() => audio.play(sound, { startAt })).toThrow(RangeError);
    activate();
    expect(sources).toHaveLength(0);
  });
});
