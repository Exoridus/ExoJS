import type { Color, RenderTexture, ScaleModes, Texture, WrapModes } from '@codexo/exojs';

import type { Camera3D } from './Camera3D';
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
  readonly illumination?: SpatialIllumination | null;
  readonly viewport: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
  readonly clear: Color | null;
}

export interface SpatialTextureBindingSet {
  /** At most twelve textures per table; scene preparation splits larger material sets into tables. */
  readonly textures: ReadonlyArray<Texture | RenderTexture>;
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
