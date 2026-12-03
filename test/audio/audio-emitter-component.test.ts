import { getAudioContext } from '#audio/audioContext';
import { AudioEmitterComponent } from '#audio/AudioEmitterComponent';
import { AudioGenerator } from '#audio/AudioGenerator';
import { AudioSystem } from '#audio/AudioSystem';
import { BiquadEffect } from '#audio/BiquadEffect';
import { Envelope } from '#audio/Envelope';
import type { Pausable, Playable, Voice } from '#audio/Playable';
import { Sound } from '#audio/Sound';
import type { Application } from '#core/Application';
import { Scene } from '#core/scene/Scene';
import { SceneAvailability } from '#core/scene/SceneAvailability';
import { SceneScope } from '#core/scene/SceneScope';
import { Signal } from '#core/Signal';
import { seconds } from '#core/units';
import { Container } from '#rendering/Container';
import { RetainedContainer } from '#rendering/RetainedContainer';

const fixture = async (active = true) => {
  getAudioContext();

  const system = new AudioSystem();
  const app = {
    audio: system,
    loader: { _releaseScope: vi.fn() },
    interaction: { attachRoot: vi.fn(), detachRoot: vi.fn(), attachUIRoot: vi.fn(), detachUIRoot: vi.fn() },
    onError: new Signal<[Error]>(),
  } as unknown as Application;
  const scene = new Scene();
  const scope = new SceneScope<void>(app, scene);
  const sound = new Sound({ duration: 12 } as AudioBuffer);
  const node = new Container();
  const emitter = node.addComponent(new AudioEmitterComponent(sound));

  scene.root.addChild(node);
  await scope.prepare(undefined);

  if (active) {
    scope.activate();
  }

  return {
    system,
    app,
    scene,
    scope,
    sound,
    node,
    emitter,
    dispose: async (): Promise<void> => {
      await scope.destroy();
      sound.destroy();
      system.destroy();
    },
  };
};

describe('AudioEmitterComponent', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  test('owns overlapping voices while leaving its borrowed source and external voices usable', async () => {
    const f = await fixture();
    const external = f.system.play(f.sound);
    const first = f.emitter.play({ volume: 0.2 });
    const second = f.emitter.play({ volume: 0.7 });

    expect(first).not.toBe(second);
    expect(first.volume).toBe(0.2);
    expect(second.volume).toBe(0.7);
    f.emitter.stopAll();
    expect(first.ended).toBe(true);
    expect(second.ended).toBe(true);
    expect(external.ended).toBe(false);
    expect(f.sound.destroyed).toBe(false);
    expect(f.emitter.play().ended).toBe(false);

    await f.dispose();
  });

  test('returns the native scene handle with its capabilities and deferred controls', async () => {
    const f = await fixture(false);
    const scenePlay = vi.spyOn(f.scene.audio, 'play');
    const voice = f.emitter.play();

    expect(voice).toBe(scenePlay.mock.results[0]?.value);
    expect('seek' in voice).toBe(true);

    if ('seek' in voice) {
      voice.seek(3);
      voice.loop = true;
      voice.playbackRate = 2;
      voice.pause();
    }

    f.scope.activate();

    if ('seek' in voice) {
      expect(voice.time).toBe(3);
      expect(voice.loop).toBe(true);
      expect(voice.playbackRate).toBe(2);
      expect(voice.paused).toBe(true);
    }

    await f.dispose();
  });

  test('selects one chain by play, emitter and source precedence before deferred activation', async () => {
    const f = await fixture(false);
    const sourceDefault = new BiquadEffect({ frequency: 700 });
    const emitterDefault = new BiquadEffect({ frequency: 1700 });
    const override = new BiquadEffect({ frequency: 2700 });
    const defaults = [emitterDefault];

    f.sound.effects = [sourceDefault];
    f.emitter.options.effects = defaults;
    const first = f.emitter.play();
    const second = f.emitter.play({ effects: [override] });
    const third = f.emitter.play({ effects: [] });
    const inherited = f.emitter.play({ effects: undefined });

    f.emitter.options.effects = undefined;
    const source = f.emitter.play();

    sourceDefault.frequency = 900;
    emitterDefault.frequency = 1900;
    override.frequency = 2900;
    defaults.length = 0;
    f.scope.activate();
    await Promise.all([first.effectsReady, second.effectsReady, third.effectsReady, inherited.effectsReady, source.effectsReady]);

    const frequencies = (voice: Voice): number[] => voice.effects.map(effect => (effect as BiquadEffect).frequency);

    expect(frequencies(first)).toEqual([1700]);
    expect(frequencies(second)).toEqual([2700]);
    expect(frequencies(third)).toEqual([]);
    expect(frequencies(inherited)).toEqual([1700]);
    expect(frequencies(source)).toEqual([700]);
    expect(first.effects[0]).not.toBe(inherited.effects[0]);
    await f.dispose();
    expect(sourceDefault.destroyed).toBe(false);
    expect(emitterDefault.destroyed).toBe(false);
    expect(override.destroyed).toBe(false);
    sourceDefault.destroy();
    emitterDefault.destroy();
    override.destroy();
  });

  test('captures the chosen default source separately from later emitter changes', async () => {
    const f = await fixture(false);
    const other = new Sound({ duration: 7 } as AudioBuffer);
    const first = f.emitter.play();

    f.emitter.source = other;
    const second = f.emitter.play();

    f.scope.activate();

    if ('duration' in first && 'duration' in second) {
      expect(first.duration).toBe(12);
      expect(second.duration).toBe(7);
    }

    await f.dispose();
    other.destroy();
  });

  test('starts at the node current world position and continues following it', async () => {
    const f = await fixture(false);
    const parent = new RetainedContainer();
    const createPanner = vi.spyOn(getAudioContext(), 'createPanner');

    f.scene.root.addChild(parent);
    parent.addChild(f.node);
    parent.position.set(100, 200);
    f.node.position.set(10, 20);
    f.emitter.play();
    expect(createPanner).not.toHaveBeenCalled();

    parent.position.set(300, 400);
    f.node.position.set(30, 40);
    f.scope.activate();

    const panner = createPanner.mock.results[0]?.value as PannerNode;

    expect(panner.positionX.setValueAtTime).toHaveBeenLastCalledWith(330, expect.any(Number));
    expect(panner.positionZ.setValueAtTime).toHaveBeenLastCalledWith(440, expect.any(Number));
    f.node.position.set(50, 60);
    f.system.spatial.smoothing = 0;
    f.system.preFrame(seconds(1 / 60));
    expect(panner.positionX.setValueAtTime).toHaveBeenLastCalledWith(350, expect.any(Number));
    expect(panner.positionZ.setValueAtTime).toHaveBeenLastCalledWith(460, expect.any(Number));

    await f.dispose();
  });

  test('inherits scene pause without disabling or changing caller pause', async () => {
    const f = await fixture();
    const active = f.emitter.play() as Voice & Pausable & { _halted: boolean };
    const always = f.emitter.play({ when: SceneAvailability.Always }) as Voice & Pausable & { _halted: boolean };

    f.scope.pause();
    expect(f.emitter.active).toBe(true);
    expect(active.ended).toBe(false);
    expect(active.paused).toBe(false);
    expect(active._halted).toBe(true);
    expect(always._halted).toBe(false);
    active.pause();
    f.scope.resume();
    expect(active.paused).toBe(true);
    expect(active._halted).toBe(true);
    active.resume();
    expect(active._halted).toBe(false);

    await f.dispose();
  });

  test.each(['disable', 'remove', 'leave', 'destroy'] as const)('cancels dormant playback on %s and never revives it', async action => {
    const f = await fixture(false);
    const createSource = vi.spyOn(getAudioContext(), 'createBufferSource');
    const first = f.emitter.play();
    const second = f.emitter.play();

    if (action === 'disable') {
      f.emitter.enabled = false;
      f.emitter.enabled = true;
    } else if (action === 'remove') {
      f.node.removeComponent(f.emitter);
      f.node.addComponent(f.emitter);
    } else if (action === 'leave') {
      f.scene.root.removeChild(f.node);
      f.scene.root.addChild(f.node);
    } else {
      f.emitter.destroy();
    }

    expect(first.ended).toBe(true);
    expect(second.ended).toBe(true);
    f.scope.activate();
    expect(createSource).not.toHaveBeenCalled();
    expect(f.sound.destroyed).toBe(false);

    await f.dispose();
  });

  test('moving to another dormant scene cancels the old request before either activates', async () => {
    const f = await fixture(false);
    const secondScene = new Scene();
    const secondScope = new SceneScope<void>(f.app, secondScene);

    await secondScope.prepare(undefined);

    const first = f.emitter.play();

    secondScene.root.addChild(f.node);
    expect(first.ended).toBe(true);
    const second = f.emitter.play();

    f.scope.activate();
    expect(first.ended).toBe(true);
    expect(() => second.output).toThrow(/deferred/);
    secondScope.activate();
    expect(second.ended).toBe(false);
    await secondScope.destroy();
    await f.dispose();
  });

  test('stops active voices on retention and does not restart them when restored', async () => {
    const f = await fixture();
    const voice = f.emitter.play();

    f.scope.suspend();
    expect(voice.ended).toBe(true);
    const queued = f.emitter.play();

    f.scope.restore();
    expect(voice.ended).toBe(true);
    expect(queued.ended).toBe(false);

    await f.dispose();
  });

  test('finishes every owned voice when an end listener throws', async () => {
    const f = await fixture();
    const first = f.emitter.play();
    const second = f.emitter.play();

    first.onEnd.add(() => {
      throw new Error('listener failure');
    });
    expect(() => f.emitter.stopAll()).toThrow('listener failure');
    expect(first.ended).toBe(true);
    expect(second.ended).toBe(true);
    expect(() => f.emitter.stopAll()).not.toThrow();

    await f.dispose();
  });

  test('prunes an ended voice when an earlier source listener prevented the emitter notification', async () => {
    const f = await fixture();
    const source: Playable = {
      createVoice: (system, options) => {
        const voice = f.sound.createVoice(system, options);

        voice.onEnd.add(() => {
          throw new Error('source listener failure');
        });

        return voice;
      },
    };
    const first = f.emitter.play(source);

    expect(() => first.stop()).toThrow('source listener failure');
    expect(first.ended).toBe(true);
    const stop = vi.spyOn(first, 'stop');
    const next = f.emitter.play();

    f.emitter.stopAll();
    expect(stop).not.toHaveBeenCalled();
    expect(next.ended).toBe(true);
    await f.dispose();
  });

  test('cancels replay requested by an end listener while stopping', async () => {
    const f = await fixture(false);
    const first = f.emitter.play();
    let replay: Voice | undefined;

    first.onEnd.add(() => {
      replay = f.emitter.play();
    });
    f.emitter.stopAll();
    expect(replay?.ended).toBe(true);
    f.scope.activate();
    expect(first.ended).toBe(true);
    expect(replay?.ended).toBe(true);

    await f.dispose();
  });

  test('cancels a voice returned after source creation disabled its emitter', async () => {
    const f = await fixture();
    const source: Playable = {
      createVoice: (system, options) => {
        const voice = f.sound.createVoice(system, options);

        f.emitter.enabled = false;

        return voice;
      },
    };
    const voice = f.emitter.play(source);

    expect(voice.ended).toBe(true);
    expect(f.sound.destroyed).toBe(false);
    await f.dispose();
  });

  test('disabled playback returns an ended native capability handle without creating a source', async () => {
    const f = await fixture();
    const createSource = vi.spyOn(getAudioContext(), 'createBufferSource');

    f.emitter.enabled = false;
    const voice = f.emitter.play();

    expect(voice.ended).toBe(true);
    expect('seek' in voice).toBe(true);
    await expect(voice.effectsReady).rejects.toMatchObject({ name: 'AbortError' });
    expect(createSource).not.toHaveBeenCalled();
    f.emitter.enabled = true;
    expect(createSource).not.toHaveBeenCalled();

    await f.dispose();
  });

  test('disabling cancels a generator release that stopAll intentionally left running', async () => {
    const f = await fixture();
    const generator = new AudioGenerator({ envelope: new Envelope({ release: seconds(5) }) });
    const voice = f.emitter.play(generator);

    f.emitter.stopAll();
    expect(voice.ended).toBe(false);
    f.emitter.enabled = false;
    expect(voice.ended).toBe(true);

    generator.destroy();
    await f.dispose();
  });
});
