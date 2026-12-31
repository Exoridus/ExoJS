import { getAudioContext, registerAudioWorkletProcessor } from '@codexo/exojs/audio';
import { userEvent } from 'vitest/browser';

import captureSource from '../../../../src/audio/dsp/worklets/pcm-capture.worklet.ts?worklet';
import probeSource from '../fixtures/pcm-clock-probe.worklet.ts?worklet';

interface Packet {
  type: 'data';
  data: Float32Array<ArrayBuffer>;
  slot: number;
  ticket: number;
  startFrame: number;
  epoch: number;
  sequence: number;
  droppedFrames: number;
  discontinuity: boolean;
}

interface ClockAnomaly {
  type: 'test-clock';
  kind: 'late' | 'gap' | 'empty';
  currentFrame: number;
  currentTime: number;
  expectedFrame: number;
  frames: number;
}

it('captures a native audio-clock control without an ExoJS instrument, transport or mixer', async () => {
  const context = getAudioContext();
  const rate = context.sampleRate;
  const button = document.createElement('button');
  document.body.append(button);
  const tap = context.createGain();
  const silence = context.createConstantSource();
  const input = context.createBufferSource();
  const buffer = context.createBuffer(1, Math.ceil(rate), rate);
  const reference = buffer.getChannelData(0);
  const sampleFrames = buffer.length;

  for (let frame = 0; frame < reference.length; frame++) {
    reference[frame] = (frame + 1) / 131072;
  }

  input.buffer = buffer;
  silence.offset.value = 0;
  silence.connect(tap);
  input.connect(tap);
  const prefix = 128;
  const observed = new Float32Array(prefix + sampleFrames + 512);
  const coverage = new Uint8Array(observed.length);
  const trace: Array<Omit<Packet, 'type' | 'data' | 'slot' | 'ticket'>> = [];
  const anomalies: ClockAnomaly[] = [];
  const errors: string[] = [];
  let node: AudioWorkletNode | undefined;
  let firstFrame = Infinity;
  let through = 0;
  let started = false;
  let silenceStarted = false;
  let ready = false;
  let maximumError: number | null = null;

  try {
    await userEvent.click(button);
    await context.resume();
    const name = 'exojs-pcm-capture-clock-probe';
    await registerAudioWorkletProcessor(context, name, `${probeSource}\n${captureSource}`);
    node = new AudioWorkletNode(context, name, {
      numberOfInputs: 1,
      numberOfOutputs: 0,
      channelCount: 1,
      channelCountMode: 'clamped-max',
      channelInterpretation: 'discrete',
      processorOptions: { channels: 1, blockFrames: 512, poolSize: 8 },
    });
    const port = node.port;
    node.onprocessorerror = () => errors.push('Native capture control processor failed.');

    port.onmessage = (event: MessageEvent<Packet | ClockAnomaly | { type: 'test-ready' }>) => {
      const packet = event.data;

      if (packet.type === 'test-ready') {
        ready = true;

        return;
      }

      if (packet.type === 'test-clock') {
        anomalies.push(packet);

        return;
      }

      const { data, slot, ticket, startFrame, epoch, sequence, droppedFrames, discontinuity } = packet;
      trace.push({ startFrame, epoch, sequence, droppedFrames, discontinuity });
      through = startFrame + data.length;
      const from = Math.max(startFrame, firstFrame);
      const end = Math.min(through, firstFrame + observed.length);

      if (end > from) {
        observed.set(data.subarray(from - startFrame, end - startFrame), from - firstFrame);
        coverage.fill(1, from - firstFrame, end - firstFrame);
      }

      port.postMessage({ type: 'recycle', slot, ticket, data }, [data.buffer]);
    };

    silence.start();
    silenceStarted = true;
    tap.connect(node);
    await expect.poll(() => ready, { timeout: 5000 }).toBe(true);
    port.postMessage({ type: 'state', epoch: 1, active: true });
    const startFrame = Math.ceil((context.currentTime + 0.2) * rate) + 17;
    firstFrame = startFrame - prefix;
    input.start(startFrame / rate);
    started = true;
    await expect.poll(() => through, { timeout: 5000 }).toBeGreaterThanOrEqual(firstFrame + observed.length);
    maximumError = 0;

    for (let frame = 0; frame < observed.length; frame++) {
      const expected = frame >= prefix && frame < prefix + sampleFrames ? (frame - prefix + 1) / 131072 : 0;
      maximumError = Math.max(maximumError, Math.abs(observed[frame]! - expected));
    }

    expect(errors).toEqual([]);
    expect(anomalies.filter(anomaly => anomaly.kind !== 'late')).toEqual([]);
    expect(trace[0]).toMatchObject({ epoch: 1, sequence: 0, droppedFrames: 0, discontinuity: true });

    for (let index = 1; index < trace.length; index++) {
      expect(trace[index]).toEqual({
        epoch: 1,
        sequence: index,
        startFrame: trace[index - 1]!.startFrame + 512,
        droppedFrames: 0,
        discontinuity: false,
      });
    }

    expect(coverage.every(value => value === 1)).toBe(true);
    expect(maximumError).toBeLessThan(0.000001);
  } finally {
    console.info(
      `pcm-clock-control ${JSON.stringify({ sampleRate: rate, firstFrame, through, maximumError, coveredFrames: coverage.reduce((count, value) => count + value, 0), anomalies, errors, trace })}`,
    );

    if (node) {
      node.port.onmessage = null;
      node.onprocessorerror = null;
      node.port.postMessage({ type: 'destroy' });
      node.port.close();
      node.disconnect();
    }

    if (started) {
      input.stop();
    }

    if (silenceStarted) {
      silence.stop();
    }

    input.disconnect();
    silence.disconnect();
    tap.disconnect();
    button.remove();
  }
});
