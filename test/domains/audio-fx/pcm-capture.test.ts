import { getAudioContext } from '@codexo/exojs/audio';

import { PcmCapture, type PcmCaptureBlock } from '../../../src/audio/dsp/PcmCapture';

const nodes: AudioWorkletNode[] = [];
const postMessage = vi.fn((_message: unknown, _transfer?: Transferable[]) => {});
const register = vi.hoisted(() => vi.fn());
vi.mock('#audio/worklet/registerWorklet', async importOriginal => ({
  ...(await importOriginal<typeof import('#audio/worklet/registerWorklet')>()),
  registerAudioWorkletProcessor: register,
}));

beforeEach(() => {
  nodes.length = 0;
  register.mockReset().mockResolvedValue(undefined);
  postMessage.mockReset().mockImplementation((message, transfer) => {
    structuredClone(message, { transfer: transfer ?? [] });
  });
  const Base = AudioWorkletNode;
  vi.stubGlobal(
    'AudioWorkletNode',
    class extends Base {
      public constructor(context: BaseAudioContext, name: string, opts?: AudioWorkletNodeOptions) {
        super(context, name, opts);
        nodes.push(this);
        this.port.postMessage = postMessage as MessagePort['postMessage'];
      }
    },
  );
});
afterEach(() => vi.unstubAllGlobals());

const deliver = (epoch: number, node = nodes[0]): void =>
  node.port.onmessage!.call(
    node.port,
    new MessageEvent('message', {
      data: {
        type: 'data',
        epoch,
        sequence: 0,
        slot: 1,
        ticket: 7,
        startFrame: 60,
        droppedFrames: 0,
        discontinuity: true,
        data: Float32Array.from({ length: 512 }, (_, index) => index),
      },
    }),
  );

describe('PcmCapture', () => {
  it('dispatches borrowed planar views, transfers back after a throwing listener and rejects stale deliveries', async () => {
    const source = getAudioContext().createGain();
    const capture = new PcmCapture({ source, blockFrames: 256, channels: 2 });
    expect(capture.start()).toBe(false);
    await capture.ready;
    expect(capture.state).toBe('idle');
    expect(capture.start()).toBe(true);
    let retained!: PcmCaptureBlock;
    const listen = vi.fn((block: PcmCaptureBlock) => {
      retained = block;
      expect(block.channels.map(c => [c.length, c[0], c.at(-1)])).toEqual([
        [256, 0, 255],
        [256, 256, 511],
      ]);
      expect(block).toMatchObject({ startFrame: 60, frames: 256, contextTime: 60 / getAudioContext().sampleRate });

      throw new Error('test listener');
    });
    capture.onData.add(listen);
    expect(() => deliver(1)).toThrow('test listener');
    expect(retained.channels[0].byteLength).toBe(0);
    capture.source = source;
    expect(capture.epoch).toBe(1);
    capture.source = getAudioContext().createGain();
    deliver(1);
    capture.reset();
    deliver(2);
    capture.stop();
    deliver(3);
    expect(listen).toHaveBeenCalledTimes(1);
    const recycled = postMessage.mock.calls.filter(([p]) => (p as { type: string }).type === 'recycle');
    expect(recycled).toHaveLength(4);

    for (const [packet, transfer] of recycled) {
      expect(packet).toMatchObject({ type: 'recycle', slot: 1, ticket: 7 });
      expect(transfer).toEqual([(packet as { data: Float32Array }).data.buffer]);
    }

    capture.destroy();
    expect(nodes[0].port.onmessage).toBeNull();
    expect(capture.state).toBe('destroyed');
  });

  it.each([
    { blockFrames: 255 },
    { blockFrames: 65537 },
    { blockFrames: NaN },
    { poolSize: 0 },
    { poolSize: 1.5 },
    { poolSize: 17 },
    { channels: 3 as 2 },
  ])('rejects invalid bounded storage options %o', options => {
    expect(() => new PcmCapture(options)).toThrow(RangeError);
    expect(register).not.toHaveBeenCalled();
  });

  it('returns borrowed storage even when the owner destroys the capture inside dispatch', async () => {
    const capture = new PcmCapture({ source: getAudioContext().createGain(), blockFrames: 256, channels: 2 });
    await capture.ready;
    capture.start();
    let retained!: Float32Array;
    const second = vi.fn();
    capture.onData.add(block => {
      retained = block.channels[0];
      capture.destroy();
    });
    capture.onData.add(second);
    deliver(capture.epoch);
    expect(retained.byteLength).toBe(0);
    expect(second).not.toHaveBeenCalled();
    expect(capture.start()).toBe(false);
  });

  it('settles pending readiness and prevents a late module from creating a node', async () => {
    let finishLoad!: () => void;
    register.mockReturnValue(
      new Promise<void>(resolve => {
        finishLoad = resolve;
      }),
    );
    const capture = new PcmCapture();
    const ready = capture.ready;
    capture.destroy();
    await expect(ready).rejects.toMatchObject({ name: 'AbortError' });
    finishLoad();
    await Promise.resolve();
    expect(nodes).toHaveLength(0);
  });

  it('reports load failures and terminates only the instance whose processor failed', async () => {
    const error = new Error('module load failed');
    register.mockRejectedValueOnce(error);
    const failed = new PcmCapture();
    await expect(failed.ready).rejects.toBe(error);
    expect(failed.state).toBe('failed');
    const capture = new PcmCapture();
    const other = new PcmCapture();
    await Promise.all([capture.ready, other.ready]);
    const onError = vi.fn();
    capture.onError.add(onError);
    nodes[0].onprocessorerror!.call(nodes[0], new ErrorEvent('processorerror'));
    expect(capture.state).toBe('failed');
    expect(onError).toHaveBeenCalledTimes(1);
    expect(nodes[0].port.onmessage).toBeNull();
    expect(other.start()).toBe(true);
    failed.destroy();
    capture.destroy();
    other.destroy();
  });

  it('starts fresh epochs across suspension and resume while graph time is frozen', async () => {
    const context = getAudioContext();
    const events = new EventTarget();
    Object.defineProperties(context, {
      addEventListener: { value: events.addEventListener.bind(events), configurable: true },
      removeEventListener: { value: events.removeEventListener.bind(events), configurable: true },
    });
    const capture = new PcmCapture({ source: context.createGain() });

    try {
      await capture.ready;
      capture.start();
      const last = capture.epoch;
      Object.defineProperty(context, 'state', { value: 'suspended', configurable: true });
      events.dispatchEvent(new Event('statechange'));
      expect(capture.epoch).toBeGreaterThan(last);
      Object.defineProperty(context, 'state', { value: 'running', configurable: true });
      events.dispatchEvent(new Event('statechange'));
      expect(capture.state).toBe('capturing');
      expect(capture.epoch).toBeGreaterThan(last + 1);
      Object.defineProperty(context, 'state', { value: 'closed', configurable: true });
      events.dispatchEvent(new Event('statechange'));
      expect(capture.state).toBe('failed');
    } finally {
      capture.destroy();
      Object.defineProperty(context, 'state', { value: 'running', writable: true, configurable: true });
      Reflect.deleteProperty(context, 'addEventListener');
      Reflect.deleteProperty(context, 'removeEventListener');
    }
  });

  it('borrows stream tracks and never connects a monitor', async () => {
    const context = getAudioContext();
    const stop = vi.fn();
    const track = { stop };
    const stream = { getTracks: () => [track] } as unknown as MediaStream;
    const source = context.createGain();
    const connect = vi.spyOn(source, 'connect');
    const createSource = vi.spyOn(context, 'createMediaStreamSource').mockReturnValue(source as unknown as MediaStreamAudioSourceNode);
    const capture = new PcmCapture({ source: stream });
    await capture.ready;
    capture.start();
    expect(connect).toHaveBeenCalledWith(nodes[0], 0, 0);
    expect(nodes[0].connect).not.toHaveBeenCalled();
    capture.source = null;
    capture.stop();
    capture.destroy();
    expect(stop).not.toHaveBeenCalled();
    createSource.mockRestore();
  });
});
