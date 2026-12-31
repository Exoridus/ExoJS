import captureSource from '../../../../src/audio/dsp/worklets/pcm-capture.worklet.ts?worklet';
import traceSource from '../fixtures/pcm-capture-trace.worklet.ts?worklet';
import probeSource from '../fixtures/pcm-clock-probe.worklet.ts?worklet';

interface Packet {
  type: 'data';
  slot: number;
  ticket: number;
  data: Float32Array<ArrayBuffer>;
  startFrame: number;
  sequence: number;
  droppedFrames: number;
  discontinuity: boolean;
  epoch: number;
  testClockProbe?: boolean;
  testStartupEmptyQuanta?: number;
  testClockDiagnostics?: unknown[];
}

interface Processor {
  port: { onmessage: ((event: { data: unknown }) => void) | null };
  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean;
}

const sandbox = (channels = 2, blockFrames = 4, poolSize = 2, probe: boolean | 'trace' = false) => {
  const packets: Packet[] = [];
  const diagnostics: unknown[] = [];
  let ProcessorClass!: new (opts: unknown) => Processor;
  vi.stubGlobal(
    'AudioWorkletProcessor',
    class {
      public port = {
        onmessage: null,
        postMessage: (packet: Packet | { type: 'test-clock' | 'test-ready' }, transfer: ArrayBuffer[] = []) => {
          if (packet.type === 'data') {
            packets.push(structuredClone(packet, { transfer }));
          } else {
            diagnostics.push(structuredClone(packet));
          }
        },
      };
    },
  );
  vi.stubGlobal('registerProcessor', (_name: string, ctor: typeof ProcessorClass) => {
    ProcessorClass = ctor;
  });
  vi.stubGlobal('sampleRate', 48000);
  eval(probe ? `${probe === 'trace' ? traceSource : probeSource}\n${captureSource}` : captureSource);
  const processor = new ProcessorClass({ processorOptions: { channels, blockFrames, poolSize } });
  const send = (data: unknown): void => processor.port.onmessage?.({ data });

  const render = (frame: number, inputs: Float32Array[]): boolean => {
    vi.stubGlobal('currentFrame', frame);

    if (probe) {
      vi.stubGlobal('currentTime', frame / 48000);
    }

    return processor.process([inputs], []);
  };

  const recycle = (packet: Packet): void =>
    send(
      structuredClone({ type: 'recycle', slot: packet.slot, ticket: packet.ticket, data: packet.data }, { transfer: [packet.data.buffer] }),
    );

  return { send, render, packets, recycle, diagnostics };
};

afterEach(() => vi.unstubAllGlobals());

describe('PCM capture processor', () => {
  it('batches actual input lengths in planar order with discrete channels and graph timestamps', () => {
    const s = sandbox();
    s.render(0, [Float32Array.of(99)]);
    s.send({ type: 'state', epoch: 5, active: true });
    s.render(13, [Float32Array.of(1, 2), Float32Array.of(8, 9)]);
    s.render(15, [Float32Array.of(3, 4, 5, 6, 7, 8)]);
    expect(s.packets.map(p => Array.from(p.data))).toEqual([
      [1, 2, 3, 4, 8, 9, 0, 0],
      [5, 6, 7, 8, 0, 0, 0, 0],
    ]);
    expect(s.packets[0]).toMatchObject({ startFrame: 13, epoch: 5, sequence: 0, droppedFrames: 0, discontinuity: true });
    expect(s.packets[1]).toMatchObject({ startFrame: 17, epoch: 5, sequence: 1, droppedFrames: 0, discontinuity: false });
  });

  it('bounds in-flight packets and counts dropped frames during a sustained consumer stall', () => {
    const s = sandbox(1, 512, 3);
    const quantum = [new Float32Array(128)];
    s.send({ type: 'state', epoch: 1, active: true });
    const quanta = 225000;

    for (let i = 0; i < quanta; ++i) {
      s.render(i * 128, quantum);
    }

    expect(s.packets).toHaveLength(3);
    s.recycle(s.packets[0]);
    expect(s.packets[0].data.byteLength).toBe(0);
    s.render(quanta * 128, [new Float32Array(512)]);
    expect(s.packets[3]).toMatchObject({ startFrame: quanta * 128, sequence: 3, droppedFrames: quanta * 128 - 1536, discontinuity: true });
  });

  it('refuses duplicate and stale returns even when the slot is in flight for another epoch', () => {
    const s = sandbox(1, 4, 1);
    const input = [new Float32Array(4)];
    s.send({ type: 'state', epoch: 1, active: true });
    s.render(0, input);
    const first = s.packets[0];
    const duplicate = { type: 'recycle', slot: first.slot, ticket: first.ticket, data: new Float32Array(4) };
    s.recycle(first);
    s.send(duplicate);
    s.send({ type: 'state', epoch: 2, active: true });
    s.render(4, input);
    s.send(duplicate);
    s.render(8, input);
    expect(s.packets).toHaveLength(2);
    s.recycle(s.packets[1]);
    s.render(12, input);
    expect(s.packets[2]).toMatchObject({ epoch: 2, droppedFrames: 4, startFrame: 12 });
  });

  it('keeps the diagnostic observer independent of the capture processor state', () => {
    const s = sandbox(1, 512, 8, true);
    const quantum = [new Float32Array(128).fill(0.125)];
    s.render(0, quantum);
    expect(s.diagnostics).toEqual([{ type: 'test-ready' }]);
    s.send({ type: 'state', epoch: 1, active: true });

    for (let frame = 128; frame < 640; frame += 128) {
      s.render(frame, quantum);
    }

    expect(s.packets).toHaveLength(1);
    expect(s.packets[0]).toMatchObject({ startFrame: 128, epoch: 1, sequence: 0, droppedFrames: 0 });
    expect(s.packets[0]!.data.every(value => value === 0.125)).toBe(true);
    expect(s.diagnostics).toHaveLength(1);
    s.render(512, quantum);
    s.render(768, quantum);
    s.render(1024, quantum);
    expect(s.diagnostics).toMatchObject([
      { type: 'test-ready' },
      { type: 'test-clock', kind: 'late', currentFrame: 512, expectedFrame: 640, frames: 128 },
      { type: 'test-clock', kind: 'gap', currentFrame: 1024, expectedFrame: 896, frames: 128 },
    ]);
  });

  it('separates graph startup from an empty input after the first sample', () => {
    const s = sandbox(1, 512, 8, 'trace');
    const quantum = [new Float32Array(128).fill(0.125)];
    s.send({ type: 'state', epoch: 1, active: true, earliestFrame: 896 });
    s.render(896, []);

    for (let frame = 1024; frame < 1536; frame += 128) {
      s.render(frame, quantum);
    }

    expect(s.packets[0]).toMatchObject({
      startFrame: 1024,
      droppedFrames: 0,
      testStartupEmptyQuanta: 1,
      testClockDiagnostics: [],
    });

    s.render(1536, quantum);
    s.render(1664, []);

    for (let frame = 1792; frame < 2304; frame += 128) {
      s.render(frame, quantum);
    }

    expect(s.packets[1]).toMatchObject({
      startFrame: 1792,
      droppedFrames: 256,
      discontinuity: true,
      testClockDiagnostics: [
        { kind: 'empty', currentFrame: 1664 },
        { kind: 'gap', currentFrame: 1792, expectedFrame: 1664 },
      ],
    });
  });

  it('reports native clock and pool evidence on the original failing packet without changing its PCM', () => {
    const s = sandbox(1, 512, 8, 'trace');
    const quantum = [new Float32Array(128).fill(0.125)];
    s.send({ type: 'state', epoch: 7, active: true });

    for (let frame = 0; frame < 512; frame += 128) {
      s.render(frame, quantum);
    }

    expect(s.packets[0]).toMatchObject({ startFrame: 0, epoch: 7, sequence: 0, droppedFrames: 0, testClockProbe: true });
    expect(s.packets[0]!.data.every(value => value === 0.125)).toBe(true);
    s.render(384, quantum);

    for (let frame = 768; frame < 1280; frame += 128) {
      s.render(frame, quantum);
    }

    expect(s.packets).toHaveLength(2);
    expect(s.packets[1]).toMatchObject({
      startFrame: 768,
      epoch: 7,
      sequence: 1,
      droppedFrames: 256,
      discontinuity: true,
      testClockProbe: true,
      testClockDiagnostics: [
        { kind: 'late', currentFrame: 384, expectedFrame: 512, inputFrames: 128, freeBlocks: 7, filledFrames: 0 },
        { kind: 'gap', currentFrame: 768, expectedFrame: 640, inputFrames: 128, freeBlocks: 6, filledFrames: 128 },
      ],
    });
    expect(s.packets[1]!.data.every(value => value === 0.125)).toBe(true);
  });

  it.each([true, 'trace'] as const)('keeps the diagnostic clock aligned at startup and resume (%s)', probe => {
    const s = sandbox(1, 256, 4, probe);
    const quantum = [new Float32Array(128)];
    s.send({ type: 'state', epoch: 1, active: true, earliestFrame: 2944 });
    s.render(2432, quantum);
    s.render(3072, quantum);
    s.send({ type: 'state', epoch: 2, active: false });
    s.render(3200, quantum);
    s.send({ type: 'state', epoch: 3, active: true });
    s.render(3200, quantum);
    s.render(3456, quantum);
    s.send({ type: 'state', epoch: 4, active: true });
    s.render(3840, quantum);
    s.render(3968, quantum);
    expect(s.packets.map(packet => packet.startFrame)).toEqual([2944, 3328, 3840]);

    const events = probe === 'trace' ? s.packets.flatMap(packet => packet.testClockDiagnostics ?? []) : s.diagnostics.slice(1);
    expect(events).toMatchObject([
      { kind: 'late', currentFrame: 2432, expectedFrame: 2944 },
      { kind: 'late', currentFrame: 3200, expectedFrame: 3328 },
    ]);
  });

  it('keeps contiguous PCM when the native clock reports a quantum late', () => {
    const s = sandbox(1, 512, 8);
    s.send({ type: 'state', epoch: 1, active: true });
    // Every callback is the next render quantum. The clock misses its update for
    // quantum 4, then for quanta 9 to 11, and catches up afterwards.
    const clocks = [0, 1, 2, 3, 3, 5, 6, 7, 8, 8, 8, 8, 12, 13, 14, 15];

    for (const [index, clock] of clocks.entries()) {
      s.render(clock * 128, [Float32Array.from({ length: 128 }, (_, frame) => index * 128 + frame)]);
    }

    expect(s.packets).toHaveLength(4);

    for (const [index, packet] of s.packets.entries()) {
      expect(packet).toMatchObject({ startFrame: index * 512, sequence: index, droppedFrames: 0, discontinuity: index === 0 });
      expect(Array.from(packet.data)).toEqual(Array.from({ length: 512 }, (_, frame) => index * 512 + frame));
    }
  });

  it('accounts for a gap and a discarded partial block from the first observed input', () => {
    const s = sandbox(1, 512, 8);
    s.send({ type: 'state', epoch: 1, active: true });
    s.render(0, [new Float32Array(128).fill(9)]);

    for (let frame = 256; frame < 768; frame += 128) {
      s.render(frame, [new Float32Array(128).fill(1)]);
    }

    expect(s.packets).toHaveLength(1);
    expect(s.packets[0]).toMatchObject({ startFrame: 256, sequence: 0, droppedFrames: 256, discontinuity: true });
    expect(s.packets[0]!.data.every(value => value === 1)).toBe(true);
  });

  it('bounds a stale first timestamp by the graph time when capture was requested', () => {
    const s = sandbox(1, 256);
    s.send({ type: 'state', epoch: 1, active: true, earliestFrame: 2944 });
    s.render(2432, [new Float32Array(128).fill(1)]);
    s.render(3072, [new Float32Array(128).fill(2)]);
    expect(s.packets[0]).toMatchObject({ startFrame: 2944, droppedFrames: 0 });
    expect(s.packets[0]!.data[0]).toBe(1);
    expect(s.packets[0]!.data[128]).toBe(2);
  });

  it('tracks rendered input through pause and a late clock at resume', () => {
    const s = sandbox(1, 256, 8);
    const quantum = [new Float32Array(128)];
    s.send({ type: 'state', epoch: 1, active: true });
    s.render(0, quantum);
    s.send({ type: 'state', epoch: 2, active: false });
    s.render(128, quantum);
    s.send({ type: 'state', epoch: 3, active: true });

    for (const frame of [128, 128, 512, 640]) {
      s.render(frame, quantum);
    }

    expect(s.packets).toMatchObject([
      { startFrame: 256, droppedFrames: 0, discontinuity: true },
      { startFrame: 512, droppedFrames: 0, discontinuity: false },
    ]);
  });

  it('still reports a genuine gap that follows a late clock', () => {
    const s = sandbox(1, 512, 8);
    const quantum = [new Float32Array(128)];
    s.send({ type: 'state', epoch: 1, active: true });

    for (const frame of [0, 128, 256, 384, 384, 768, 896, 1024, 1152]) {
      s.render(frame, quantum);
    }

    // Quantum 512 was rendered with a late clock; 640 never arrived.
    expect(s.packets).toHaveLength(2);
    expect(s.packets[1]).toMatchObject({ startFrame: 768, sequence: 1, droppedFrames: 256, discontinuity: true });
  });

  it('discards partial blocks across missing input, render gaps and control epochs', () => {
    const s = sandbox(1);
    s.send({ type: 'state', epoch: 1, active: true });
    s.render(10, [Float32Array.of(9, 9)]);
    s.render(12, []);
    s.render(20, [Float32Array.of(1, 2, 3, 4)]);
    expect(s.packets[0]).toMatchObject({ startFrame: 20, droppedFrames: 10, discontinuity: true });
    s.render(32, [Float32Array.of(5, 6, 7, 8)]);
    expect(s.packets[1]).toMatchObject({ startFrame: 32, droppedFrames: 8, discontinuity: true });
    s.send({ type: 'state', epoch: 2, active: false });
    s.recycle(s.packets[0]);
    s.render(36, [new Float32Array(16)]);
    s.send({ type: 'state', epoch: 3, active: true });
    s.render(52, [Float32Array.of(1, 1)]);
    s.send({ type: 'state', epoch: 4, active: true });
    s.render(54, [Float32Array.of(2, 2, 2, 2)]);
    expect(s.packets).toHaveLength(3);
    expect(s.packets[2]).toMatchObject({ epoch: 4, sequence: 0, startFrame: 54, droppedFrames: 0, discontinuity: true });
    expect(Array.from(s.packets[2].data)).toEqual([2, 2, 2, 2]);
    s.send({ type: 'destroy' });
    expect(s.render(58, [])).toBe(false);
  });
});
