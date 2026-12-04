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

describe('Sound pool admission after native end callbacks', () => {
  test.each([
    { scheduled: false, replace: false },
    { scheduled: false, replace: true },
    { scheduled: true, replace: false },
    { scheduled: true, replace: true },
  ])('retains a later callback play without overfilling the pool (%j)', ({ scheduled, replace }) => {
    const { voices, play } = fixture();
    const first = play(scheduled ? { startAt: 5 } : {});
    let nested: Voice | undefined;
    first.onEnd.add(() => {
      nested = play(scheduled ? { startAt: 6 } : {});
    });

    const outer = play(scheduled ? { startAt: 7, replace } : { replace });

    expect(first.ended).toBe(true);
    expect(nested?.ended).toBe(false);
    expect(outer.ended).toBe(true);
    expect(voices.filter(voice => !voice.ended)).toHaveLength(1);

    const next = play(scheduled ? { startAt: 8 } : {});
    expect(nested?.ended).toBe(true);
    expect(next.ended).toBe(false);
    expect(voices.filter(voice => !voice.ended)).toEqual([next]);
  });

  test('a callback supersedes replace even when the pool has spare capacity', () => {
    const { voices, play } = fixture(4);
    const first = play({ startAt: 5 });
    let nested: Voice | undefined;
    first.onEnd.add(() => {
      nested = play({ startAt: 6 });
    });

    const outer = play({ startAt: 7, replace: true });

    expect(outer.ended).toBe(true);
    expect(nested?.ended).toBe(false);
    expect(voices.filter(voice => !voice.ended)).toEqual([nested]);
  });

  test.each([false, true])('starts the outer request if a callback releases its temporary voice (replace=%s)', replace => {
    const { voices, play } = fixture();
    const first = play({ startAt: 5 });
    let nested: Voice | undefined;
    first.onEnd.add(() => {
      nested = play({ startAt: 6 });
      nested.stop();
    });

    const outer = play({ startAt: 7, replace });

    expect(nested?.ended).toBe(true);
    expect(outer.ended).toBe(false);
    expect(voices.filter(voice => !voice.ended)).toEqual([outer]);
  });

  test('uses the pool capacity changed by a victim callback', () => {
    const { sound, voices, play } = fixture(2);
    const first = play({ startAt: 5 });
    const second = play({ startAt: 6 });
    let nested: Voice | undefined;
    first.onEnd.add(() => {
      sound.poolSize = 1;
      nested = play({ startAt: 7 });
    });

    const outer = play({ startAt: 8 });

    expect(second.ended).toBe(true);
    expect(nested?.ended).toBe(false);
    expect(outer.ended).toBe(true);
    expect(voices.filter(voice => !voice.ended)).toHaveLength(sound.poolSize);
  });

  test.each([false, true])('preserves callback exceptions and ownership of a later play (replace=%s)', replace => {
    const { voices, play } = fixture();
    const first = play({ startAt: 5 });
    const failure = new Error('onEnd failure');
    let nested: Voice | undefined;
    first.onEnd.add(() => {
      nested = play({ startAt: 6 });

      throw failure;
    });

    expect(() => play({ startAt: 7, replace })).toThrow(failure);
    expect(first.ended).toBe(true);
    expect(nested?.ended).toBe(false);
    expect(voices.filter(voice => !voice.ended)).toEqual([nested]);
  });

  test('keeps sibling Sound pools independent during an end callback', () => {
    const primary = fixture();
    const sibling = fixture();
    const first = primary.play({ startAt: 5 });
    let nested: Voice | undefined;
    first.onEnd.add(() => {
      nested = sibling.play({ startAt: 6 });
    });

    const outer = primary.play({ startAt: 7, replace: true });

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

      play({ startAt: 5 }).onEnd.add(replay);
    };

    play({ startAt: 5 }).onEnd.add(replay);

    try {
      for (let request = 0; request < 4; request++) {
        expect(play({ startAt: 7 }).ended).toBe(true);
        expect(voices.filter(voice => !voice.ended)).toHaveLength(1);
      }

      expect(replays).toBe(4);
    } finally {
      replaying = false;
    }
  });
});
