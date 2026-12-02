import { PitchEstimator, type PitchEstimatorOptions, type PitchObservation } from '../dsp/PitchEstimator';

type Request =
  | { type: 'init'; sampleRate: number; options: PitchEstimatorOptions }
  | { type: 'samples'; generation: number; startFrame: number; samples: Float32Array<ArrayBuffer> };

let estimator: PitchEstimator;
let generation: number | null = null;
let latest: PitchObservation | null = null;
const currentObservation = (): PitchObservation | null => (latest?.epoch === estimator.epoch ? latest : null);

const observe = (frame: PitchObservation): void => {
  latest = frame;
};

globalThis.onmessage = (event: MessageEvent<Request>): void => {
  const request = event.data;

  if (request.type === 'init') {
    estimator = new PitchEstimator(request.sampleRate, request.options);
    globalThis.postMessage({ type: 'ready' });

    return;
  }

  if (generation !== null && generation !== request.generation) {
    estimator.reset();
  }

  generation = request.generation;
  latest = null;
  estimator.push(request.samples, observe, request.startFrame);
  globalThis.postMessage(
    { type: 'result', generation, samples: request.samples, observation: currentObservation() },
    { transfer: [request.samples.buffer] },
  );
};
