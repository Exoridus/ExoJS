/**
 * Spatial scene lighting, fog, shadow, and texture-array descriptors.
 */

import type { RenderTexture, Texture } from '@codexo/exojs';

import { type Vec3, vec3 } from './math3d';

export interface PointLight3D {
  position: Vec3;
  color: [number, number, number];
  radius: number;
  intensity: number;
}

export interface SpatialEnvironment {
  sunDirection: Vec3;
  sunColor: [number, number, number];
  sunIntensity: number;
  ambientIntensity: number;
  skyAmbient: [number, number, number];
  groundAmbient: [number, number, number];
  fogColor: [number, number, number];
  fogStart: number;
  fogEnd: number;
  fogDensity: number;
  shadowEnabled: boolean;
  shadowBias: number;
  shadowExtent: number;
  shadowTarget: Vec3;
  pointLights: PointLight3D[];
}

export const createDefaultEnvironment = (): SpatialEnvironment => ({
  sunDirection: vec3(0.55, 0.82, 0.45),
  sunColor: [1.0, 0.94, 0.84],
  sunIntensity: 1.05,
  ambientIntensity: 0.52,
  skyAmbient: [0.58, 0.72, 0.95],
  groundAmbient: [0.24, 0.22, 0.2],
  fogColor: [0.14, 0.19, 0.28],
  fogStart: 18,
  fogEnd: 56,
  fogDensity: 0.72,
  shadowEnabled: true,
  shadowBias: 0.0045,
  shadowExtent: 16,
  shadowTarget: vec3(0, 0, 0),
  pointLights: [],
});

/**
 * Uniform-dimension RGBA8 texture array source (uploaded once to native
 * `GL_TEXTURE_2D_ARRAY` on WebGL2 and `GPUTexture` `2d-array` on WebGPU).
 */
export interface TextureArrayAsset {
  readonly id: number;
  readonly width: number;
  readonly height: number;
  readonly layers: readonly Uint8Array[];
  readonly nearest?: boolean;
}

let nextTexArrayId = 1;

export const createTextureArrayAsset = (
  width: number,
  height: number,
  layers: readonly Uint8Array[],
  nearest = false,
): TextureArrayAsset => ({
  id: nextTexArrayId++,
  width,
  height,
  layers,
  nearest,
});

export type SpatialSampleableTexture = Texture | RenderTexture;

export interface SpatialTextureBindingSet {
  /** Up to 12 heterogeneous ExoJS `Texture` / `RenderTexture` instances bound to slots 0..11. */
  readonly textures: readonly SpatialSampleableTexture[];
  /** Optional native `TextureArrayAsset` (scales up to 2048 layers in 1 texture binding). */
  readonly textureArray?: TextureArrayAsset | null;
}
