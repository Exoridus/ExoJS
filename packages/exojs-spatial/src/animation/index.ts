export { createSpatialAnimationController, type SpatialAnimationControllerOptions } from './createSpatialAnimationController';
export * from './LimbAnchor3D';
export * from './MotionWarp3D';
export * from './PoseModifierStack3D';
export { type QuaternionAnimationOptions, QuaternionAnimationSource, type QuaternionKey } from './QuaternionAnimationSource';
export * from './RootMotion3D';
export {
  type SpatialAnimationChannel,
  SpatialAnimationClip,
  type SpatialAnimationClipOptions,
  type SpatialAnimationInterpolation,
  type SpatialAnimationPath,
} from './SpatialAnimationClip';
export { SpatialAnimationTarget } from './SpatialAnimationTarget';
export { SpatialModelAnimationTarget } from './SpatialModelAnimationTarget';
export * from './TwoBoneIk3D';
export { DeformedMesh3D } from '#deformation/DeformedMesh3D';
export {
  MeshDeformation3D,
  type MeshDeformationOptions3D,
  type MeshMorphBinding3D,
  type MeshSkinBinding3D,
} from '#deformation/MeshDeformation3D';
export { type MorphTarget3D, type MorphTargetData3D, MorphTargets3D } from '#deformation/MorphTargets3D';
export { MorphWeights3D } from '#deformation/MorphWeights3D';
export { PoseAtlas3D } from '#deformation/PoseAtlas3D';
export { SkeletonDefinition3D, type SkeletonDefinitionOptions3D } from '#deformation/SkeletonDefinition3D';
export { SkeletonPose3D } from '#deformation/SkeletonPose3D';
export { SkinWeights3D, type SkinWeightsOptions3D } from '#deformation/SkinWeights3D';
