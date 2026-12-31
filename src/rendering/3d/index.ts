export * from './Camera3D';
export * from './Geometry3D';
export * from './geometryPrimitives';
export * from './InstancedMesh3D';
export * from './LitMaterial3D';
export * from './Material3D';
export * from './Mesh3D';
export * from './Node3D';
export * from './SpatialRaycaster';
export * from './SpatialRenderer';
export * from './SpatialRenderNode3D';
export * from './SpatialShader';
export * from './spatialTypes';
export * from './SpatialView';
export * from './Sprite3D';
export * from './TextureArray3D';
export * from './UnlitMaterial3D';
export type {
  SpatialGeometryData,
  SpatialMaterialData,
  SpatialPrefabData,
  SpatialPrefabNodeData,
} from '#rendering/3d/assets/spatialAssetData';
export * from '#rendering/3d/assets/SpatialGeometryAssetType';
export * from '#rendering/3d/assets/SpatialMaterialAssetType';
export { SpatialPrefab } from '#rendering/3d/assets/SpatialPrefab';
export * from '#rendering/3d/assets/SpatialPrefabAssetType';
export * from '#rendering/3d/integration/PlanarPhysicsBinding';
export * from '#rendering/3d/integration/SpatialFieldBinding';
export * from '#rendering/3d/integration/SpatialPlane';
export * from '#rendering/3d/rendering/SpatialOcclusion';
export { createSpatialShaderSources, spatialShaderSources } from '#rendering/3d/rendering/spatialShaderSources';
export type { SpatialVisibilityProvider } from '#rendering/3d/rendering/spatialVisibility';
export type { SpatialPreparationMetrics } from '#rendering/3d/scene/SpatialPreparation';

// Opt-in visibility and level-of-detail policies.
export * from './deformation/index';
export { GeometryLod } from './GeometryLod';
export { gpuSpatialVisibility } from './gpuSpatialVisibility';
export * from './lighting/index';
export * from './pbr/index';
