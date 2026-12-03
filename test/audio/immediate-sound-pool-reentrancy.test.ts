import { getAudioContext } from '#audio/audioContext';
import { AudioSystem } from '#audio/AudioSystem';
import type { Voice } from '#audio/Playable';
import { Sound, type SoundPlayOptions } from '#audio/Sound';

const fixtures: Array<{ sound: Sound; system: AudioSystem }> = [];

const fixture = (poolSize = 1) => {
  const system = new AudioSystem();
  const sound = new Sound({ duration: 10 } as AudioBuffer, { poolSize });
  const voices: Voice[] = [];
  fixtures.push({ sound, system });

  return {
    sound,
    voices,
    play(options: SoundPlayOptions = {}): Voice {
      const voice = system.play(sound, options);
      voices.push(voice);

      return voice;
    },
  };
};

beforeEach(() => {
  const context = getAudioContext();
  (context as unknown as { currentTime: number }).currentTime = 0;
  (context as unknown as { state: AudioContextState }).state = 'running';
});

afterEach(() => {
  for (const { sound, system } of fixtures.splice(0)) {
    sound.destroy();
    system.destroy();
  }

  vi.restoreAllMocks();
});

describe('Immediate Sound pool admission after native end callbacks', () => {
  test.each([false, true])('retains a later callback play without overfilling the pool (replace=%s)', replace => {
    const { voices, play } = fixture();
    const first = play();
    let nested: Voice | undefined;
    first.onEnd.add(() => {
      nested = play();
    });

    const outer = play({ replace });

    expect(first.ended).toBe(true);
    expect(nested?.ended).toBe(false);
    expect(outer.ended).toBe(true);
    expect(voices.filter(voice => !voice.ended)).toHaveLength(1);

    const next = play();
    expect(nested?.ended).toBe(true);
    expect(next.ended).toBe(false);
    expect(voices.filter(voice => !voice.ended)).toEqual([next]);
  });

  test('a callback supersedes replace even when the pool has spare capacity', () => {
    const { voices, play } = fixture(4);
    const first = play();
    let nested: Voice | undefined;
    first.onEnd.add(() => {
      nested = play();
    });

    const outer = play({ replace: true });

    expect(outer.ended).toBe(true);
    expect(nested?.ended).toBe(false);
    expect(voices.filter(voice => !voice.ended)).toEqual([nested]);
  });

  test.each([false, true])('starts the outer request if a callback releases its temporary voice (replace=%s)', replace => {
    const { voices, play } = fixture();
    const first = play();
    let nested: Voice | undefined;
    first.onEnd.add(() => {
      nested = play();
      nested.stop();
    });

    const outer = play({ replace });

    expect(nested?.ended).toBe(true);
    expect(outer.ended).toBe(false);
    expect(voices.filter(voice => !voice.ended)).toEqual([outer]);
  });

  test('uses the pool capacity changed by a victim callback', () => {
    const { sound, voices, play } = fixture(2);
    const first = play();
    const second = play();
    let nested: Voice | undefined;
    first.onEnd.add(() => {
      sound.poolSize = 1;
      nested = play();
    });

    const outer = play();

    expect(second.ended).toBe(true);
    expect(nested?.ended).toBe(false);
    expect(outer.ended).toBe(true);
    expect(voices.filter(voice => !voice.ended)).toHaveLength(sound.poolSize);
  });

  test.each([false, true])('preserves callback exceptions and ownership of a later play (replace=%s)', replace => {
    const { voices, play } = fixture();
    const first = play();
    const failure = new Error('onEnd failure');
    let nested: Voice | undefined;
    first.onEnd.add(() => {
      nested = play();

      throw failure;
    });

    expect(() => play({ replace })).toThrow(failure);
    expect(first.ended).toBe(true);
    expect(nested?.ended).toBe(false);
    expect(voices.filter(voice => !voice.ended)).toEqual([nested]);
  });

  test('keeps sibling Sound pools independent during an end callback', () => {
    const primary = fixture();
    const sibling = fixture();
    const first = primary.play();
    let nested: Voice | undefined;
    first.onEnd.add(() => {
      nested = sibling.play();
    });

    const outer = primary.play({ replace: true });

    expect(outer.ended).toBe(false);
    expect(nested?.ended).toBe(false);
    expect(primary.voices.filter(voice => !voice.ended)).toEqual([outer]);
    expect(sibling.voices.filter(voice => !voice.ended)).toEqual([nested]);
  });

  test('does not repeatedly evict callback-created voices trying to admit one older request', () => {
    const { voices, play } = fixture();
    let replaying = true;
    let replays = 0;

    const replay = (): void => {
      if (!replaying) {
        return;
      }

      if (++replays > 8) {
        throw new Error('replay limit reached');
      }

      play().onEnd.add(replay);
    };

    play().onEnd.add(replay);

    try {
      for (let request = 0; request < 4; request++) {
        expect(play().ended).toBe(true);
        expect(voices.filter(voice => !voice.ended)).toHaveLength(1);
      }

      expect(replays).toBe(4);
    } finally {
      replaying = false;
    }
  });
});
