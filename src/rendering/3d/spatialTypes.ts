import type { Color } from '#core/Color';
import type { QuaternionLike } from '#math/Quaternion';
import type { Vector3Like } from '#math/Vector3';
import type { RenderTexture } from '#rendering/texture/RenderTexture';
import type { ScaleModes, WrapModes } from '#rendering/types';
import type { Texture } from '#rendering/texture/Texture';

import type { Camera3D } from './Camera3D';
import type { SpatialOcclusion } from '#rendering/3d/rendering/SpatialOcclusion';
import type { SpatialIllumination } from './SpatialIllumination';
import type { TextureArray3D } from './TextureArray3D';

export type TransparencyMode = 'opaque' | 'cutout' | 'sorted' | 'wboit';
export type BillboardMode = 'fixed' | 'spherical' | 'cylindrical';
export type SpatialCullMode = 'none' | 'back' | 'front';

/** Flags carried in the native instance record. */
export enum InstanceFlag {
  None = 0,
  BillboardCylindrical = 1,
  BillboardSpherical = 2,
  Unlit = 4,
  AlphaCutout = 8,
  ReceiveShadow = 16,
  CastShadow = 32,
}

/** Normalized viewport inside the destination. Camera picking uses pixel viewports explicitly. */
export interface SpatialRenderView {
  readonly camera: Camera3D;
  /** Borrowed opaque faces for conservative main-view rejection. */
  readonly occlusion?: SpatialOcclusion | null;
  readonly illumination?: SpatialIllumination | null;
  readonly viewport: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
  readonly clear: Color | null;
}

export interface SpatialTextureBindingSet {
  /** At most twelve textures per table; scene preparation splits larger material sets into tables. */
  readonly textures: ReadonlyArray<Texture | RenderTexture>;
  /** @internal Vertex-only skin, morph and pose loads when a material needs slots 9..11. */
  readonly deformationTextures?: readonly [Texture, Texture, Texture];
  readonly textureArray?: TextureArray3D | null;
  /** Independent sampling identity for each table slot; omitted entries use their native texture sampler. */
  readonly samplers?: ReadonlyArray<SpatialSamplerOptions | null>;
}

/** glTF-compatible independent minification, magnification and axis wrapping. */
export interface SpatialSamplerOptions {
  readonly minFilter: ScaleModes;
  readonly magFilter: ScaleModes.Nearest | ScaleModes.Linear;
  readonly wrapS: WrapModes;
  readonly wrapT: WrapModes;
}

export interface SpatialInstanceInit {
  readonly position: Vector3Like;
  readonly rotation?: QuaternionLike;
  readonly scale?: Vector3Like;
  /** Linear RGBA multiplier. */
  readonly color?: readonly [number, number, number, number];
  readonly uvRect?: readonly [number, number, number, number];
  readonly texSlot?: number;
  readonly flags?: number;
  /** Rotation about a camera-facing quad center, radians; ignored by fixed geometry. */
  readonly billboardRoll?: number;
  readonly emissive?: number;
  readonly specular?: number;
  readonly userId?: number;
}

export interface SpatialInstancingOptions {
  readonly initialCapacity?: number;
  readonly maxCapacity?: number;
  readonly label?: string;
  readonly frustumCulling?: boolean;
  readonly textures?: SpatialTextureBindingSet;
  /** Auto selects native GPU visibility for sufficiently large supported populations. */
  readonly visibility?: 'auto' | 'cpu' | 'gpu';
}
