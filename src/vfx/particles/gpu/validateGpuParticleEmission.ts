import type { GpuParticleEmissionOptions } from '#vfx/particles/GpuParticleProgram';

const uint32 = (value: number): boolean => Number.isInteger(value) && value >= 0 && value <= 0xffffffff;

/** Validate before mutating either a pending host command list or the device staging buffer. @internal */
export const validateGpuParticleEmission = (capacity: number, stages: number, count: number, options: GpuParticleEmissionOptions): void => {
  const stage = options.stage ?? 0;
  const seed = options.seed ?? 0;

  if (!uint32(count) || count > capacity || !uint32(stage) || stage >= stages || !uint32(seed)) {
    throw new RangeError('emitGpu requires a bounded count, valid stage and uint32 seed.');
  }

  const values = [options.x ?? 0, options.y ?? 0, options.velocityX ?? 0, options.velocityY ?? 0];

  if (values.some(value => !Number.isFinite(value) || Math.abs(value) > 1e20)) {
    throw new RangeError('emitGpu requires finite bounded coordinates.');
  }

  if (options.fromShape === true && options.fromSurface === true) {
    throw new RangeError('emitGpu samples either a shape field or a surface, not both.');
  }
};
