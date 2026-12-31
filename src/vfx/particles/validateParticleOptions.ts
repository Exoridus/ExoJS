import type { Rectangle } from '#math/Rectangle';

import { QuadParticles } from '#vfx/particles/renderModes/QuadParticles';

import type { ParticleSystemOptions } from './ParticleSystem';

/** Validate incompatible execution strategies before allocating simulation resources. @internal */
export const validateParticleOptions = (
  options: ParticleSystemOptions,
  frames: readonly Rectangle[] | null,
  populationCapacity: number,
): { capacity: number; depth: number } => {
  if (populationCapacity <= 0 || !Number.isInteger(populationCapacity)) {
    throw new Error(`ParticleSystem capacity must be a positive integer (got ${populationCapacity}).`);
  }

  validateGpuOptions(options, frames, populationCapacity);
  const capacity = options.eventCapacity ?? 256;
  const depth = options.maxEventDepth ?? 4;

  if (!Number.isSafeInteger(capacity) || capacity <= 0 || !Number.isInteger(depth) || depth < 1 || depth > 65535) {
    throw new RangeError('Particle event capacity must be positive and maxEventDepth must be in 1..65535.');
  }

  return { capacity, depth };
};

const validateGpuOptions = (options: ParticleSystemOptions, frames: readonly Rectangle[] | null, populationCapacity: number): void => {
  if (options.gpuProgram !== undefined && populationCapacity > 1_048_576) {
    throw new RangeError('GPU particle capacity cannot exceed 1048576.');
  }

  if (
    options.gpuProgram !== undefined &&
    (options.simulation === 'cpu' ||
      (options.render !== undefined && !(options.render instanceof QuadParticles) && options.render.gpuTrail === null) ||
      (frames !== null && frames.length > 1))
  ) {
    throw new Error('GpuParticleProgram requires WebGPU quad or GPU trail rendering and a single texture frame.');
  }

  if (options.gpuProgram === undefined && options.render?.gpuTrail !== undefined && options.render.gpuTrail !== null) {
    throw new Error('GpuTrailParticles requires a device-owned GpuParticleProgram.');
  }
};
