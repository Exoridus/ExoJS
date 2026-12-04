import { AudioInput } from '#audio/AudioInput';

const track = (): MediaStreamTrack => {
  const target = Object.assign(new EventTarget(), {
    kind: 'audio',
    id: 'mic-track',
    label: 'Test input',
    enabled: true,
    muted: false,
    readyState: 'live',
    getSettings: () => ({ deviceId: 'mic-1', sampleRate: 48000, channelCount: 1, echoCancellation: false }),
    getCapabilities: () => ({ sampleRate: { min: 16000, max: 48000 } }),
    stop: vi.fn(),
  });
  target.stop.mockImplementation(() => {
    target.readyState = 'ended';
  });

  return target as unknown as MediaStreamTrack;
};

const stream = (tracks = [track()]): MediaStream =>
  Object.assign(new EventTarget(), {
    getTracks: () => tracks,
    getAudioTracks: () => tracks.filter(value => value.kind === 'audio'),
  }) as unknown as MediaStream;

describe('AudioInput capture ownership and permission lifecycle', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test('constructing a borrowed input does not request or release hardware', () => {
    const source = stream();
    const getUserMedia = vi.fn();
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
    const input = new AudioInput(source);
    expect(input.ownsTracks).toBe(false);
    expect(input.state).toBe('live');
    input.destroy();
    input.destroy();
    expect(input.state).toBe('destroyed');
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(source.getTracks()[0]!.stop).not.toHaveBeenCalled();
  });

  test('explicit ownership releases tracks once without waiting for ended', () => {
    const source = stream();
    const input = new AudioInput(source, { ownsTracks: true });
    const states: string[] = [];
    input.onStateChange.add(state => {
      states.push(state);
    });
    input.destroy();
    input.destroy();
    expect(states).toEqual(['destroyed']);
    expect(source.getTracks()[0]!.stop).toHaveBeenCalledTimes(1);
  });

  test('ownership survives removal from the mutable stream track set', () => {
    const original = track();
    const added = track();
    const tracks = [original];
    const source = stream(tracks);
    const input = new AudioInput(source, { ownsTracks: true });
    tracks.splice(0, 1, added);
    source.dispatchEvent(new Event('removetrack'));
    source.dispatchEvent(new Event('addtrack'));
    input.destroy();
    input.destroy();
    expect(original.stop).toHaveBeenCalledTimes(1);
    expect(added.stop).toHaveBeenCalledTimes(1);
  });

  test('script removal without events retains original audio and video ownership', () => {
    const audio = track();
    const video = track();
    Object.defineProperty(video, 'kind', { value: 'video' });
    const tracks = [audio, video];
    const input = new AudioInput(stream(tracks), { ownsTracks: true });
    tracks.length = 0;
    input.destroy();
    input.destroy();
    expect(audio.stop).toHaveBeenCalledTimes(1);
    expect(video.stop).toHaveBeenCalledTimes(1);
  });

  test('mute, enabled and externally ended states remain distinct from disposal', () => {
    const source = stream();
    const input = new AudioInput(source);
    const audioTrack = source.getAudioTracks()[0]!;
    const states: string[] = [];
    input.onStateChange.add(state => {
      states.push(state);
    });
    Object.defineProperty(audioTrack, 'muted', { value: true, configurable: true });
    audioTrack.dispatchEvent(new Event('mute'));
    expect(input.state).toBe('muted');
    Object.defineProperty(audioTrack, 'muted', { value: false, configurable: true });
    audioTrack.dispatchEvent(new Event('unmute'));
    input.enabled = false;
    expect(input.state).toBe('muted');
    input.enabled = true;
    audioTrack.stop();
    audioTrack.dispatchEvent(new Event('ended'));
    expect(input.state).toBe('ended');
    expect(input.destroyed).toBe(false);
    expect(states).toEqual(['muted', 'live', 'muted', 'live', 'ended']);
    input.destroy();
  });

  test('reports actual settings and capabilities rather than requested constraints', () => {
    const input = new AudioInput(stream());
    expect(input.getSettings()).toEqual([{ deviceId: 'mic-1', sampleRate: 48000, channelCount: 1, echoCancellation: false }]);
    expect(input.getCapabilities()).toEqual([{ sampleRate: { min: 16000, max: 48000 } }]);
    input.destroy();
  });

  test('rejects a stream without audio tracks', () => {
    expect(() => new AudioInput(stream([]))).toThrow('audio track');
  });

  test('enumeration filters inputs without requesting microphone permission', async () => {
    const devices = [
      { kind: 'audioinput', deviceId: 'a', label: '' },
      { kind: 'audiooutput', deviceId: 'b' },
      { kind: 'videoinput', deviceId: 'c' },
    ];
    const getUserMedia = vi.fn();
    vi.stubGlobal('navigator', { mediaDevices: { enumerateDevices: vi.fn().mockResolvedValue(devices), getUserMedia } });
    expect(await AudioInput.enumerateDevices()).toEqual([devices[0]]);
    expect(getUserMedia).not.toHaveBeenCalled();
  });

  test('a previously aborted request never opens a device', async () => {
    const controller = new AbortController();
    controller.abort();
    const getUserMedia = vi.fn();
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
    await expect(AudioInput.open({ signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
    expect(getUserMedia).not.toHaveBeenCalled();
  });

  test('cancellation settles immediately and releases a late permission result', async () => {
    const controller = new AbortController();
    let deliver!: (source: MediaStream) => void;
    const getUserMedia = vi.fn(
      () =>
        new Promise<MediaStream>(resolve => {
          deliver = resolve;
        }),
    );
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
    const request = AudioInput.open({ signal: controller.signal });
    controller.abort();
    await expect(request).rejects.toMatchObject({ name: 'AbortError' });
    const source = stream();
    deliver(source);
    await Promise.resolve();
    expect(source.getTracks()[0]!.stop).toHaveBeenCalledTimes(1);
  });

  test('forwards exact device and format constraints without treating preferences as guarantees', async () => {
    const getUserMedia = vi.fn().mockResolvedValue(stream());
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
    const input = await AudioInput.open({
      deviceId: { exact: 'mic-1' },
      sampleRate: { ideal: 48000 },
      channelCount: 1,
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
    });
    expect(getUserMedia).toHaveBeenCalledWith({
      audio: {
        deviceId: { exact: 'mic-1' },
        sampleRate: { ideal: 48000 },
        channelCount: 1,
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      },
    });
    expect(input.ownsTracks).toBe(true);
    input.destroy();
  });

  test('preserves browser permission failure identity', async () => {
    const denied = new DOMException('Denied', 'NotAllowedError');
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: vi.fn().mockRejectedValue(denied) } });
    await expect(AudioInput.open()).rejects.toBe(denied);
  });
});
