import { PitchEstimator, type PitchObservation } from '../src/dsp/PitchEstimator';
import source from '../src/workers/pitch.worker.ts?worker';

describe('bundled pitch worker', () => {
  it('matches external PCM bit-for-bit, returns transfer ownership and clears overlap after a generation change', () => {
    const replies: Array<{ data: { observation?: PitchObservation; samples?: Float32Array } }> = [];
    const scope = {
      onmessage: null as ((event: { data: unknown }) => void) | null,
      postMessage(data: { observation?: PitchObservation; samples?: Float32Array }, options?: { transfer: Transferable[] }): void {
        const cloned = structuredClone(data, options);
        replies.push({ data: cloned });
      },
    };
    vi.stubGlobal('onmessage', null);
    vi.stubGlobal('postMessage', scope.postMessage);

    try {
      eval(source);
      const send = (data: unknown): void => (globalThis as unknown as typeof scope).onmessage!({ data });
      send({ type: 'init', sampleRate: 48000, options: {} });
      const offline = new PitchEstimator(48000);
      const samples = Float32Array.from({ length: offline.windowSize }, (_, i) => 0.4 * Math.sin((i * 2 * Math.PI * 223.45) / 48000));
      const expected: PitchObservation[] = [];
      offline.push(samples, frame => expected.push({ ...frame }), 870);
      send({ type: 'samples', generation: 1, startFrame: 870, samples });
      expect(samples.byteLength).toBe(0);
      expect(replies[1]!.data.observation).toEqual(expected[0]);
      const tail = replies[1]!.data.samples!.slice(0, offline.hopSize);
      send({ type: 'samples', generation: 2, startFrame: 870 + offline.windowSize, samples: tail });
      expect(replies[2]!.data.observation).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
