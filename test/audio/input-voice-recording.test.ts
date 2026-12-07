import { getAudioContext } from '#audio/audioContext';
import type { AudioEffect } from '#audio/AudioEffect';
import { AudioInput } from '#audio/AudioInput';
import { AudioSystem } from '#audio/AudioSystem';
import { Sound } from '#audio/Sound';
import { Time } from '#core/units';

class Recorder extends EventTarget {
  public static instances: Recorder[] = [];
  public state: RecordingState = 'inactive';
  public mimeType = 'audio/webm';

  public constructor(
    public readonly stream: MediaStream,
    public readonly options?: MediaRecorderOptions,
  ) {
    super();
    Recorder.instances.push(this);
  }

  public start(): void {
    this.state = 'recording';
  }

  public stop(): void {
    this.state = 'inactive';
    this.dispatchEvent(Object.assign(new Event('dataavailable'), { data: new Blob(['recording']) }));
    this.dispatchEvent(new Event('stop'));
  }
}

const createVoice = () => {
  const source = Object.assign(new EventTarget(), {
    getTracks: () => [],
    getAudioTracks: () => [Object.assign(new EventTarget(), { readyState: 'live', enabled: true, muted: false })],
  }) as unknown as MediaStream;
  const input = new AudioInput(source);
  const system = new AudioSystem();
  const voice = system.open(input);

  return { voice, input, system };
};

const effect = (): AudioEffect =>
  ({
    inputNode: getAudioContext().createGain(),
    outputNode: getAudioContext().createGain(),
    _isWired: true,
    _isInitialized: true,
    ready: Promise.resolve(),
  }) as unknown as AudioEffect;

describe('InputVoice recording and explicit monitoring', () => {
  beforeEach(() => {
    Recorder.instances.length = 0;
    vi.stubGlobal('MediaRecorder', Recorder);
    vi.stubGlobal(
      'MediaStream',
      class {
        public constructor(private readonly tracks: MediaStreamTrack[]) {}

        public getTracks(): MediaStreamTrack[] {
          return this.tracks;
        }
      },
    );
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  test.each([NaN, Infinity, -1, 2147484])('rejects invalid timer duration %s before starting a recorder', async value => {
    const { voice, input } = createVoice();
    await expect(voice.record(Time.seconds(value))).rejects.toThrow(RangeError);
    expect(Recorder.instances).toHaveLength(0);
    voice.stop();
    input.destroy();
  });

  test('recording remains independent of voice stop and releases its timer on early recorder stop', async () => {
    vi.useFakeTimers();
    const { voice, input } = createVoice();
    const result = voice.record(Time.seconds(10), { mimeType: 'audio/webm', audioBitsPerSecond: 32000 });
    const recorder = Recorder.instances[0]!;
    expect(recorder.options).toEqual({ mimeType: 'audio/webm', audioBitsPerSecond: 32000 });
    voice.stop();
    expect(recorder.state).toBe('recording');
    recorder.stop();
    const sound = await result;
    expect(sound).toBeInstanceOf(Sound);
    expect(vi.getTimerCount()).toBe(0);
    sound.destroy();
    input.destroy();
  });

  test('raw recording rejects an encoded byte overflow and releases its recorder exactly once', async () => {
    const { voice, input } = createVoice();
    const result = voice.record(Time.seconds(10), { maxBytes: 4 });
    const rejected = result.catch((error: unknown) => error);
    const recorder = Recorder.instances[0]!;
    const stop = vi.spyOn(recorder, 'stop');
    recorder.dispatchEvent(Object.assign(new Event('dataavailable'), { data: new Blob(['too large']) }));
    expect(await rejected).toMatchObject({ message: expect.stringMatching(/byte budget/) });
    expect(stop).toHaveBeenCalledOnce();
    expect(recorder.state).toBe('inactive');
    expect(input.state).toBe('live');
    voice.stop();
    input.destroy();
  });

  test('abort stops only that recorder, clears its timer and never decodes partial data', async () => {
    vi.useFakeTimers();
    const { voice, input } = createVoice();
    const controller = new AbortController();
    const decode = vi.spyOn(Blob.prototype, 'arrayBuffer');
    const result = voice.record(Time.seconds(10), { signal: controller.signal });
    const recorder = Recorder.instances[0]!;
    controller.abort();
    await expect(result).rejects.toMatchObject({ name: 'AbortError' });
    expect(recorder.state).toBe('inactive');
    expect(decode).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    expect(voice.ended).toBe(false);
    voice.stop();
    input.destroy();
  });

  test('synchronous recorder start failure removes registered listeners', async () => {
    vi.useFakeTimers();
    const failure = new DOMException('Codec failed', 'NotSupportedError');
    vi.spyOn(Recorder.prototype, 'start').mockImplementation(() => {
      throw failure;
    });
    const remove = vi.spyOn(Recorder.prototype, 'removeEventListener');
    const { voice, input } = createVoice();
    await expect(voice.record(Time.seconds(1))).rejects.toBe(failure);
    expect(remove.mock.calls.map(call => call[0])).toEqual(expect.arrayContaining(['stop', 'dataavailable', 'error']));
    expect(vi.getTimerCount()).toBe(0);
    voice.stop();
    input.destroy();
  });

  test('adding and removing effects does not enable microphone monitoring', () => {
    const { voice, input } = createVoice();
    const fx = effect();
    const output = vi.spyOn(fx.outputNode, 'connect');
    voice.addEffect(fx);
    expect(output).not.toHaveBeenCalled();
    const dry = vi.spyOn(voice.output, 'connect');
    voice.removeEffect(fx);
    expect(dry).not.toHaveBeenCalled();
    voice.stop();
    input.destroy();
  });

  test('effect edits preserve the output branches used by analysers and PCM capture', () => {
    const { voice, input } = createVoice();
    const tap = getAudioContext().createAnalyser();
    voice.output.connect(tap);
    const disconnect = vi.spyOn(voice.output, 'disconnect');
    const first = effect();
    const second = effect();
    voice.addEffect(first).addEffect(second).removeEffect(first).removeEffect(second);
    expect(disconnect).not.toHaveBeenCalledWith();
    expect(disconnect).not.toHaveBeenCalledWith(tap);
    expect(disconnect).toHaveBeenCalledWith(first.inputNode);
    expect(disconnect).toHaveBeenCalledWith(second.inputNode);
    voice.stop();
    input.destroy();
  });

  test('recording snapshots its abort signal even if the options object is reused', async () => {
    vi.useFakeTimers();
    const { voice, input } = createVoice();
    const original = new AbortController();
    const replacement = new AbortController();
    const options = { signal: original.signal };
    const remove = vi.spyOn(original.signal, 'removeEventListener');
    const result = voice.record(Time.seconds(10), options);
    options.signal = replacement.signal;
    original.abort(new DOMException('Original request cancelled', 'AbortError'));
    await expect(result).rejects.toMatchObject({ name: 'AbortError', message: 'Original request cancelled' });
    expect(remove).toHaveBeenCalledWith('abort', expect.any(Function));
    voice.stop();
    input.destroy();
  });

  test('encoded audio recording excludes video tracks in a borrowed source', async () => {
    const { voice, input } = createVoice();
    const audio = input.stream.getAudioTracks();
    const video = { kind: 'video' } as MediaStreamTrack;
    vi.spyOn(input.stream, 'getTracks').mockReturnValue([...audio, video]);
    vi.spyOn(input.stream, 'getAudioTracks').mockReturnValue(audio);
    const controller = new AbortController();
    const result = voice.record(Time.seconds(10), { signal: controller.signal });
    const recorded = Recorder.instances[0]!.stream;
    expect(recorded).not.toBe(input.stream);
    expect(recorded.getTracks()).toEqual(audio);
    controller.abort();
    await expect(result).rejects.toMatchObject({ name: 'AbortError' });
    voice.stop();
    input.destroy();
  });

  test('explicitly disabling monitoring preserves separately connected analysis taps', () => {
    const { voice, input, system } = createVoice();
    const tap = getAudioContext().createAnalyser();
    voice.output.connect(tap);
    voice.routeTo(system.master);
    const disconnect = vi.spyOn(voice.output, 'disconnect');
    voice.routeTo(null);
    expect(voice.monitoring).toBe(false);
    expect(disconnect).not.toHaveBeenCalledWith();
    expect(disconnect).not.toHaveBeenCalledWith(tap);
    voice.stop();
    input.destroy();
  });
});
