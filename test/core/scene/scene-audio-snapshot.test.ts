import { getAudioContext } from '#audio/audioContext';
import { AudioSystem } from '#audio/AudioSystem';
import type { Loopable, Pausable, RatePitched, Seekable, Voice } from '#audio/Playable';
import { Sound } from '#audio/Sound';
import type { Application } from '#core/Application';
import { SceneAudio } from '#core/scene/SceneAudio';
import { SceneState } from '#core/scene/SceneState';

type SoundHandle = Voice & Seekable & Pausable & Loopable & RatePitched;

describe('SceneAudio request snapshots', () => {
  beforeEach(() => {
    getAudioContext();
  });

  test('captures source defaults when requested and keeps buffered controls authoritative', () => {
    const system = new AudioSystem();
    const sound = new Sound({ duration: 12 } as AudioBuffer, { volume: 0.3, loop: true, playbackRate: 1.5 });
    const audio = new SceneAudio({ audio: system } as unknown as Application, () => SceneState.Preparing);
    const first = audio.play(sound) as SoundHandle;
    const edited = audio.play(sound) as SoundHandle;

    sound.volume = 0.9;
    sound.loop = false;
    sound.playbackRate = 3;
    edited.volume = 0.6;
    edited.loop = false;
    edited.playbackRate = 2;
    edited.seek(4);
    edited.pause();

    expect(first.volume).toBe(0.3);
    expect(first.loop).toBe(true);
    expect(first.playbackRate).toBe(1.5);
    audio._flushPending();
    expect(first.volume).toBe(0.3);
    expect(first.loop).toBe(true);
    expect(first.playbackRate).toBe(1.5);
    expect(edited.volume).toBe(0.6);
    expect(edited.loop).toBe(false);
    expect(edited.playbackRate).toBe(2);
    expect(edited.time).toBe(4);
    expect(edited.paused).toBe(true);

    audio.destroy();
    sound.destroy();
    system.destroy();
  });

  test('copies caller options and spatial points before deferred activation', () => {
    const system = new AudioSystem();
    const sound = new Sound({ duration: 12 } as AudioBuffer);
    const audio = new SceneAudio({ audio: system } as unknown as Application, () => SceneState.Ready);
    const options = { volume: 0.4, loop: true, playbackRate: 1.25, position: { x: 7, y: 9, z: 11 } };
    const voice = audio.play(sound, options) as SoundHandle;

    options.volume = 0.8;
    options.loop = false;
    options.playbackRate = 4;
    options.position.x = 100;
    options.position.z = 30;
    audio._flushPending();

    expect(voice.volume).toBe(0.4);
    expect(voice.loop).toBe(true);
    expect(voice.playbackRate).toBe(1.25);
    expect(voice.position?.x).toBe(7);
    expect(voice.elevation).toBe(11);

    audio.destroy();
    sound.destroy();
    system.destroy();
  });

  test('a cancelled request never allocates a source after its defaults change', () => {
    const system = new AudioSystem();
    const sound = new Sound({ duration: 12 } as AudioBuffer, { volume: 0.3 });
    const audio = new SceneAudio({ audio: system } as unknown as Application, () => SceneState.Preparing);
    const createSource = vi.spyOn(getAudioContext(), 'createBufferSource');
    const voice = audio.play(sound);

    voice.stop();
    sound.volume = 0.9;
    audio._flushPending();
    expect(voice.ended).toBe(true);
    expect(createSource).not.toHaveBeenCalled();

    sound.destroy();
    system.destroy();
    createSource.mockRestore();
  });
});
