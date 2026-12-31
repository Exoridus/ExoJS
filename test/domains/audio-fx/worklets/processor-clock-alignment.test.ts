interface Processor {
  port: { onmessage(event: { data: unknown }): void };
  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean;
}

type ProcessorConstructor = new (options: { processorOptions: Record<string, number> }) => Processor;

afterEach(() => vi.unstubAllGlobals());

it('keeps scheduled samples, recording timestamps and analysis aligned through stale clocks and a real gap', async () => {
  const constructors = new Map<string, ProcessorConstructor>();
  const packets: unknown[] = [];
  vi.stubGlobal('sampleRate', 48000);
  vi.stubGlobal('currentFrame', 128);
  vi.stubGlobal('registerProcessor', (name: string, ctor: ProcessorConstructor) => constructors.set(name, ctor));
  vi.stubGlobal(
    'AudioWorkletProcessor',
    class {
      public port = {
        onmessage: null,
        postMessage(message: { type: string; data: Float32Array }, transfer: ArrayBuffer[] = []) {
          if (message.type === 'data') {
            const packet = structuredClone(message, { transfer });
            packets.push({ ...packet, data: Float32Array.from(packet.data) });
          }
        },
      };
    },
  );

  // Load the processors in a single global scope so one render quantum drives all three clocks.
  await vi.importActual('../../../../src/audio/dsp/worklets/pcm-stream.worklet.ts');
  await vi.importActual('../../../../src/audio/dsp/worklets/pcm-capture.worklet.ts');
  await vi.importActual('../../../../src/audio/dsp/worklets/beat-detector.worklet.ts');

  const Stream = constructors.get('exojs-pcm-stream')!;
  const Capture = constructors.get('exojs-pcm-capture')!;
  const Detector = constructors.get('exojs-beat-detector')!;
  const stream = new Stream({ processorOptions: { channels: 1, capacityFrames: 512, earliestFrame: 256 } });
  const capture = new Capture({ processorOptions: { channels: 1, blockFrames: 128, poolSize: 5 } });
  const detector = new Detector({ processorOptions: { earliestFrame: 256 } });
  const samples = Float32Array.from({ length: 512 }, (_, index) => (index + 1) / 512);
  stream.port.onmessage({ data: { type: 'write', data: samples } });
  stream.port.onmessage({ data: { type: 'start', time: 384 / 48000 } });
  capture.port.onmessage({ data: { type: 'state', active: true, epoch: 1, earliestFrame: 256 } });

  const render = (frame: number): void => {
    vi.stubGlobal('currentFrame', frame);
    const output = [[new Float32Array(128)]];
    expect(stream.process([], output)).toBe(true);
    expect(capture.process(output, [])).toBe(true);
    expect(detector.process(output, [])).toBe(true);
  };

  render(128);
  render(128);
  render(512);
  expect(detector).toMatchObject({ _sampleCount: 384, _frameOffset: 256 });
  render(768);
  expect(detector).toMatchObject({ _sampleCount: 128, _frameOffset: 768 });
  capture.port.onmessage({ data: { type: 'state', active: false, epoch: 2 } });
  detector.port.onmessage({ data: { type: 'reset', epoch: 2, stopped: true } });
  render(896);
  expect(detector).toMatchObject({ _sampleCount: 0 });
  capture.port.onmessage({ data: { type: 'state', active: true, epoch: 3 } });
  detector.port.onmessage({ data: { type: 'reset', epoch: 3, stopped: false } });
  stream.port.onmessage({ data: { type: 'write', data: samples.slice(0, 128) } });
  render(896);
  expect(detector).toMatchObject({ _sampleCount: 128, _frameOffset: 1024 });
  expect(detector.process([], [])).toBe(true);
  expect(detector).toMatchObject({ _sampleCount: 0 });
  detector.port.onmessage({ data: { type: 'reset', epoch: 4, earliestFrame: 2944 } });
  detector.port.onmessage({ data: { type: 'reset', epoch: 3, earliestFrame: 4096 } });
  const input = [[new Float32Array(128)]];
  vi.stubGlobal('currentFrame', 2432);
  expect(detector.process(input, [])).toBe(true);
  vi.stubGlobal('currentFrame', 3072);
  expect(detector.process(input, [])).toBe(true);
  expect(detector).toMatchObject({ _sampleCount: 256, _frameOffset: 2944 });
  expect(packets).toMatchObject([
    { startFrame: 256, data: new Float32Array(128), droppedFrames: 0 },
    { startFrame: 384, data: samples.slice(0, 128), droppedFrames: 0, discontinuity: false },
    { startFrame: 512, data: samples.slice(128, 256), droppedFrames: 0, discontinuity: false },
    { startFrame: 768, data: samples.slice(256, 384), droppedFrames: 128, discontinuity: true },
    { startFrame: 1024, data: samples.slice(0, 128), droppedFrames: 0, epoch: 3, discontinuity: true },
  ]);
});
