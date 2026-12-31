import { AudioBus } from '#audio/AudioBus';
import { getAudioContext } from '#audio/audioContext';
import { AudioGenerator } from '#audio/AudioGenerator';
import { AudioStream } from '#audio/AudioStream';
import { AudioSystem } from '#audio/AudioSystem';
import { BiquadEffect } from '#audio/BiquadEffect';
import { Envelope } from '#audio/Envelope';
import type { Voice } from '#audio/Playable';
import { Sound } from '#audio/Sound';

import { mutable } from '../support/mutable';

describe('prepared playback transport and failures', () => {
  const cleanup: Array<() => void> = [];
  beforeEach(() => getAudioContext());
  afterEach(() => {
    for (const dispose of cleanup.splice(0).reverse()) {
      dispose();
    }

    vi.restoreAllMocks();
  });

  const setup = (): { system: AudioSystem; sound: Sound; filter: BiquadEffect } => {
    const system = new AudioSystem();
    const filter = new BiquadEffect({ frequency: 700 });
    const sound = new Sound({ duration: 2 } as AudioBuffer, { effects: [filter] });
    cleanup.push(
      () => system.destroy(),
      () => filter.destroy(),
      () => sound.destroy(),
    );

    return { system, sound, filter };
  };

  it('uses the outer snapshot once and never delegates through virtual ordinary play', async () => {
    const { system, sound, filter } = setup();
    const outer = new BiquadEffect({ frequency: 1200 });
    cleanup.push(() => outer.destroy());
    const snapshot = vi.spyOn(outer, 'snapshot');
    const play = vi.spyOn(sound, 'createVoice').mockImplementation(() => {
      throw new Error('ordinary playback');
    });
    const source = {
      effects: [outer],
      createVoice: sound.createVoice.bind(sound),
      createPreparedVoice: sound.createPreparedVoice.bind(sound),
    };
    const inherited = system.prepare(source);
    const suppressed = system.prepare(source, { effects: [] });
    const replaced = system.prepare(source, { effects: [filter] });
    outer.frequency = 200;
    await Promise.all([inherited.ready, suppressed.ready, replaced.ready]);
    expect(snapshot).toHaveBeenCalledOnce();
    expect((inherited.voice.effects[0] as BiquadEffect).frequency).toBe(1200);
    expect(suppressed.voice.effects).toHaveLength(0);
    expect((replaced.voice.effects[0] as BiquadEffect).frequency).toBe(700);
    expect(play).not.toHaveBeenCalled();
    inherited.voice.pause();
    inherited.start();
    expect(inherited.voice.paused).toBe(true);
    inherited.voice.resume();
    expect(inherited.voice.paused).toBe(false);
  });

  it('rejects missing hooks, pre-aborted requests and locked audio before invoking a factory', () => {
    const { system, sound } = setup();
    const createVoice = vi.spyOn(sound, 'createVoice');
    const createPreparedVoice = vi.spyOn(sound, 'createPreparedVoice');
    expect(() => Reflect.apply(system.prepare, system, [{ createVoice }])).toThrow(/createPreparedVoice/);
    const reason = new Error('discard');
    expect(() => system.prepare(sound, { signal: AbortSignal.abort(reason) })).toThrow(reason);
    const context = getAudioContext();
    mutable(context).state = 'suspended';

    try {
      expect(() => system.prepare(sound)).toThrow(/unlocked/);
      expect(createVoice).not.toHaveBeenCalled();
      expect(createPreparedVoice).not.toHaveBeenCalled();
    } finally {
      mutable(context).state = 'running';
    }

    system.prepare(sound).cancel();
    expect(createPreparedVoice).toHaveBeenCalledOnce();
  });

  it('rejects borrowed graphs without taking ownership and cleans failed new graphs', () => {
    const { system, sound } = setup();
    const other = new AudioSystem();
    cleanup.push(() => other.destroy());
    const createVoice = sound.createVoice.bind(sound);
    const ordinary = system.play(sound);
    const held = sound.createPreparedVoice(system, {});

    for (const borrowed of [ordinary, held]) {
      expect(() => Reflect.apply(system.prepare, system, [{ createVoice, createPreparedVoice: () => borrowed }])).toThrow(/fresh/);
      expect(borrowed.ended).toBe(false);
    }

    for (const mode of ['foreign', 'unheld', 'ended', 'throw'] as const) {
      let created!: Voice;

      const createPreparedVoice = (): Voice => {
        created = mode === 'unheld' ? createVoice(system, {}) : sound.createPreparedVoice(mode === 'foreign' ? other : system, {});

        if (mode === 'ended') {
          created.stop();
        }

        if (mode === 'throw') {
          throw new Error('factory failed');
        }

        return created;
      };

      expect(() => Reflect.apply(system.prepare, system, [{ createVoice, createPreparedVoice }])).toThrow(
        mode === 'throw' ? /factory failed/ : /fresh/,
      );
      expect(created.ended).toBe(true);
    }
  });

  it('throws on a missed playback window or refused admission while preserving the replay from onEnd', () => {
    const { system, sound } = setup();
    expect(() => system.prepare(sound, { time: 3 })).toThrow(/window/);
    sound.poolSize = 1;
    const displaced = system.play(sound);
    let replay!: Voice;
    displaced.onEnd.add(() => {
      replay = system.play(sound);
    });
    expect(() => system.prepare(sound)).toThrow(/pool/);
    expect(replay.ended).toBe(false);
  });

  it('aborts after readiness and disconnects the unused sends even after repeated cancellation', async () => {
    const { system, sound } = setup();
    const controller = new AbortController();
    const prepared = system.prepare(sound, { signal: controller.signal, sends: [{ bus: system.music }] });
    const send = prepared.voice.sends[0]!;
    const ended = vi.fn();
    prepared.voice.onEnd.add(ended);
    await prepared.ready;
    controller.abort();
    prepared.cancel();
    expect(ended).toHaveBeenCalledOnce();
    expect(send.destroyed).toBe(true);
    expect(() => prepared.start()).toThrow(/cancelled/);
  });

  it('cleans the actual voice and its owned effects when source start fails', async () => {
    const { system, sound } = setup();
    const prepared = system.prepare(sound);
    const effect = prepared.voice.effects[0]!;
    await prepared.ready;
    const context = getAudioContext();
    const create = context.createBufferSource.bind(context);
    vi.spyOn(context, 'createBufferSource').mockImplementation(() => {
      const node = create();
      vi.spyOn(node, 'start').mockImplementation(() => {
        throw new Error('native start failed');
      });

      return node;
    });

    expect(() => prepared.start()).toThrow('native start failed');
    expect(prepared.voice.ended).toBe(true);
    expect(effect.destroyed).toBe(true);
  });

  it('cancels the graph if inspecting readiness on its destination throws', async () => {
    const { system, sound } = setup();
    const bus = new AudioBus('broken-preparation-route');
    cleanup.push(() => bus.destroy());
    vi.spyOn(bus, 'effectsReady', 'get').mockImplementation(() => {
      throw new Error('target setup failed');
    });
    const prepared = system.prepare(sound, { bus });
    await expect(prepared.ready).rejects.toThrow('target setup failed');
    expect(prepared.voice.ended).toBe(true);
  });

  it('does not start a media element before explicit start or resurrect it after cancel', async () => {
    const { system, filter } = setup();
    const element = document.createElement('audio');
    const play = vi.spyOn(element, 'play').mockResolvedValue();
    vi.spyOn(element, 'pause').mockImplementation(() => undefined);
    const stream = new AudioStream(element, { effects: [filter] });
    cleanup.push(() => stream.destroy());
    const first = system.prepare(stream);
    await first.ready;
    first.voice.resume();
    expect(play).not.toHaveBeenCalled();
    first.cancel();
    expect(first.voice.ended).toBe(true);
    const next = system.prepare(stream);
    await next.ready;
    next.start();
    expect(play).toHaveBeenCalledOnce();
  });

  it('pauses an already-playing borrowed media element before connecting its prepared graph', async () => {
    const { system } = setup();
    const element = document.createElement('audio');
    let paused = false;
    Object.defineProperty(element, 'paused', { configurable: true, get: () => paused });
    const play = vi.spyOn(element, 'play').mockImplementation(async () => {
      paused = false;
    });
    vi.spyOn(element, 'pause').mockImplementation(() => {
      paused = true;
    });
    const stream = new AudioStream(element);
    cleanup.push(() => stream.destroy());

    const prepared = system.prepare(stream);
    expect(element.paused).toBe(true);
    await prepared.ready;
    expect(element.paused).toBe(true);
    expect(play).not.toHaveBeenCalled();
    prepared.start();
    expect(element.paused).toBe(false);
    expect(play).toHaveBeenCalledOnce();
  });

  it('starts oscillator and envelope together only after preparation is released', async () => {
    const { system, filter } = setup();
    const envelope = new Envelope();
    const trigger = vi.spyOn(envelope, 'trigger');
    const generator = new AudioGenerator({ envelope, effects: [filter] });
    cleanup.push(() => generator.destroy());
    const context = getAudioContext();
    const create = context.createOscillator.bind(context);
    const starts: Array<ReturnType<typeof vi.spyOn>> = [];
    vi.spyOn(context, 'createOscillator').mockImplementation(() => {
      const node = create();
      starts.push(vi.spyOn(node, 'start'));

      return node;
    });
    const prepared = system.prepare(generator);
    await prepared.ready;
    expect(starts.every(spy => spy.mock.calls.length === 0)).toBe(true);
    expect(trigger).not.toHaveBeenCalled();
    prepared.start();
    expect(starts.reduce((count, spy) => count + spy.mock.calls.length, 0)).toBe(1);
    expect(trigger).toHaveBeenCalledOnce();
  });
});
