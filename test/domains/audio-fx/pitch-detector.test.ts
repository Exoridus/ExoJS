import { getAudioContext, onAudioContextReady } from '@codexo/exojs/audio';

import type { PcmCapture } from '../../../src/audio/dsp/PcmCapture';
import { PitchDetector } from '../../../src/audio/dsp/PitchDetector';
import type { PitchObservation } from '../../../src/audio/dsp/processors/PitchEstimator';

class TestWorker {
  public static current: TestWorker | null = null;
  public onmessage: ((event: { data: unknown }) => void) | null = null;
  public onerror: ((event: { message: string }) => void) | null = null;
  public readonly terminate = vi.fn();
  public readonly postMessage = vi.fn();

  public constructor() {
    TestWorker.current = this;
  }

  public send(data: unknown): void {
    this.onmessage?.({ data });
  }
}

const setup = async () => {
  const context = getAudioContext();
  const detector = new PitchDetector({ source: context.createGain() });
  await vi.waitFor(() => expect(TestWorker.current).not.toBeNull());
  const worker = TestWorker.current!;
  worker.send({ type: 'ready' });
  await detector.ready;
  const capture = (detector as unknown as { _capture: PcmCapture })._capture;
  const frames = capture.blockFrames;

  const block = (startFrame: number): void => {
    capture.onData.dispatch({
      channels: [new Float32Array(frames)],
      frames,
      sampleRate: context.sampleRate,
      epoch: capture.epoch,
      sequence: 0,
      startFrame,
      contextTime: 0 as never,
      droppedFrames: 0,
      discontinuity: false,
    });
  };

  const last = () => worker.postMessage.mock.lastCall![0] as { samples: Float32Array; generation: number };
  const observation = { epoch: 0, endAudioTime: 0, frequencyHz: 440 } as PitchObservation;
  const reply = (request: ReturnType<typeof last>): void =>
    worker.send({ type: 'result', ...request, epoch: 0, observations: [observation] });

  return { detector, worker, block, last, reply, frames, context };
};

describe('PitchDetector bounded delivery and lifecycle', () => {
  beforeEach(() => {
    vi.stubGlobal('Worker', TestWorker);
    TestWorker.current = null;
    const context = getAudioContext();
    (context as unknown as { currentTime: number }).currentTime = 0;
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:pitch');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    vi.spyOn(context.audioWorklet, 'addModule').mockResolvedValue(undefined);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('limits work to one transferable, invalidates a gap and rejects an old source result', async () => {
    const { detector, worker, block, last, reply, frames, context } = await setup();

    try {
      const notify = vi.fn();
      detector.onObservation.add(notify);
      block(0);
      const old = last();

      for (let i = 1; i < 200; i++) {
        block(i * frames);
      }

      expect(worker.postMessage).toHaveBeenCalledTimes(2);
      reply(old);
      expect(detector.latest).toBeNull();
      block(200 * frames);
      const next = last();
      expect(next.generation).toBeGreaterThan(old.generation);
      expect(next.samples).toBe(old.samples);
      reply(next);
      expect(notify).toHaveBeenCalledOnce();
      expect(detector.latest?.frequencyHz).toBe(440);
      (context as unknown as { currentTime: number }).currentTime = 0.11;
      expect(detector.latest).toBeNull();
      block(201 * frames);
      const previousSource = last();
      detector.source = context.createGain();
      reply(previousSource);
      expect(notify).toHaveBeenCalledOnce();
      expect(detector.latest).toBeNull();
    } finally {
      detector.destroy();
    }

    expect(worker.terminate).toHaveBeenCalledOnce();
  });

  it.each(['reset', 'source', 'destroy'] as const)(
    'expires individual windows and stops the current batch after a callback requests %s',
    async action => {
      const { detector, worker, block, last, context } = await setup();

      try {
        const notify = vi.fn(() => {
          if (action === 'source') {
            detector.source = context.createGain();
          } else {
            detector[action]();
          }
        });
        detector.onObservation.add(notify);
        block(0);
        (context as unknown as { currentTime: number }).currentTime = 0.125;
        worker.send({
          type: 'result',
          ...last(),
          epoch: 0,
          observations: [0, 0.0625, 0.125].map(endAudioTime => ({ epoch: 0, endAudioTime })),
        });
        expect(notify).toHaveBeenCalledExactlyOnceWith({ epoch: 0, endAudioTime: 0.0625 });
        expect(detector.latest).toBeNull();
      } finally {
        detector.destroy();
      }
    },
  );

  it('does not open a capture when an earlier audio-ready listener destroys the waiting detector', async () => {
    const context = getAudioContext();
    const mutable = context as unknown as { state: AudioContextState };
    const previous = mutable.state;
    let detector: PitchDetector;
    const cancel = (): void => detector.destroy();

    try {
      mutable.state = 'suspended';
      onAudioContextReady.add(cancel);
      detector = new PitchDetector();
      const ready = detector.ready;
      mutable.state = 'running';
      onAudioContextReady.dispatch(context);
      await expect(ready).rejects.toMatchObject({ name: 'AbortError' });
      expect((detector as unknown as { _capture: PcmCapture | null })._capture).toBeNull();
      expect(TestWorker.current).toBeNull();
    } finally {
      mutable.state = previous;
      onAudioContextReady.remove(cancel);
    }
  });

  it('rejects readiness on early teardown and reports terminal worker failure', async () => {
    const pending = new PitchDetector();
    const ready = pending.ready;
    pending.destroy();
    await expect(ready).rejects.toMatchObject({ name: 'AbortError' });
    const { detector, worker } = await setup();
    const failures = vi.fn();
    detector.onError.add(failures);
    worker.onerror?.({ message: 'worker failed' });
    expect(failures).toHaveBeenCalledOnce();
    expect(worker.terminate).toHaveBeenCalledOnce();
    expect(detector.latest).toBeNull();
    detector.destroy();
  });
});
