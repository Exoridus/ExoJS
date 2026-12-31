import { Time } from '@codexo/exojs';
import { AudioBus, AudioInput, AudioSystem, getAudioContext, Sound } from '@codexo/exojs/audio';

import { AudioRecording } from '../../../src/audio/dsp/AudioRecording';

const nodes: AudioWorkletNode[] = [];
const register = vi.hoisted(() => vi.fn());
vi.mock('#audio/worklet/registerWorklet', async importOriginal => ({
  ...(await importOriginal<typeof import('#audio/worklet/registerWorklet')>()),
  registerAudioWorkletProcessor: register,
}));

const createVoice = () => {
  const track = Object.assign(new EventTarget(), { readyState: 'live', enabled: true, muted: false, stop: vi.fn() });
  const stream = Object.assign(new EventTarget(), {
    getTracks: () => [track],
    getAudioTracks: () => [track],
  }) as unknown as MediaStream;
  const input = new AudioInput(stream);
  const system = new AudioSystem();
  const voice = system.open(input);

  return { track, input, system, voice };
};

const deliver = (sequence: number, overrides: Record<string, unknown> = {}, node = nodes[0]!): void => {
  const data = new Float32Array(4096);
  data.fill(0.25, 0, 2048);
  data.fill(-0.5, 2048);
  node.port.onmessage?.call(
    node.port,
    new MessageEvent('message', {
      data: {
        type: 'data',
        data,
        slot: sequence % 4,
        ticket: sequence,
        startFrame: 128 + sequence * 2048,
        epoch: 1,
        sequence,
        droppedFrames: 0,
        discontinuity: sequence === 0,
        ...overrides,
      },
    }),
  );
};

beforeEach(() => {
  nodes.length = 0;
  register.mockReset().mockResolvedValue(undefined);
  const Base = AudioWorkletNode;
  vi.stubGlobal(
    'AudioWorkletNode',
    class extends Base {
      public constructor(context: BaseAudioContext, name: string, options?: AudioWorkletNodeOptions) {
        super(context, name, options);
        nodes.push(this);

        this.port.postMessage = ((message: unknown, transfer: Transferable[] = []): void => {
          structuredClone(message, { transfer });
        }) as MessagePort['postMessage'];
      }
    },
  );
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('AudioRecording', () => {
  it('creates an independent Sound with exactly the requested contiguous stereo frames', async () => {
    const { voice, input, system, track } = createVoice();
    const recording = new AudioRecording(voice, { duration: Time.seconds(0.1), channels: 2 });

    try {
      await recording.ready;
      deliver(0);
      deliver(1);
      expect(recording.state).toBe('recording');
      deliver(2);
      const sound = await recording.result;
      expect(sound).toBeInstanceOf(Sound);
      expect(sound.audioBuffer).toMatchObject({ length: 4410, numberOfChannels: 2, sampleRate: 44100 });
      expect(sound.audioBuffer!.getChannelData(0).every(sample => sample === 0.25)).toBe(true);
      expect(sound.audioBuffer!.getChannelData(1).every(sample => sample === -0.5)).toBe(true);
      expect(recording.state).toBe('completed');
      recording.destroy();
      voice.stop();
      input.destroy();
      expect(sound.audioBuffer!.length).toBe(4410);
      expect(track.stop).not.toHaveBeenCalled();
      sound.destroy();
    } finally {
      recording.destroy();
      voice.stop();
      input.destroy();
      system.destroy();
    }
  });

  it.each([NaN, Infinity, -1, 0, 2147484])('rejects invalid duration %s before starting capture', duration => {
    const { voice, input, system } = createVoice();
    expect(() => new AudioRecording(voice, { duration: Time.seconds(duration) })).toThrow(RangeError);
    expect(nodes).toHaveLength(0);
    voice.stop();
    input.destroy();
    system.destroy();
  });

  it('rejects a PCM budget that cannot hold the requested clip before allocating it', () => {
    const { voice, input, system } = createVoice();
    const allocate = vi.spyOn(getAudioContext(), 'createBuffer');
    expect(() => new AudioRecording(voice, { duration: Time.seconds(1), maxBytes: 16 })).toThrow(RangeError);
    expect(allocate).not.toHaveBeenCalled();
    expect(nodes).toHaveLength(0);
    voice.stop();
    input.destroy();
    system.destroy();
  });

  it.each([{ droppedFrames: 128 }, { startFrame: 2304 }, { sequence: 3 }, { discontinuity: true }])(
    'rejects a discontinuity instead of joining corrupted PCM: %o',
    async gap => {
      const { voice, input, system } = createVoice();
      const recording = new AudioRecording(voice, { duration: Time.seconds(0.1), channels: 2 });
      await recording.ready;
      deliver(0);
      deliver(1, gap);
      await expect(recording.result).rejects.toMatchObject({ reason: 'discontinuity', capturedFrames: 2048 });
      expect(recording.state).toBe('failed');
      expect(nodes[0]!.port.onmessage).toBeNull();
      expect(voice.ended).toBe(false);
      recording.destroy();
      voice.stop();
      input.destroy();
      system.destroy();
    },
  );

  it('rejects loss reported on the first block', async () => {
    const { voice, input, system } = createVoice();
    const recording = new AudioRecording(voice, { duration: Time.seconds(0.1), channels: 2 });
    await recording.ready;
    deliver(0, { droppedFrames: 256 });
    await expect(recording.result).rejects.toMatchObject({ reason: 'discontinuity', capturedFrames: 0, droppedFrames: 256 });
    voice.stop();
    input.destroy();
    system.destroy();
  });

  it('cancels while effects are loading and ignores their eventual readiness', async () => {
    const { voice, input, system, track } = createVoice();
    let finish!: () => void;
    Object.defineProperty(voice, 'effectsReady', {
      value: new Promise<void>(resolve => {
        finish = resolve;
      }),
    });
    const recording = new AudioRecording(voice, { duration: Time.seconds(1) });
    const ready = recording.ready;
    const failure = new DOMException('Owner left', 'AbortError');
    recording.cancel(failure);
    recording.destroy();
    await expect(ready).rejects.toBe(failure);
    await expect(recording.result).rejects.toBe(failure);
    finish();
    await Promise.resolve();
    expect(nodes).toHaveLength(0);
    expect(recording.state).toBe('cancelled');
    expect(voice.ended).toBe(false);
    expect(track.stop).not.toHaveBeenCalled();
    voice.stop();
    input.destroy();
    system.destroy();
  });

  it('aborts only its own capture and keeps the original signal when options are reused', async () => {
    vi.useFakeTimers();
    const { voice, input, system, track } = createVoice();
    const original = new AbortController();
    const options = { duration: Time.seconds(0.1), channels: 2 as const, signal: original.signal };
    const recording = new AudioRecording(voice, options);
    const other = new AudioRecording(voice, { duration: Time.seconds(0.1), channels: 2 });
    options.signal = new AbortController().signal;
    await Promise.all([recording.ready, other.ready]);
    const failure = new DOMException('Original request cancelled', 'AbortError');
    original.abort(failure);
    await expect(recording.result).rejects.toBe(failure);
    expect(other.state).toBe('recording');

    for (let index = 0; index < 3; index++) {
      deliver(index, {}, nodes[1]);
    }

    const sound = await other.result;
    expect(sound.audioBuffer!.length).toBe(4410);
    expect(vi.getTimerCount()).toBe(0);
    expect(track.stop).not.toHaveBeenCalled();
    sound.destroy();
    voice.stop();
    input.destroy();
    system.destroy();
  });

  it.each(['voice', 'track', 'input'] as const)('rejects incomplete recording when its %s ends', async owner => {
    const { voice, input, system, track } = createVoice();
    const recording = new AudioRecording(voice, { duration: Time.seconds(0.1), channels: 2 });
    await recording.ready;
    deliver(0);

    if (owner === 'voice') {
      voice.stop();
    } else if (owner === 'track') {
      track.readyState = 'ended';
      track.dispatchEvent(new Event('ended'));
    } else {
      input.destroy();
    }

    await expect(recording.result).rejects.toMatchObject({ reason: 'source-ended', capturedFrames: 2048 });
    expect(track.stop).not.toHaveBeenCalled();
    voice.stop();
    input.destroy();
    system.destroy();
  });

  it('checks externally stopped tracks before accepting the final samples', async () => {
    const { voice, input, system, track } = createVoice();
    const recording = new AudioRecording(voice, { duration: Time.seconds(0.1), channels: 2 });
    await recording.ready;
    deliver(0);
    deliver(1);
    // Native track.stop() changes readyState without dispatching ended.
    track.readyState = 'ended';
    deliver(2);
    await expect(recording.result).rejects.toMatchObject({ reason: 'source-ended' });
    voice.stop();
    input.destroy();
    system.destroy();
  });

  it('fails stalled captures with a finite watchdog and releases its timer', async () => {
    vi.useFakeTimers();
    const { voice, input, system } = createVoice();
    const recording = new AudioRecording(voice, { duration: Time.seconds(1), timeout: Time.seconds(2) });
    await recording.ready;
    await vi.advanceTimersByTimeAsync(2000);
    await expect(recording.result).rejects.toMatchObject({ reason: 'timeout', capturedFrames: 0 });
    expect(vi.getTimerCount()).toBe(0);
    expect(nodes[0]!.port.onmessage).toBeNull();
    voice.stop();
    input.destroy();
    system.destroy();
  });

  it('preserves effect initialization failures instead of recording the dry bypass', async () => {
    const { voice, input, system } = createVoice();
    const failure = new Error('Effect module failed');
    Object.defineProperty(voice, 'effectsReady', { value: Promise.reject(failure) });
    const recording = new AudioRecording(voice, { duration: Time.seconds(1) });
    await expect(recording.ready).rejects.toBe(failure);
    await expect(recording.result).rejects.toBe(failure);
    expect(nodes).toHaveLength(0);
    voice.stop();
    input.destroy();
    system.destroy();
  });

  it.each(['ready', 'failed', 'cancelled', 'source-ended', 'suspended'] as const)(
    'waits for effects changed while the capture module loads: %s',
    async outcome => {
      const { voice, input, system } = createVoice();
      const context = getAudioContext();
      const controller = new AbortController();
      let finishLoad!: () => void;
      register.mockReturnValue(
        new Promise<void>(resolve => {
          finishLoad = resolve;
        }),
      );
      let installed = Promise.resolve();
      Object.defineProperty(voice, 'effectsReady', { get: () => installed });
      const recording = new AudioRecording(voice, { duration: Time.seconds(0.1), signal: controller.signal });

      try {
        await expect.poll(() => register.mock.calls.length).toBe(1);
        let finishEffects!: () => void;
        let failEffects!: (error: Error) => void;
        installed = new Promise<void>((resolve, reject) => {
          finishEffects = resolve;
          failEffects = reject;
        });
        finishLoad();
        await expect.poll(() => nodes.length).toBe(1);
        expect(recording.state).toBe('loading');

        if (outcome === 'ready') {
          finishEffects();
          await recording.ready;
          expect(recording.state).toBe('recording');
          recording.cancel();
          await expect(recording.result).rejects.toMatchObject({ name: 'AbortError' });
        } else if (outcome === 'failed') {
          const failure = new Error('Replacement effect failed');
          failEffects(failure);
          await expect(recording.ready).rejects.toBe(failure);
          await expect(recording.result).rejects.toBe(failure);
        } else if (outcome === 'cancelled') {
          controller.abort();
          await expect(recording.ready).rejects.toMatchObject({ name: 'AbortError' });
          await expect(recording.result).rejects.toMatchObject({ name: 'AbortError' });
        } else if (outcome === 'source-ended') {
          voice.stop();
          await expect(recording.ready).rejects.toMatchObject({ reason: 'source-ended' });
          await expect(recording.result).rejects.toMatchObject({ reason: 'source-ended' });
        } else {
          Object.defineProperty(context, 'state', { value: 'suspended', configurable: true });
          finishEffects();
          await expect(recording.ready).rejects.toMatchObject({ reason: 'context-interrupted' });
          await expect(recording.result).rejects.toMatchObject({ reason: 'context-interrupted' });
        }

        expect(nodes[0]!.port.onmessage).toBeNull();
      } finally {
        recording.destroy();
        Object.defineProperty(context, 'state', { value: 'running', writable: true, configurable: true });
        voice.stop();
        input.destroy();
        system.destroy();
      }
    },
  );

  it('rejects when a recorded bus is destroyed before enough samples arrive', async () => {
    const bus = new AudioBus('recording-lifecycle');
    const recording = new AudioRecording(bus, { duration: Time.seconds(0.1), channels: 2 });
    await recording.ready;
    deliver(0);
    bus.destroy();
    expect(recording.state).toBe('failed');
    await expect(recording.result).rejects.toMatchObject({ reason: 'source-ended', capturedFrames: 2048 });
    expect(nodes[0]!.port.onmessage).toBeNull();
  });

  it('rejects context suspension immediately instead of joining another capture epoch', async () => {
    const context = getAudioContext();
    const events = new EventTarget();
    Object.defineProperties(context, {
      addEventListener: { value: events.addEventListener.bind(events), configurable: true },
      removeEventListener: { value: events.removeEventListener.bind(events), configurable: true },
    });
    const { voice, input, system } = createVoice();
    const recording = new AudioRecording(voice, { duration: Time.seconds(0.1), channels: 2 });

    try {
      await recording.ready;
      deliver(0);
      Object.defineProperty(context, 'state', { value: 'suspended', configurable: true });
      events.dispatchEvent(new Event('statechange'));
      await expect(recording.result).rejects.toMatchObject({ reason: 'context-interrupted', capturedFrames: 2048 });
      expect(nodes[0]!.port.onmessage).toBeNull();
    } finally {
      recording.destroy();
      Object.defineProperty(context, 'state', { value: 'running', writable: true, configurable: true });
      Reflect.deleteProperty(context, 'addEventListener');
      Reflect.deleteProperty(context, 'removeEventListener');
      voice.stop();
      input.destroy();
      system.destroy();
    }
  });
});
