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
export * from './composition';
export * from './composition/spatial';
export { DensitySurface, type DensitySurfaceOptions } from './DensitySurface';
export { EnergyBeam, type EnergyBeamOptions } from './EnergyBeam';
export { type Metaball, MetaballField, type MetaballFieldOptions } from './MetaballField';
export { ParticleFieldContribution, type ParticleFieldContributionOptions } from './ParticleFieldContribution';
export { SignedDistanceField, type SignedDistanceFieldMask, type SignedDistanceFieldOptions } from './SignedDistanceField';
export type {
  ParticleCollisionContact3D,
  ParticleCollisionOptions3D,
  ParticleCollisionVector3,
} from './spatial/collision/ParticleColliders3D';
export { ParticleColliders3D, ParticleCollisionFlag3D } from './spatial/collision/ParticleColliders3D';
export type { MorphLookup3D, MorphToShapeOptions3D, MorphWriteOptions3D } from './spatial/MorphToShape3D';
export { MorphToShape3D } from './spatial/MorphToShape3D';
export { type DistortionMode3D, DistortionSource3D, type DistortionSourceOptions3D } from './spatial/optical/DistortionSource3D';
export { ParticleCheckpoint3D } from './spatial/ParticleCheckpoint3D';
export type {
  ParticleGeometryOptions3D,
  ParticleMeshOptions3D,
  ParticlePathOptions3D,
  ParticlePrimitiveOptions3D,
  ParticleShapeData3D,
  ParticleSurfaceOptions3D,
} from './spatial/ParticleShape3D';
export { ParticleShape3D } from './spatial/ParticleShape3D';
export { ParticleSystem3D } from './spatial/ParticleSystem3D';
export type {
  ParticleDiagnostics3D,
  ParticleEmission3D,
  ParticleSnapshot3D,
  ParticleSubEmission3D,
  ParticleSystemOptions3D,
} from './spatial/particleTypes3D';
export type {
  ShapeCorrespondenceData3D,
  ShapeCorrespondenceOptions3D,
  ShapeCorrespondenceStrategy3D,
} from './spatial/ShapeCorrespondence3D';
export { ShapeCorrespondence3D } from './spatial/ShapeCorrespondence3D';
export type { EnergyBeamOptions3D } from './spatial/trails/EnergyBeam3D';
export { EnergyBeam3D } from './spatial/trails/EnergyBeam3D';
export type { RibbonOptions3D } from './spatial/trails/Ribbon3D';
export { Ribbon3D } from './spatial/trails/Ribbon3D';
export type { SweptTrailOptions3D } from './spatial/trails/SweptTrail3D';
export { SweptTrail3D } from './spatial/trails/SweptTrail3D';
export { BurnAwaySceneTransition } from './transitions/BurnAwaySceneTransition';
export { ParticleDissolveSceneTransition } from './transitions/ParticleDissolveSceneTransition';
export type { ParticleMorphSceneTransitionOptions } from './transitions/ParticleMorphSceneTransition';
export { ParticleMorphSceneTransition } from './transitions/ParticleMorphSceneTransition';
export { ParticleReconstructSceneTransition } from './transitions/ParticleReconstructSceneTransition';
export type { ParticleSceneTransitionOptions } from './transitions/ParticleSceneTransition';
export { PixelDissolveSceneTransition } from './transitions/PixelDissolveSceneTransition';
export { PortalSceneTransition } from './transitions/PortalSceneTransition';
export {
  ProceduralSceneTransition,
  type ProceduralSceneTransitionOptions,
  type ProceduralTransitionStyle,
} from './transitions/ProceduralSceneTransition';
export { StarIrisSceneTransition } from './transitions/StarIrisSceneTransition';
export * from '@codexo/exojs-module-particles';
