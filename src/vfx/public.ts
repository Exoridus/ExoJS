export { ComputePressure, type ComputePressureOptions, type ComputePressureStrategy } from './ComputePressure';
export type { DistortionFieldOptions, DistortionMapOptions } from './DistortionField';
export { DistortionField } from './DistortionField';
export type { DistortionPassOptions } from './DistortionPass';
export { DistortionPass } from './DistortionPass';
export type { DistortionKind, DistortionSourceOptions } from './DistortionSource';
export { DistortionSource } from './DistortionSource';
export type { FeedbackFieldOptions, FeedbackFieldStats } from './FeedbackField';
export { FeedbackField } from './FeedbackField';
export type { FluidFieldOptions, FluidFieldStats, FluidPressureSolver, FluidTransport } from './FluidField';
export { FluidField } from './FluidField';
export type { FluidObstacleOptions } from './FluidObstacle';
export { FluidObstacle } from './FluidObstacle';
export { FluidParticleCoupling, type FluidParticleCouplingOptions } from './FluidParticleCoupling';
export type { FluidDisplayMode, FluidRendererOptions } from './FluidRenderer';
export { FluidRenderer } from './FluidRenderer';
export type { FluidSourceOptions } from './FluidSource';
export { FluidSource } from './FluidSource';
export type { GpuFieldBounds, GpuFieldLayout, GpuFieldOptions, GpuFieldUnits } from './GpuField';
export { GpuField } from './GpuField';
export { MacCormackAdvection } from './MacCormackAdvection';
export type { MultigridPressureOptions } from './MultigridPressure';
export { MultigridPressure } from './MultigridPressure';
export type { OpticalGlowMode, OpticalGlowOptions } from './OpticalGlow';
export { OpticalGlow } from './OpticalGlow';
export type { RefractionFilterOptions } from './RefractionFilter';
export { RefractionFilter } from './RefractionFilter';
// Particle classes keep their canonical implementation and lazy native bindings.
export * from '#vfx/composition/index';
export { DensitySurface, type DensitySurfaceOptions } from './DensitySurface';
export { EnergyBeam, type EnergyBeamOptions } from './EnergyBeam';
export { type Metaball, MetaballField, type MetaballFieldOptions } from './MetaballField';
export { ParticleFieldContribution, type ParticleFieldContributionOptions } from './ParticleFieldContribution';
export { SignedDistanceField, type SignedDistanceFieldMask, type SignedDistanceFieldOptions } from './SignedDistanceField';
export { BurnAwaySceneTransition } from '#vfx/transitions/BurnAwaySceneTransition';
export { ParticleDissolveSceneTransition } from '#vfx/transitions/ParticleDissolveSceneTransition';
export type { ParticleMorphSceneTransitionOptions } from '#vfx/transitions/ParticleMorphSceneTransition';
export { ParticleMorphSceneTransition } from '#vfx/transitions/ParticleMorphSceneTransition';
export { ParticleReconstructSceneTransition } from '#vfx/transitions/ParticleReconstructSceneTransition';
export type { ParticleSceneTransitionOptions } from '#vfx/transitions/ParticleSceneTransition';
export { PixelDissolveSceneTransition } from '#vfx/transitions/PixelDissolveSceneTransition';
export { PortalSceneTransition } from '#vfx/transitions/PortalSceneTransition';
export {
  ProceduralSceneTransition,
  type ProceduralSceneTransitionOptions,
  type ProceduralTransitionStyle,
} from '#vfx/transitions/ProceduralSceneTransition';
export { StarIrisSceneTransition } from '#vfx/transitions/StarIrisSceneTransition';
export * from '#vfx/particles/index';
