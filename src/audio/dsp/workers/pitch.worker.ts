import { PitchEstimator, type PitchEstimatorOptions, type PitchObservation } from '../processors/PitchEstimator';

type Request =
  | { type: 'init'; sampleRate: number; options: PitchEstimatorOptions }
  | { type: 'samples'; generation: number; startFrame: number; samples: Float32Array<ArrayBuffer> };

let estimator: PitchEstimator;
let generation: number | null = null;
const observations: PitchObservation[] = [];

const observe = (frame: PitchObservation): void => {
  observations.push({ ...frame });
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
  estimator.push(request.samples, observe, request.startFrame);
  globalThis.postMessage(
    { type: 'result', generation, samples: request.samples, epoch: estimator.epoch, observations },
    { transfer: [request.samples.buffer] },
  );
  observations.length = 0;
};
