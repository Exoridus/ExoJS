import { AudioBus } from '#audio/AudioBus';
import { getAudioContext } from '#audio/audioContext';
import { AudioGenerator } from '#audio/AudioGenerator';
import { AudioStream } from '#audio/AudioStream';
import { AudioSystem } from '#audio/AudioSystem';
import { BiquadEffect } from '#audio/BiquadEffect';
import { Envelope } from '#audio/Envelope';
import { Sound } from '#audio/Sound';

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
