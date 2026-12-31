import beatDetectorWorkletSource from '../../../../src/audio/dsp/worklets/beat-detector.worklet.ts?worklet';

interface AnalysisMessage {
  type: string;
  epoch: number;
  audioTime: number;
  analysisTime: number;
  detectedAtAudioTime: number;
  strength: number;
}

describe('native beat intelligence', () => {
  it.each([44_100, 48_000, 96_000])('tracks an independent analytic tempo ramp and onset clock at %i Hz', async sampleRate => {
    const duration = 16;
    const context = new OfflineAudioContext(1, duration * sampleRate, sampleRate);
    const url = URL.createObjectURL(new Blob([beatDetectorWorkletSource], { type: 'application/javascript' }));

    try {
      await context.audioWorklet.addModule(url);
    } finally {
      URL.revokeObjectURL(url);
    }

    const node = new AudioWorkletNode(context, 'exojs-beat-detector', {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      processorOptions: { epoch: 7 },
    });
    const buffer = context.createBuffer(1, duration * sampleRate, sampleRate);
    const pcm = buffer.getChannelData(0);
    const reference: number[] = [];

    for (let beat = 0; ; beat++) {
      // Integral of BPM(t) = 96 + 3t, inverted independently of the detector.
      const time = (-96 + Math.sqrt(96 ** 2 + 360 * beat)) / 3 + 0.173;

      if (time >= duration - 0.5) {
        break;
      }

      reference.push(time);
      const start = Math.round(time * sampleRate);

      for (let offset = 0; offset < sampleRate * 0.02; offset++) {
        pcm[start + offset] = 0.8 * Math.exp(-offset / (sampleRate * 0.004)) * Math.cos((offset * 2 * Math.PI * 1200) / sampleRate);
      }
    }

    const messages: AnalysisMessage[] = [];
    let finish: () => void;
    const finished = new Promise<void>(resolve => {
      finish = resolve;
    });
    const failed = new Promise<never>((_resolve, reject) => {
      node.onprocessorerror = () => reject(new Error('Native beat worklet failed.'));
    });

    node.port.onmessage = event => {
      const message = event.data as AnalysisMessage;
      messages.push(message);

      if (message.type === 'state' && message.analysisTime > duration - 0.2) {
        finish();
      }
    };

    try {
      node.connect(context.destination);
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(node);
      source.start();
      await Promise.race([Promise.all([context.startRendering(), finished]), failed]);
      const beats = messages.filter(message => message.type === 'beat');
      const onsets = messages.filter(message => message.type === 'onset');
      const matched = new Set<number>();

      for (const beat of beats) {
        const index = reference.findIndex((time, index) => !matched.has(index) && Math.abs(time - beat.audioTime) <= 0.07);

        if (index >= 0) {
          matched.add(index);
        }
      }

      expect((2 * matched.size) / (beats.length + reference.length)).toBeGreaterThan(0.85);
      expect(onsets.length).toBeGreaterThan(reference.length * 0.9);
      expect(messages.every(message => message.epoch === 7)).toBe(true);
      expect(onsets.every(onset => onset.audioTime <= onset.detectedAtAudioTime && onset.strength > 0)).toBe(true);
      expect(onsets.every(onset => onset.detectedAtAudioTime - onset.audioTime <= 512 / sampleRate + 1e-9)).toBe(true);
    } finally {
      node.port.postMessage({ type: 'destroy' });
      node.port.close();
      node.disconnect();
    }
  });
});
