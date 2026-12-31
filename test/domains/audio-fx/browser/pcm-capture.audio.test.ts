import captureSource from '../../../../src/audio/dsp/worklets/pcm-capture.worklet.ts?worklet';
import fenceSource from '../fixtures/pcm-fence.worklet.ts?worklet';

describe('PCM capture in Web Audio', () => {
  it.each([44100, 48000])('captures discrete stereo at %s Hz without monitoring or modifying an existing route', async rate => {
    const context = new OfflineAudioContext(2, 1024, rate);
    const moduleUrl = URL.createObjectURL(new Blob([fenceSource, '\n', captureSource], { type: 'application/javascript' }));

    try {
      await context.audioWorklet.addModule(moduleUrl);
    } finally {
      URL.revokeObjectURL(moduleUrl);
    }

    const input = context.createBufferSource();
    const audio = context.createBuffer(2, 1024, rate);

    for (let frame = 0; frame < audio.length; ++frame) {
      audio.getChannelData(0)[frame] = frame / 1024;
      audio.getChannelData(1)[frame] = -frame / 2048;
    }

    input.buffer = audio;
    const capture = new AudioWorkletNode(context, 'exojs-pcm-capture', {
      numberOfInputs: 1,
      numberOfOutputs: 0,
      channelCount: 2,
      channelCountMode: 'clamped-max',
      channelInterpretation: 'discrete',
      processorOptions: { channels: 2, blockFrames: 300, poolSize: 2 },
    });
    input.connect(capture);
    // An independent source proves the destination still receives its original audio, with no captured input mixed in.
    const reference = context.createConstantSource();
    reference.offset.value = 0.125;
    reference.connect(context.destination);
    let resolveFence!: () => void;
    const fence = new Promise<void>(resolve => {
      resolveFence = resolve;
    });
    let resolveBlocks!: () => void;
    const blocks = new Promise<void>(resolve => {
      resolveBlocks = resolve;
    });
    const failed = new Promise<never>((_resolve, reject) => {
      capture.onprocessorerror = () => reject(new Error('PCM capture worklet failed'));
    });
    const received: Array<{ data: Float32Array<ArrayBuffer>; startFrame: number; sequence: number; epoch: number }> = [];

    capture.port.onmessage = event => {
      if (event.data.type === 'test-fence') {
        resolveFence();
      } else {
        received.push(event.data);

        if (received.length === 2) {
          resolveBlocks();
        }
      }
    };

    try {
      capture.port.postMessage({ type: 'state', epoch: 7, active: true });
      capture.port.postMessage({ type: 'test-fence' });
      await Promise.race([fence, failed]);
      input.start();
      reference.start();
      const rendered = await Promise.race([context.startRendering(), failed]);
      await Promise.race([blocks, failed]);
      expect(received).toHaveLength(2);

      for (const [index, block] of received.entries()) {
        expect(block).toMatchObject({ startFrame: index * 300, sequence: index, epoch: 7 });

        for (let channel = 0; channel < 2; ++channel) {
          expect(block.data.slice(channel * 300, (channel + 1) * 300)).toEqual(
            audio.getChannelData(channel).slice(index * 300, (index + 1) * 300),
          );
        }
      }

      for (let channel = 0; channel < 2; ++channel) {
        expect(rendered.getChannelData(channel).every(value => value === 0.125)).toBe(true);
      }
    } finally {
      capture.port.postMessage({ type: 'destroy' });
      capture.port.close();
      input.disconnect();
      reference.disconnect();
    }
  });
});
