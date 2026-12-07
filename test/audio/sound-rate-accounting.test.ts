import { getAudioContext } from '#audio/audioContext';
import { AudioSystem } from '#audio/AudioSystem';
import { Sound, SoundPoolStrategy } from '#audio/Sound';
import type { SoundVoice } from '#audio/SoundVoice';

const at = (seconds: number): void => {
  (getAudioContext() as unknown as { currentTime: number }).currentTime = seconds;
};

const systems: AudioSystem[] = [];
const sounds: Sound[] = [];

const playback = (duration = 10, options: { playbackRate?: number; detune?: number; loop?: boolean } = {}) => {
  const system = new AudioSystem();
  const sound = new Sound({ duration } as AudioBuffer);
  const voice = system.play(sound, options) as SoundVoice;

  systems.push(system);
  sounds.push(sound);

  return { system, sound, voice };
};

beforeEach(() => {
  at(0);
  (getAudioContext() as unknown as { sampleRate: number }).sampleRate = 48000;
});

afterEach(() => {
  for (const sound of sounds) {
    sound.destroy();
  }

  for (const system of systems) {
    system.destroy();
  }

  sounds.length = 0;
  systems.length = 0;
  vi.restoreAllMocks();
  at(0);
  (getAudioContext() as unknown as { sampleRate: number }).sampleRate = 44100;
});

describe('SoundVoice smoothed source progress', () => {
  // Values come from an independent per-sample Web Audio reference: sample
  // each exponential target curve once per 128-frame quantum at 48 kHz, then
  // hold that rate for the block. The continuous curve alone is not progress.
  test.each([
    { name: 'acceleration', initialRate: 1, rate: 20, detune: 0, changeAt: 0.98, readAt: 0.982, expected: 0.9835811379759264 },
    { name: 'deceleration', initialRate: 20, rate: 0.1, detune: 0, changeAt: 0.04, readAt: 0.042, expected: 0.8399999999999707 },
    { name: 'detune', initialRate: 1, rate: 1, detune: 1200, changeAt: 0.98, readAt: 0.982, expected: 0.9820602511576887 },
    { name: 'combined targets', initialRate: 1, rate: 20, detune: 1200, changeAt: 0.98, readAt: 0.982, expected: 0.9837842872208725 },
    { name: 'opposing targets', initialRate: 1, rate: 0.1, detune: 2400, changeAt: 0.1, readAt: 0.13, expected: 0.12653507138430403 },
  ])('integrates $name instead of jumping to the target speed', ({ initialRate, rate, detune, changeAt, readAt, expected }) => {
    const { voice } = playback(10, { playbackRate: initialRate });

    at(changeAt);
    voice.playbackRate = rate;
    voice.detune = detune;
    at(readAt);

    expect(voice.time).toBeCloseTo(expected, 10);
  });

  test('retargets from the current curve value before the first ramp settles', () => {
    const { voice } = playback();

    at(0.1);
    voice.playbackRate = 4;
    at(0.104);
    voice.playbackRate = 0.5;
    at(0.109);

    expect(voice.time).toBeCloseTo(0.1141305479605918, 10);
  });

  test('keeps a native quantum-aligned source alive where even a continuous integral reaches the end early', () => {
    const { voice } = playback(1);

    at((368 * 128) / 48000);
    voice.playbackRate = 20;
    at((370 * 128) / 48000);
    voice.pause();

    expect(voice.ended).toBe(false);
    expect(voice.time).toBeCloseTo(0.9985262975692749, 8);
  });

  test('accounts for the target written by native spatial Doppler', () => {
    const { system, voice } = playback();

    system.spatial.dopplerFactor = 1;
    system.spatial.speedOfSound = 100;
    voice.position = { x: 100, y: 0 };
    voice.velocity = { x: -100, y: 0 };
    at(0.1);
    voice._tickSpatial();
    at(0.11);

    expect(voice.playbackRate).toBe(1);
    expect(voice.time).toBeCloseTo(0.11291407823561989, 10);
  });

  test.each(['pause', 'hold'] as const)('does not prematurely finish an accelerating voice on %s', operation => {
    const { voice } = playback(1);
    const onEnd = vi.fn();

    voice.onEnd.add(onEnd);
    at(0.98);
    voice.playbackRate = 20;
    at(0.982);

    if (operation === 'pause') {
      voice.pause();
    } else {
      voice._setHeld(true);
    }

    expect(voice.ended).toBe(false);
    expect(onEnd).not.toHaveBeenCalled();
    expect(voice.time).toBeCloseTo(0.9835811379759264, 10);

    at(5);
    expect(voice.time).toBeCloseTo(0.9835811379759264, 10);

    if (operation === 'pause') {
      voice.resume();
    } else {
      voice._setHeld(false);
    }

    at(5.0005);
    expect(voice.time).toBeCloseTo(0.9935811379759264, 10);
    expect(voice.ended).toBe(false);
  });

  test('finishes a decelerating source that has actually exhausted its window before onended delivery', () => {
    const { voice } = playback(1, { playbackRate: 20 });

    at(0.0495);
    voice.playbackRate = 0.1;
    at(0.0515);
    voice.pause();

    expect(voice.ended).toBe(true);
    expect(voice.paused).toBe(false);
  });

  test.each(['pause', 'hold'] as const)('uses one playhead snapshot when %s crosses a native render boundary', operation => {
    const { voice } = playback(1);
    const context = getAudioContext();
    const descriptor = Object.getOwnPropertyDescriptor(context, 'currentTime')!;
    const quantum = 128 / context.sampleRate;
    const before = (Math.ceil(voice.duration / quantum) - 1) * quantum;
    let reads = 0;

    Object.defineProperty(context, 'currentTime', {
      configurable: true,
      get: () => (++reads === 1 ? before : before + quantum),
    });

    try {
      if (operation === 'pause') {
        voice.pause();
      } else {
        voice._setHeld(true);
      }

      // Separate end/offset reads could retire the source at its exact end
      // while keeping a paused, registered handle that can never finish.
      expect(voice.ended).toBe(false);
      expect(voice.time).toBeLessThan(voice.duration);
      expect(voice.time).toBeCloseTo(before, 12);
      expect(reads).toBe(1);
    } finally {
      Object.defineProperty(context, 'currentTime', descriptor);
    }
  });

  test('seek starts fresh automation at the assigned rate and detune', () => {
    const { voice } = playback();

    at(0.1);
    voice.playbackRate = 4;
    voice.detune = 1200;
    at(0.102);
    voice.seek(2);
    at(0.112);

    expect(voice.time).toBeCloseTo(2.08, 10);
  });

  test('loop mode changes restart at integrated position without inheriting the retired ramp', () => {
    const { voice } = playback(1);

    at(0.98);
    voice.playbackRate = 20;
    at(0.982);
    voice.loop = true;
    at(0.984);

    expect(voice.time).toBeCloseTo(0.023581137975926314, 10);
    expect(voice._remainingTime).toBe(Infinity);

    voice.loop = false;
    at(0.985);
    expect(voice.time).toBeCloseTo(0.04358113797592633, 10);
  });

  test('sprite pause resumes within its original atlas window', () => {
    const system = new AudioSystem();
    const sound = new Sound({ duration: 10 } as AudioBuffer, { sprites: { hit: { start: 2, end: 3 } } });

    systems.push(system);
    sounds.push(sound);
    const voice = system.play(sound.sprite('hit')) as SoundVoice;
    const createSource = vi.spyOn(getAudioContext(), 'createBufferSource');

    at(0.98);
    voice.playbackRate = 20;
    at(0.982);
    voice.pause();
    at(1);
    voice.resume();

    expect(voice.time).toBeCloseTo(0.9835811379759264, 10);
    expect(createSource).toHaveBeenCalledTimes(1);
    const source = createSource.mock.results[0]!.value as AudioBufferSourceNode;

    expect(source.loopStart).toBe(2);
    expect(source.loopEnd).toBe(3);
  });

  test('pool eviction compares predicted time to the actual smoothed window end', () => {
    const { system, sound, voice: decelerating } = playback(1);

    sound.poolSize = 2;
    sound.poolStrategy = SoundPoolStrategy.LeastRecentlyUsed;
    decelerating.seek(0.99);
    decelerating.playbackRate = 0.1;
    const steady = system.play(sound) as SoundVoice;

    steady.seek(0.95);
    system.play(sound);

    // The decelerating voice needs about 22 ms, the steady one 50 ms.
    // Dividing by the target rate incorrectly predicts 100 ms for the first.
    expect(decelerating.ended).toBe(true);
    expect(steady.ended).toBe(false);
  });
});
