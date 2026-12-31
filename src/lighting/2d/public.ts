// Side-effect-free public API for @codexo/exojs/lighting/2d.
// Importing this entry performs no registration: a Lighting system is
// constructed directly and added to the system registry that should tick it.

export { type DensityFieldSource, DensityMedium, type DensityMediumOptions } from './DensityMedium';
export { FieldEmission, type FieldEmissionOptions } from './FieldEmission';
export type { ForwardLightingOptions, StandaloneForwardLightingOptions } from './ForwardLighting';
export { ForwardLighting } from './ForwardLighting';
export type { FrameLightingOptions } from './frameLighting';
export type { LightingDebugView, LightingOptions, LightingQuality } from './Lighting';
export { Lighting } from './Lighting';
export type { LightingHost, LightingScene } from './LightingHost';
export type { LightingRenderer, OccluderView } from './LightingRenderer';
export type { LightmapLightingOptions } from './LightmapLighting';
export { LightmapLighting } from './LightmapLighting';
export type { LitMaterialOptions } from './LitMaterial';
export { LitMaterial } from './LitMaterial';
export type { RadianceLightingOptions } from './RadianceLighting';
export { RadianceLighting } from './RadianceLighting';
export type { LightOptions } from '#lighting/2d/lights/Light';
export { Light } from '#lighting/2d/lights/Light';
export type { LineLightOptions } from '#lighting/2d/lights/LineLight';
export { LineLight } from '#lighting/2d/lights/LineLight';
export type { PointLightOptions } from '#lighting/2d/lights/PointLight';
export { PointLight } from '#lighting/2d/lights/PointLight';
export type { SpotLightOptions } from '#lighting/2d/lights/SpotLight';
export { SpotLight } from '#lighting/2d/lights/SpotLight';
export type { DirectionalLightOptions } from '#lighting/2d/lights/DirectionalLight';
export { DirectionalLight } from '#lighting/2d/lights/DirectionalLight';
export { AlphaNormals } from '#lighting/2d/normals/AlphaNormals';
export type { DeriveNormalsOptions } from '#lighting/2d/normals/deriveNormals';
export type { NormalMapOptions } from '#lighting/2d/normals/NormalMap';
export { NormalMap } from '#lighting/2d/normals/NormalMap';
export type { NormalConvention, NormalSource } from '#lighting/2d/normals/NormalSource';
export type { NormalSurface, NormalSurfaceDrawable } from '#lighting/2d/normals/NormalSurface';
export { AlphaOccluder } from '#lighting/2d/occluders/AlphaOccluder';
export type { AlphaOccluderDrawable, AlphaOccluderOptions } from '#lighting/2d/occluders/alphaTrace';
export type { MeshOccluderOptions, OccluderMesh } from '#lighting/2d/occluders/MeshOccluder';
export { MeshOccluder } from '#lighting/2d/occluders/MeshOccluder';
export type { OccluderBody, OccluderComponentOptions, OccluderShape } from '#lighting/2d/occluders/OccluderComponent';
export { OccluderComponent } from '#lighting/2d/occluders/OccluderComponent';
export type { OccluderPlacement } from '#lighting/2d/occluders/OccluderPlacement';
export type { OccluderDrawable, OccluderSink, OccluderSource, OccluderTransmission } from '#lighting/2d/occluders/OccluderSource';
export type {
  OccluderCollider,
  OccluderColliderShape,
  OccluderColliderTransform,
  OccluderPhysicsWorld,
  PhysicsOccluderOptions,
} from '#lighting/2d/occluders/PhysicsOccluder';
export { PhysicsOccluder } from '#lighting/2d/occluders/PhysicsOccluder';
export type { PolygonOccluderOptions } from '#lighting/2d/occluders/PolygonOccluder';
export { PolygonOccluder } from '#lighting/2d/occluders/PolygonOccluder';
export type { OccluderTileCell, OccluderTileLayer, TileLayerOccluderOptions } from '#lighting/2d/occluders/TileLayerOccluder';
export { TileLayerOccluder } from '#lighting/2d/occluders/TileLayerOccluder';
