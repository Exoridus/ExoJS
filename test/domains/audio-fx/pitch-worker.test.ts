import { Time } from '@codexo/exojs';

import { PitchEstimator, type PitchObservation } from '../../../src/audio/dsp/processors/PitchEstimator';
import source from '../../../src/audio/dsp/workers/pitch.worker.ts?worker';
import { MelodyMatcher } from '../../../src/audio/music/MelodyMatcher';
import { MelodyReference } from '../../../src/audio/music/MelodyReference';

interface BlockResult {
  type: 'result';
  epoch: number;
  observations: PitchObservation[];
  samples: Float32Array;
}

const createWorker = (receive: (result: BlockResult) => void): ((data: unknown) => void) => {
  vi.stubGlobal('onmessage', null);
  vi.stubGlobal('postMessage', (data: BlockResult | { type: 'ready' }, options?: { transfer: Transferable[] }): void => {
    if (data.type === 'result') {
      receive(structuredClone(data, options));
    }
  });
  eval(source);

  return (data: unknown): void => (globalThis as unknown as { onmessage: (event: { data: unknown }) => void }).onmessage({ data });
};

describe('bundled pitch worker', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('matches external PCM bit-for-bit, returns transfer ownership and clears overlap after a generation change', () => {
    const replies: BlockResult[] = [];
    const send = createWorker(reply => replies.push(reply));
    send({ type: 'init', sampleRate: 48000, options: {} });
    const offline = new PitchEstimator(48000);
    const samples = Float32Array.from({ length: offline.windowSize }, (_, i) => 0.4 * Math.sin((i * 2 * Math.PI * 223.45) / 48000));
    const expected: PitchObservation[] = [];
    offline.push(samples, frame => expected.push({ ...frame }), 870);
    send({ type: 'samples', generation: 1, startFrame: 870, samples });
    expect(samples.byteLength).toBe(0);
    expect(replies[0]!.observations).toEqual(expected);
    const tail = replies[0]!.samples.slice(0, offline.hopSize);
    send({ type: 'samples', generation: 2, startFrame: 870 + offline.windowSize, samples: tail });
    expect(replies[1]!.observations).toEqual([]);
    expect(replies[1]!.epoch).toBeGreaterThan(replies[0]!.epoch);
  });

  it.each([
    { rate: 8000, hop: 96, block: 256 },
    { rate: 48000, hop: 144, block: 480 },
  ])('preserves all matcher evidence for $hop-frame hops in $block-frame capture blocks', ({ rate, hop, block }) => {
    const chart = new MelodyReference([{ start: Time.seconds(0), end: Time.seconds(1), midi: 69 }]);
    const live = new MelodyMatcher(chart);
    const direct = new MelodyMatcher(chart);
    const estimator = new PitchEstimator(rate, { hopSize: hop });
    let last = -1;
    const send = createWorker(result => {
      expect(result.observations.length).toBeLessThanOrEqual(Math.ceil(block / hop));

      for (const obs of result.observations) {
        expect(obs.sequence).toBe(++last);
        live.observe(obs);
      }
    });
    send({ type: 'init', sampleRate: rate, options: { hopSize: hop } });

    for (let startFrame = 0; startFrame + block <= rate; startFrame += block) {
      const samples = Float32Array.from({ length: block }, (_, i) => 0.5 * Math.sin((2 * Math.PI * 440 * (startFrame + i)) / rate));
      estimator.push(samples, obs => direct.observe(obs), startFrame);
      send({ type: 'samples', generation: 0, startFrame, samples });
    }

    expect(direct.result(0).correctSeconds).toBeGreaterThan(0.9);
    expect(live.result(0)).toEqual(direct.result(0));
  });
});
