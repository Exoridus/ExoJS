// Side-effect-free public API for @codexo/exojs/vfx.
// No registration is performed on import.

export * from '#vfx/particles/distributions/index';
export type { ParticleEvent, ParticleEventTrigger } from '#vfx/particles/events/ParticleEvent';
export { ParticleEventModule } from '#vfx/particles/events/ParticleEventModule';
export { GpuParticleCheckpoint } from '#vfx/particles/gpu/GpuParticleCheckpoint';
export { ParticleModuleKeyCollisionError } from '#vfx/particles/gpu/ParticleModuleKeyCollisionError';
export type {
  GpuParticleAdaptationOptions,
  GpuParticleAdaptationStats,
  GpuParticleBounds,
  GpuParticleHiddenPolicy,
} from './GpuParticleAdaptation';
export { GpuParticleAdaptation } from './GpuParticleAdaptation';
export type { GpuParticleFieldBindings, GpuParticleFieldSource, GpuParticleFluidExchange } from './GpuParticleFieldBindings';
export {
  type GpuParticleAttributes,
  type GpuParticleAttributeType,
  type GpuParticleDiagnostics,
  type GpuParticleEmissionOptions,
  type GpuParticleEvent,
  GpuParticleProgram,
  type GpuParticleProgramOptions,
  type GpuParticleRange,
  type GpuParticleStage,
} from './GpuParticleProgram';
export * from '#vfx/particles/modules/index';
export { ParticleRenderOutput, type ParticleRenderOutputOptions } from './ParticleRenderOutput';
export type { ParticlesExtensionOptions } from './particlesExtension';
export { createParticlesExtension, particlesExtension } from './particlesExtension';
export type {
  ParticleBatch,
  ParticleDeathContext,
  ParticleEmitter,
  ParticleRotationChannel,
  ParticleTimingChannel,
  ParticleVectorChannel,
  ParticleVectorWriter,
  ParticleWriter,
} from './ParticleStorage';
export type { ParticleSystemOptions } from './ParticleSystem';
export { ParticleSystem } from './ParticleSystem';
export { GpuTrailParticles, type GpuTrailParticlesOptions } from '#vfx/particles/renderModes/GpuTrailParticles';
export type { MeshParticlesOptions } from '#vfx/particles/renderModes/MeshParticles';
export { MeshParticles } from '#vfx/particles/renderModes/MeshParticles';
export type { ParticleBufferLayoutOptions } from '#vfx/particles/renderModes/ParticleBufferLayout';
export { ParticleBufferLayout } from '#vfx/particles/renderModes/ParticleBufferLayout';
export { ParticleMaterial } from '#vfx/particles/renderModes/ParticleMaterial';
export { ParticleRenderMode } from '#vfx/particles/renderModes/ParticleRenderMode';
export { QuadParticles } from '#vfx/particles/renderModes/QuadParticles';
export type { RibbonParticlesOptions } from '#vfx/particles/renderModes/RibbonParticles';
export { RibbonParticles } from '#vfx/particles/renderModes/RibbonParticles';
export type { TrailParticlesOptions } from '#vfx/particles/renderModes/TrailParticles';
export { TrailParticles } from '#vfx/particles/renderModes/TrailParticles';
export type {
  ParticlePathOptions,
  ParticlePixelOptions,
  ParticlePixelSource,
  ParticleSurfaceOptions,
} from '#vfx/particles/sampling/ParticleShape';
export { ParticleShape } from '#vfx/particles/sampling/ParticleShape';
export type { ParticleSurfaceSource } from '#vfx/particles/sampling/ParticleSurface';
export type { ShapeCorrespondenceOptions } from '#vfx/particles/sampling/ShapeCorrespondence';
export { ShapeCorrespondence } from '#vfx/particles/sampling/ShapeCorrespondence';
export type { SweptTrailOptions } from '#vfx/particles/trails/SweptTrail';
export { SweptTrail } from '#vfx/particles/trails/SweptTrail';
